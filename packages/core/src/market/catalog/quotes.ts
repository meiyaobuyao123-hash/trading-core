import {Cache,intervals,shape} from '../common.js';
import {num,fmt,rawPrice,time,candles,funding,book,type Rate} from '../metrics.js';
import {Catalog,choose,known,marketVenues,label,type Pair,type Market,type Store} from './catalog.js';
import {describe,interest,sized,tick} from './format.js';
import {check,type Params} from './policy.js';
import {regions,session,clockRange,possibleSplit} from './session.js';
import {Wire} from './wire.js';
export const empty=new Set<string>();
const spots=(p:Pair)=>p.market==='spot'||p.market==='alpha';
export const int=(v:unknown,defaultValue:number,max:number)=>{
 if(v===undefined)return defaultValue;
 check(typeof v==='number'&&Number.isSafeInteger(v)&&v>=1&&v<=max,'参数超出范围');return v
}
export function list(x:unknown):any[]{check(Array.isArray(x)&&x.length>0,'币安行情返回空或格式异常');return x}
export function fault(e:unknown){const m=String((e as Error)?.message);return /^[\u4e00-\u9fff]/.test(m)?m:'币安行情暂不可用'}
function failure(e:unknown,m:Market){
 const reason=fault(e);
 if(['perp','delivery','coin_m'].includes(m)&&/连接失败|超时|HTTP|暂不可用/.test(reason))return '币安合约现在访问不到（'+reason+'）';
 return reason
}
export class Quotes {
 readonly catalog:Catalog;
 private periods=new Cache();
 constructor(readonly wire=new Wire(),store?:Store){this.catalog=new Catalog(wire,store)}
 async pick(name:string,m:Market,s:AbortSignal,watch=false,single=true){
   if(m==='spot'&&single){
    const selected=await this.catalog.spot(name,s,watch);
    if(selected){check(selected.status==='TRADING','该品种暂停或已结束交易');return selected}
   }
   check(Object.hasOwn(marketVenues,m),'市场无效');
   const entries=await Promise.allSettled(marketVenues[m].map(v=>this.catalog.get(v,s,watch)));
   const rows=entries.flatMap(r=>r.status==='fulfilled'&&!r.value.stale?r.value.rows:[]);
   if(!rows.length)throw entries.find(x=>x.status==='rejected')?.reason??Error(entries.flatMap(x=>x.status==='fulfilled'&&x.value.warning?[x.value.warning]:[])[0]??'品种表过期');
   return choose(rows,name,m)
 }
 async schedule(s:AbortSignal){
   return clockRange(await this.wire.get('usdm','tradingSchedule',{},empty,s))
 }
 async sessions(a:any,s:AbortSignal){
   shape(a,['region']);check(a.region===undefined||regions.includes(a.region),'不支持的市场');
   const clock=await this.schedule(s),now=Date.now();
   const items=regions.filter(r=>!a.region||a.region===r).map(region=>({region,...session(clock,region,now)}));
   return sized({source:'binance',market:'session',quote:null,symbol:null,asOf:now,fetchedAt:now,stale:items.some(i=>!i.session),items})
 }
 async load(p:Pair,path:string,params:Params,s:AbortSignal,watch=false){
   return this.wire.get(p.venue,path,params,known([p]),s,watch)
 }
 async mark(p:Pair,s:AbortSignal,watch=false){
   if(spots(p))return;
   const t=list(await this.load(p,'premiumIndex',{},s,watch)).find(row=>row.symbol===p.symbol);
   check(t,'没有该合约标记价');rawPrice(t.markPrice);time(t.time);return t
 }
 async details(p:Pair,s:AbortSignal){
   if(p.kind==='crypto')return describe(p,Date.now());
   const [clock,mark]=await Promise.all([this.schedule(s).catch(()=>undefined),this.mark(p,s)]);
   return describe(p,Date.now(),clock,mark)
 }
 async rates(p:Pair,days:number,s:AbortSignal,watch=false){
   const now=Date.now(),rows:Rate[]=[];
   const info=await this.load(p,'fundingInfo',{},s,watch);
   check(Array.isArray(info),'费率周期字段无效');
   const declared=info.find(x=>x.symbol===p.symbol);
   for(let from=now-days*86400000;from<now;){
     const raw=await this.load(p,'fundingRate',{symbol:p.symbol,startTime:from,endTime:now,limit:200},s,watch);
     check(Array.isArray(raw)&&raw.length<=200,'费率历史无效');
     for(const row of raw){
       check(row.symbol===p.symbol&&time(row.fundingTime)>=from&&row.fundingTime<=now,'费率时间异常');
       rows.push({time:row.fundingTime,rate:row.fundingRate,kind:row.rateType});
     }
     check(rows.length<=1000,'费率分页超限');
     if(raw.length!==200)break;
     from=rows.at(-1)!.time+1
   }
   return funding(rows,declared?declared.fundingIntervalHours:8,!declared)
 }
 async period(p:Pair,s:AbortSignal,watch=false){
   return this.periods.get(p.venue+p.symbol,3600000,s,signal=>this.rates(p,2,signal,watch))
 }
 async overview(p:Pair,s:AbortSignal){
   const derivatives=p.market==='coin_m'||p.market==='perp',symbol=p.symbol;
   const [all,mark,details,oi,period]=await Promise.all([
    p.venue==='alpha'?this.load(p,'ticker',{symbol},s):this.load(p,'ticker/24hr',{},s),
    this.mark(p,s),this.details(p,s),spots(p)?null:this.load(p,'openInterest',{symbol},s),
    derivatives?this.period(p,s):null
   ]);
   const ticker=p.venue==='alpha'?all:list(all).find(t=>t.symbol===symbol);
   const base={...tick(p,ticker),...details};
   if(spots(p))return {...base,lastPrice:rawPrice(ticker.lastPrice),markPrice:null,openInterest:null,openInterestUSD:null,
     rate:null,hours:null,hourly:null,annualized:null,note:'现货没有资金费率和持仓量'};
   check(oi?.symbol===symbol,'没有该合约持仓量');
   const rate=derivatives?num(mark.lastFundingRate):null;
   return {...base,asOf:mark.time,markPrice:rawPrice(mark.markPrice),lastPrice:null,
     ...interest(p,oi.openInterest,mark.markPrice),notionalNote:p.venue==='coin'?'合约面值计算值':'标记价计算值',
     hours:period?.hours??null,observedHours:period?.observedHours??null,note:period?.note??null,
     rate:rate?fmt(rate):null,hourly:rate?fmt(rate.div(period.hours)):null,annualized:rate?fmt(rate.mul(8760).div(period.hours)):null}
 }
 async bars(p:Pair,interval:string,limit:number,s:AbortSignal,range:Params={},watch=false){
   const raw=list(await this.load(p,'klines',{symbol:p.symbol,interval,limit,...range},s,watch));
   return raw.map(r=>{
    check(Array.isArray(r)&&r.length>=7,'K 线字段不足');
    const [start,open,high,low,close,volume,end]=r;
    const value=(x:unknown)=>p.venue==='alpha'&&typeof x==='string'&&/^\d+$/.test(x)?Number(x):x;
    return {start:time(value(start)),end:time(value(end)),open:rawPrice(open),high:rawPrice(high),low:rawPrice(low),
      close:rawPrice(close),volume:fmt(num(p.venue==='coin'?r[7]:volume))}
   })
 }
 async single(op:string,p:Pair,a:any,s:AbortSignal){
   const symbol=p.symbol;
   if(op==='funding'){
     check(p.market==='perp'||p.market==='coin_m','只支持永续资金费率');
     return this.rates(p,int(a.days,7,30),s)
   }
   if(op==='orderbook'){
     const r=await this.load(p,p.venue==='alpha'?'fullDepth':'depth',{symbol,limit:p.venue==='alpha'?50:500},s);
     const levels=(side:any)=>list(side).map(([price,size])=>[price,p.venue==='coin'?fmt(num(size).mul(p.contractSize!).div(rawPrice(price))):size]);
     return book(levels(r.bids),levels(r.asks),r.T??r.E??null)
   }
   check(typeof a.interval==='string'&&Object.hasOwn(intervals,a.interval),'周期无效');
   const limit=int(a.limit,120,300),raw=await this.bars(p,a.interval,limit,s);
   const now=Date.now(),value=candles(raw,now,limit);
   return {...value,asOfAgeMinutes:value.asOf?Math.max(0,Math.floor((now-value.asOf)/60000)):null,
     dayBoundary:'UTC',...(p.kind!=='crypto'?{includesClosedHours:true,possibleSplit:possibleSplit(raw)}:{})}
 }
 async query(method:string,a:any,s=AbortSignal.timeout(15000)){
   if(method==='market.session')return this.sessions(a,s);
   check(['market.overview','market.candles','market.orderbook','market.funding'].includes(method),'不支持的操作');
   const op=method.slice(7);
   shape(a,['source','market',...(op==='overview'?['coins']:['coin']),...(op==='funding'?['days']:op==='candles'?['interval','limit']:[])]);
   const m:Market=a.market??'perp';
   check(a.source==='binance'&&Object.hasOwn(marketVenues,m)&&m!=='options','来源或市场无效');
   const base={source:'binance',market:m,environment:'live',stale:false};
   try{
    if(op==='overview'){
      check(Array.isArray(a.coins)&&a.coins.length>=1&&a.coins.length<=10,'品种应为 1 到 10 个');
      const names=[...new Set<string>(a.coins.map(label))];
      const rows=await Promise.allSettled(names.map(async name=>this.overview(await this.pick(name,m,s,false,names.length===1),s)));
      const items=rows.flatMap(x=>x.status==='fulfilled'?[x.value]:[]),missing=rows.flatMap((r,i)=>r.status==='rejected'?[{coin:names[i],reason:failure(r.reason,m)}]:[]);
      check(items.length,missing[0]?.reason);
      const quotes=[...new Set(items.map(x=>x.quote))],symbols=items.map(x=>x.symbol);
      return sized({...base,fetchedAt:Date.now(),items,quote:quotes.length===1?quotes[0]:quotes,symbol:symbols.length===1?symbols[0]:symbols,
       asOf:Math.min(...items.map(x=>x.asOf)),...(missing.length?{missing,note:'有品种未取得行情'}:{})})
    }
    const p=await this.pick(label(a.coin),m,s);
    const [details,out]=await Promise.all([this.details(p,s),this.single(op,p,a,s)]);
    return sized({...base,symbol:p.symbol,quote:p.quote,fetchedAt:Date.now(),...details,...out})
   }catch(e){throw Error(failure(e,m))}
 }
}
