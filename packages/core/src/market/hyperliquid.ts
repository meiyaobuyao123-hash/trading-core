import {Budget,Cache,intervals,json,shape,symbolPattern,type Args,type Method,type Transport} from './common.js';
import {book,candles,rawPrice,ensure,fmt,funding,num} from './metrics.js';
export const info='https://api.hyperliquid.xyz/info';
export function validateHL(url:string,body:any){
  ensure(url===info,'地址未授权');
  const regular=(v:any)=>typeof v==='string'&&symbolPattern.test(v);
  const bounds=(q:any)=>Number.isSafeInteger(q.startTime)&&Number.isSafeInteger(q.endTime)&&q.startTime>0&&q.endTime>q.startTime;
  const pair=(v:unknown)=>typeof v==='string'&&['@142','@151','@156','@107'].includes(v);
  switch(body?.type){
    case 'spotMeta':case 'spotMetaAndAssetCtxs':shape(body,['type']);return 20;
    case 'metaAndAssetCtxs':shape(body,['type','dex']);ensure(!('dex' in body)||body.dex==='');return 20;
    case 'l2Book':shape(body,['type','coin']);ensure(regular(body.coin)||pair(body.coin));return 2;
    case 'candleSnapshot':{
      shape(body,['type','req']);const q=body.req;
      shape(q,['coin','interval','startTime','endTime']);
      ensure((regular(q.coin)||pair(q.coin))&&bounds(q)&&typeof q.interval==='string'&&(q.interval==='1m'||Object.hasOwn(intervals,q.interval)));
      const size=Math.ceil((q.endTime-q.startTime)/(q.interval==='1m'?60000:intervals[q.interval as keyof typeof intervals]))+1;
      ensure(size<=301);return 20+Math.ceil(size/60);
    }
    case 'fundingHistory':{
      shape(body,['type','coin','startTime','endTime']);ensure(regular(body.coin)&&bounds(body));
      const size=Math.ceil((body.endTime-body.startTime)/3600000)+1;
      ensure(size<=721);return 20+Math.ceil(size/20);
    }
    default:throw Error('公开请求类型未授权');
  }
}
function distance(a:string,b:string){
  let row=Array.from({length:b.length+1},(_,i)=>i);
  for(const c of a){
    const prev=row;row=[prev[0]+1];
    for(let j=1;j<=b.length;j++)row[j]=Math.min(prev[j]+1,row[j-1]+1,prev[j-1]+Number(c!==b[j-1]));
  }
  return row[b.length];
}
export class Hyperliquid {
  private readonly budget=new Budget(720);
  private readonly cache=new Cache();
  constructor(private send:Transport){}
  private async post(body:any,signal:AbortSignal){
    this.budget.take(validateHL(info,body));
    const r=await this.send(info,{method:'POST',body:JSON.stringify(body),signal,redirect:'error',
      credentials:'omit',headers:{'Content-Type':'application/json'}});
    if(r.status===429)this.budget.wait(60000);
    return json(r);
  }
  async paperDepth(coin:string){
    const r=await this.post({type:'l2Book',coin},AbortSignal.timeout(6000));
    ensure(r.coin===coin&&Number.isFinite(r.time)&&Math.abs(Date.now()-r.time)<10000,'盘口过期');
    const sides=r.levels.map((rows:any[])=>rows.map(v=>[v.px,v.sz]));
    book(sides[0],sides[1],r.time);
    return {bids:sides[0],asks:sides[1],coin:r.coin,source:'hyperliquid',at:r.time}
  }
  async history(coin:string,interval:string,signal:AbortSignal){
    const step=interval==='1m'?60000:intervals[interval as keyof typeof intervals];
    ensure(step>0);
    const now=Date.now(),endTime=Math.floor(now/step)*step-1;
    const rows=await this.cache.get('history/'+coin+'/'+interval+'/'+endTime,55000,signal,s=>this.post({type:'candleSnapshot',req:{coin,interval,startTime:endTime-299*step+1,endTime}},s));
    const bars=rows.map((v:any,i:number)=>{
      ensure(v.s===coin&&v.i===interval&&v.T-v.t+1===step&&v.T<=endTime&&(!i||v.t===rows[i-1].T+1),'K 线不连续');
      return {start:v.t,end:v.T,high:v.h,low:v.l,close:v.c,volume:v.v,open:v.o}
    });
    ensure(bars.at(-1)?.end===endTime,'收盘数据不完整');
    return {bars,indicators:candles(bars,now,bars.length).indicators};
  }
  private async spot(method:Method,a:Args,s:AbortSignal){
    // Public mainnet spotMeta, 2026-12-27. Reject remapped token AND pair IDs.
    const allow=new Map([['BTC',[197,142,'UBTC']],['ETH',[221,151,'UETH']],['SOL',[254,156,'USOL']],['HYPE',[150,107,'HYPE']]] as const);
    const [meta,ctx]=await this.cache.get('spot',5000,s,signal=>this.post({type:'spotMetaAndAssetCtxs'},signal));
    ensure(Array.isArray(meta.tokens)&&Array.isArray(meta.universe)&&Array.isArray(ctx)&&meta.tokens[0]?.index===0&&meta.tokens[0]?.name==='USDC','现货计价币校验失败');
    const pairs=a.coins.map(symbol=>{
      const found=allow.get(symbol as 'BTC'|'ETH'|'SOL'|'HYPE');
      ensure(found,'暂不支持这个 Hyperliquid 现货币种');
      const [token,index,asset]=found,base=meta.tokens[token];
      const row=meta.universe.find((v:any)=>v.index===index);
      const coin='@'+index;
      ensure(base?.index===token&&base?.name===asset&&row?.tokens?.length===2&&row.tokens[0]===token&&row.tokens[1]===0&&row.name===coin,'现货代币或交易对编号不符');
      return {symbol,asset,coin,szDecimals:base.szDecimals};
    });
    const {coin,asset}=pairs[0],note='现货没有资金费率和持仓量';
    if(method==='funding')return {asOf:null,asset,rate:null,items:[],note};
    if(method==='overview')return {asOf:null,note,items:pairs.map(pair=>{
      const row=ctx.find((v:any)=>v.coin===pair.coin),mark=num(row?.markPx),previous=num(row.prevDayPx);
      ensure(mark.gt(0)&&previous.gt(0));
      return {...pair,markPrice:rawPrice(row.markPx),lastPrice:null,change24h:fmt(mark.div(previous).minus(1)),turnover:fmt(num(row.dayNtlVlm)),openInterest:null,openInterestUSD:null,rate:null,hourly:null,annualized:null};
    })};
    if(method==='orderbook'){
      const r=await this.post({type:'l2Book',coin},s);ensure(r.coin===coin);
      const sides=r.levels.map((rows:any[])=>rows.map(v=>[v.px,v.sz]));
      return {...book(sides[0],sides[1],r.time),asset};
    }
    const now=Date.now(),interval=a.interval,step=intervals[interval],startTime=Math.floor(now/step)*step-step*(a.limit-1);
    const rows=await this.post({type:'candleSnapshot',req:{coin,interval,startTime,endTime:now}},s);
    return {...candles(rows.map((v:any)=>{
      ensure(v.s===coin&&v.i===interval);
      return {start:v.t,end:v.T,open:v.o,high:v.h,low:v.l,close:v.c,volume:v.v};
    }),now,a.limit),asset};
  }
  async query(method:Method,a:Args,s:AbortSignal){
    if(a.market==='spot')return this.spot(method,a,s);
    const [meta,ctx]=await this.cache.get('meta',5000,s,signal=>this.post({type:'metaAndAssetCtxs'},signal));
    ensure(Array.isArray(meta.universe)&&Array.isArray(ctx)&&meta.universe.length===ctx.length);
    const names:string[]=meta.universe.map((v:any)=>v.isDelisted||!symbolPattern.test(v.name)?'':v.name);
    const symbols=a.coins.map(c=>{
      const found=names.find(n=>n.toUpperCase()===c);
      if(!found)throw Error('未知币种，候选 '+names.filter(Boolean).sort((x,y)=>distance(c,x)-distance(c,y)).slice(0,3).join('、'));
      return found;
    });
    const coin=symbols[0],now=Date.now();
    if(method==='overview')return {asOf:null,items:symbols.map(symbol=>{
      const v=ctx[names.indexOf(symbol)],price=num(v.markPx),previous=num(v.prevDayPx),oi=num(v.openInterest),rate=num(v.funding);
      ensure(price.gt(0)&&previous.gt(0)&&oi.gte(0));
      return {symbol,szDecimals:meta.universe[names.indexOf(symbol)].szDecimals,maxLeverage:meta.universe[names.indexOf(symbol)].maxLeverage,markPrice:rawPrice(v.markPx),lastPrice:null,oraclePrice:rawPrice(v.oraclePx),
        change24h:fmt(price.div(previous).minus(1)),turnover:fmt(num(v.dayNtlVlm)),openInterest:fmt(oi),
        openInterestUSD:fmt(oi.mul(price)),notionalNote:'标记价计算值',rate:fmt(rate),hours:1,hourly:fmt(rate),
        annualized:fmt(rate.mul(8760)),asOf:null};
    })};
    if(method==='orderbook'){
      const r=await this.post({type:'l2Book',coin},s);ensure(r.coin===coin);
      const sides=r.levels.map((rows:any[])=>rows.map(v=>[v.px,v.sz]));
      return book(sides[0],sides[1],r.time);
    }
    if(method==='candles'){
      const interval=a.interval,step=intervals[interval],startTime=Math.floor(now/step)*step-step*(a.limit-1);
      const r=await this.post({type:'candleSnapshot',req:{coin,interval,startTime,endTime:now}},s);
      return candles(r.map((v:any)=>{
        ensure(v.s===coin&&v.i===interval);
        return {start:v.t,end:v.T,open:v.o,high:v.h,low:v.l,close:v.c,volume:v.v};
      }),now,a.limit);
    }
    const start=now-a.days*86400000;
    const rows:any[]=[];
    for(let from=start;from<now;){
      const r=await this.post({type:'fundingHistory',coin,startTime:from,endTime:now},s);
      ensure(Array.isArray(r)&&r.every(v=>v.coin===coin&&v.time>=from&&v.time<=now));
      rows.push(...r);if(r.length<500)break;
      ensure(rows.length<=721);from=r.at(-1).time+1;
    }
    return funding(rows.map(v=>({time:v.time,rate:v.fundingRate,kind:'Regular'})),1,false);
  }
}
