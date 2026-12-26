import {Budget,Cache,shape,json,type Args,type Method,type Transport,intervals} from './common.js';
import {ensure,rawPrice,time,num,fmt,book,candles,funding,type Rate} from './metrics.js';

const base={perp:'https://fapi.binance.com/fapi/v1/',spot:'https://data-api.binance.vision/api/v3/'};
const names=['BTC','ETH','SOL','BNB','XRP','DOGE','ADA','AVAX','LINK','LTC'];
const symbols=names.map(n=>n+'USDT');
type Market=keyof typeof base;
type Params=Record<string,string|number>;
const integer=(n:unknown,max=Number.MAX_SAFE_INTEGER):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=1&&n<=max;
export function validateBN(m:Market,method:string,url:string,p:Params){
  ensure(method==='GET'&&Object.hasOwn(base,m)&&url.startsWith(base[m]),'地址未授权');
  const path=url.slice(base[m].length);
  const spot=m==='spot';
  if(path==='exchangeInfo'){
    shape(p,spot?['symbols']:[]);
    if(spot)ensure(p.symbols===JSON.stringify(symbols));
    return spot?20:1;
  }
  if(!spot&&path==='fundingInfo'){shape(p,[]);return 1}
  ensure(symbols.includes(String(p.symbol))&&typeof p.symbol==='string','币安暂不支持');
  if(path==='ticker/24hr'){shape(p,['symbol']);return spot?2:1}
  if(path==='klines'){
    shape(p,['symbol','interval','endTime','limit']);
    ensure(integer(p.endTime)&&integer(p.limit,499)&&typeof p.interval==='string'&&Object.hasOwn(intervals,p.interval));
    return 2;
  }
  if(path==='depth'){
    shape(p,['symbol','limit']);ensure(integer(p.limit,500));
    if(!spot)ensure([5,10,20,50,100,500].includes(Number(p.limit)));
    return spot?(p.limit<=100?5:25):(p.limit<=50?2:p.limit<=100?5:10);
  }
  if(!spot&&['premiumIndex','openInterest'].includes(path)){shape(p,['symbol']);return 1}
  if(!spot&&path==='fundingRate'){
    shape(p,['symbol','startTime','endTime','limit']);
    ensure(integer(p.limit,200)&&integer(p.startTime)&&integer(p.endTime)&&p.startTime<p.endTime);return 1;
  }
  throw Error('地址未授权');
}
const offline=(market:Market)=>'币安'+(market==='spot'?'现货':'合约')+'现在访问不到';
const spotNote='现货没有资金费率和持仓量';
// Bound actual HTTP operations across all coins and concurrent tool calls.
// A slot stays occupied until the response body has also been consumed.
class RequestSlots {
  private available=4;
  private queue=new Set<()=>void>();
  private async acquire(signal:AbortSignal){
    signal.throwIfAborted();
    if(this.available>0){this.available--;return}
    await new Promise<void>((resolve,reject)=>{
      const next=()=>{signal.removeEventListener('abort',cancel);resolve()};
      const cancel=()=>{this.queue.delete(next);reject(signal.reason)};
      this.queue.add(next);
      signal.addEventListener('abort',cancel,{once:true});
    });
  }
  async run<T>(signal:AbortSignal,query:()=>Promise<T>){
    await this.acquire(signal);
    try{signal.throwIfAborted();return await query()}
    finally{
      const next=this.queue.values().next().value;
      if(next){this.queue.delete(next);next()}else this.available++;
    }
  }
}
export class Binance {
  private readonly slots=new RequestSlots();
  private readonly periods=new Cache();
  private readonly requestBudget={spot:new Budget(1200),perp:new Budget(480)};
  private readonly stats=new Budget(200,300000);
  private readonly fundingQuota=new Budget(100,300000);
  private readonly cache=new Cache();
  private blocked=false;
  constructor(private send:Transport){}
  check(){ensure(!this.blocked,'币安 HTTP 418，已停止全部币安请求')}
  private get(m:Market,path:string,p:Params,signal:AbortSignal){
    return this.slots.run(signal,()=>this.request(m,path,p,signal));
  }
  private async request(m:Market,path:string,p:Params,signal:AbortSignal){
    this.check();
    const url=base[m]+path,cost=validateBN(m,'GET',url,p),limit=this.requestBudget[m];
    limit.take(cost);
    if(['fundingRate','fundingInfo'].includes(path)){this.stats.take(1);this.fundingQuota.take(1)}
    const query=new URLSearchParams(Object.entries(p).map(([k,v])=>[k,String(v)])).toString();
    const r=await this.send(url+(query?'?'+query:''),{method:'GET',signal,credentials:'omit',redirect:'error'});
    const used=Number(r.headers.get('x-mbx-used-weight-1m'));
    if(used>=limit.limit*5-cost)limit.wait(60000);
    if(r.status===418){this.blocked=true;this.check()}
    if(r.status===429){
      const retry=r.headers.get('retry-after');
      const ms=retry&&/^\d+$/.test(retry)?Number(retry)*1000:Date.parse(retry??'')-Date.now();
      limit.wait(Number.isFinite(ms)?Math.max(1000,ms):60000);
      throw Error('币安限流，已暂停请求');
    }
    ensure(r.ok&&!r.redirected,offline(m)+'（HTTP '+r.status+'）');
    return json(r);
  }
  private async rates(symbol:string,days:number,s:AbortSignal){
    const now=Date.now(),start=now-days*86400000;
    const details=await this.cache.get('fundingInfo',300000,s,x=>this.get('perp','fundingInfo',{},x));
    ensure(Array.isArray(details));
    const symbolInfo=details.find(v=>v.symbol===symbol);
    const period=symbolInfo?symbolInfo.fundingIntervalHours:8;
    const records:Rate[]=[];
    for(let from=start;from<now;){
      const data=await this.get('perp','fundingRate',{symbol,startTime:from,endTime:now,limit:200},s);
      ensure(Array.isArray(data)&&data.length<=200);
      for(const row of data){
        ensure(row.symbol===symbol&&time(row.fundingTime)>=from&&row.fundingTime<=now);
        records.push({time:row.fundingTime,rate:row.fundingRate,kind:row.rateType});
      }
      ensure(records.length<=1000);
      if(data.length!==200)break;
      from=records.at(-1)!.time+1;
    }
    return funding(records,period,!symbolInfo);
  }
  async query(method:Method,a:Args,s:AbortSignal){
    const m=a.market,spot=m==='spot',now=Date.now();
    const targets=a.coins.map(c=>c+'USDT');
    ensure(a.coins.some(c=>names.includes(c)),'币安暂不支持 '+a.coins.join('、'));
    const symbol=targets[0];
    try{
      const info=await this.cache.get(m,3600000,s,x=>this.get(m,'exchangeInfo',spot?{symbols:JSON.stringify(symbols)}:{},x));
      ensure(Array.isArray(info.symbols));
      const checkSymbol=(target:string)=>ensure(symbols.includes(target)&&info.symbols.some((row:any)=>row.symbol===target&&row.status==='TRADING'&&row.quoteAsset==='USDT'&&
          (spot?row.isSpotTradingAllowed!==false:row.contractType==='PERPETUAL'&&row.marginAsset==='USDT')),'币安暂不支持 '+target);
      if(method!=='overview')checkSymbol(symbol);
      if(method==='funding')return spot?{...funding([],8),hours:null,declaredHours:null,note:spotNote}:await this.rates(symbol,a.days,s);
      if(method==='orderbook'){
        const r=await this.get(m,'depth',{symbol,limit:500},s);
        return book(r.bids,r.asks,r.T??r.E??null);
      }
      if(method==='candles'){
        const data=await this.get(m,'klines',{symbol,interval:a.interval,endTime:now,limit:a.limit},s);
        ensure(Array.isArray(data));
        return candles(data.map(r=>({start:r[0],open:r[1],high:r[2],low:r[3],close:r[4],volume:r[5],end:r[6]})),now,a.limit);
      }
      const settled=await Promise.allSettled(targets.map(async symbol=>{
        checkSymbol(symbol);
        const ticker=await this.get(m,'ticker/24hr',{symbol},s);
        ensure(ticker.symbol===symbol);
        const common={symbol,change24h:fmt(num(ticker.priceChangePercent).div(100)),turnover:fmt(num(ticker.quoteVolume)),
          asOf:time(ticker.closeTime),oraclePrice:null};
        if(spot){
          return {...common,lastPrice:rawPrice(ticker.lastPrice),markPrice:null,openInterest:null,openInterestUSD:null,
            rate:null,hours:null,hourly:null,annualized:null,note:spotNote};
        }
        const premium=await this.get(m,'premiumIndex',{symbol},s);
        const oi=await this.get(m,'openInterest',{symbol},s);
        ensure(premium.symbol===symbol&&oi.symbol===symbol);
        const history=await this.periods.get(symbol,3600000,s,async signal=>{
          const {hours,observedHours,note}=await this.rates(symbol,2,signal);
          return {hours,observedHours,note};
        });
        const mark=num(premium.markPrice),rate=num(premium.lastFundingRate);
        const interest=num(oi.openInterest);ensure(interest.gte(0)&&mark.gt(0));
        return {...common,asOf:time(premium.time),markPrice:rawPrice(premium.markPrice),lastPrice:null,
          openInterest:fmt(interest),openInterestUSD:fmt(interest.mul(mark)),notionalNote:'标记价计算值',
          hours:history.hours,observedHours:history.observedHours,note:history.note,rate:fmt(rate),
          hourly:fmt(rate.div(history.hours)),annualized:fmt(rate.mul(8760).div(history.hours))};
      }));
      s.throwIfAborted();
      this.check();
      const items=settled.flatMap(row=>row.status==='fulfilled'?[row.value]:[]);
      if(!items.length){
        const failure=settled.find(row=>row.status==='rejected');
        throw failure?.reason??Error(offline(m));
      }
      const missing=settled.flatMap((row,i)=>{
        if(row.status==='fulfilled')return [];
        const message=String(row.reason?.message);
        const reason=message.startsWith('币安暂不支持')?'币安暂不支持':
          message.includes('限流')?'币安限流':offline(m);
        return [{coin:a.coins[i],reason}];
      });
      return {items,asOf:Math.min(...items.map(t=>t.asOf)),
        ...(missing.length?{missing,note:'以下币种没拿到行情：'+missing.map(x=>x.coin).join('、')}:{})};
    }catch(e){
      const reason=(e as Error).message;
      if(/^币安|^公开行情限流/.test(reason))throw e;
      throw Error(offline(m)+(reason==='行情格式异常'?'（行情格式异常）':''));
    }
  }
}
