import {shape,intervals} from '../common.js';
import {num,rawPrice,fmt,time} from '../metrics.js';
import {check,type Venue} from './policy.js';
import {label,type Pair} from './catalog.js';
import {Quotes,list,int,fault,empty} from './quotes.js';
import {describe,sized,tick,iso,pct} from './format.js';

function filter(a:any){
 check(a.kind===undefined||['stock','crypto','commodity','fx','premarket'].includes(a.kind),'品种类别无效');
 return int(a.limit,10,20)
}
function score(p:Pair,k:string){
 if(p.symbol===k)return 0;
 if([p.base,p.underlying,p.name?.toUpperCase()].includes(k))return 1;
 return [p.symbol,p.name?.toUpperCase(),p.underlying].some(x=>x?.includes(k))?2:3
}
const summary=(p:Pair)=>({symbol:p.symbol,base:p.base,quote:p.quote,market:p.market,status:p.status,
 kind:p.kind,region:p.region,underlying:p.underlying,unitMultiplier:p.unitMultiplier,expiry:p.expiry,
 underlyingConfirmed:p.underlyingConfirmed,multiplier:p.multiplier,unknownType:p.unknownType});
export class Explore extends Quotes {
 protected venues:Venue[]=['usdm','spot'];
 async search(a:any,s:AbortSignal){
   shape(a,['query','kind','limit']);const limit=filter(a);
   const term=label(a.query).toUpperCase();
   const parts=await Promise.allSettled(this.venues.map(v=>this.catalog.get(v,s)));
   const missing=parts.flatMap((r,i)=>r.status==='rejected'?[{venue:this.venues[i],reason:fault(r.reason)}]:[]);
   const sheets=parts.flatMap(r=>r.status==='fulfilled'?[r.value]:[]);check(sheets.length,missing[0]?.reason);
   const matches=sheets.flatMap(t=>t.rows).filter(p=>score(p,term)<3&&(!a.kind||a.kind===p.kind));
   const items=matches.sort((x,y)=>score(x,term)-score(y,term)||Number(y.status==='TRADING')-Number(x.status==='TRADING')||
    Number(y.quote==='USDT')-Number(x.quote==='USDT')).slice(0,limit).map(summary);
   return sized({source:'binance',market:'search',symbol:term,quote:null,fetchedAt:Date.now(),stale:sheets.some(t=>t.stale),
     asOf:Math.min(...sheets.map(t=>t.asOf)),items,total:matches.length,missing,notes:sheets.flatMap(t=>t.warning?[t.warning]:[])},4000)
 }
 async hint(a:any,s:AbortSignal){
   shape(a,['query','market']);check(['spot','perp'].includes(a.market),'提示市场无效');
   const p=await this.pick(label(a.query),a.market,s);
   return {availableOn:'binance',symbol:p.symbol,error:'Hyperliquid 没有 '+a.query+'，币安有 '+p.symbol+(a.market==='spot'?' 现货':' 合约')}
 }
 async rank(a:any,s:AbortSignal){
   shape(a,['market','kind','sort','minTurnover','limit']);
   const limit=filter(a),{market='perp',sort='turnover',minTurnover=1000000}=a;
   check(['perp','spot'].includes(market)&&['turnover','losers','gainers'].includes(sort)&&typeof minTurnover==='number'&&
    Number.isFinite(minTurnover)&&minTurnover>=0,'榜单条件无效');
   const v=market==='spot'?'spot':'usdm';
   const [sheet,all]=await Promise.all([this.catalog.get(v,s),this.wire.get(v,'ticker/24hr',{},empty,s)]);
   check(!sheet.stale,sheet.warning||'品种表过期');
   const tickers=new Map(list(all).map(t=>[t.symbol,t]));
   let skipped=0;
   const data=sheet.rows.flatMap(p=>{
     if(p.market!==market||p.status!=='TRADING'||(a.kind&&p.kind!==a.kind))return [];
     const t=tickers.get(p.symbol);
     try{
       const price=rawPrice(t.lastPrice),row=tick(p,t);
       return Number(row.turnover)>=minTurnover?[{p,row,price}]:[]
     }catch{skipped++;return []}
   });
   check(data.length||!skipped,'榜单无有效报价');
   const value=(row:typeof data[number])=>Number(sort==='turnover'?row.row.turnover:row.row.change24h);
   const top=data.sort((a,b)=>(value(b)-value(a))*(sort==='losers'?-1:1)).slice(0,limit);
   const items=await Promise.all(top.map(async({p,row,price})=>{
     const extra=p.kind==='crypto'?{kind:p.kind,unitMultiplier:p.unitMultiplier}:await this.details(p,s);
     const {asOf,oraclePrice,...fields}=row;
     const mark=p.kind!=='crypto'&&v==='usdm'?await this.mark(p,s):null;
     return {...fields,...extra,...(mark?{markPrice:mark.markPrice}:{lastPrice:price})}
   }));
   return sized({source:'binance',market,quote:null,symbol:null,sort,asOf:top.length?Math.min(...top.map(t=>t.row.asOf)):null,
    fetchedAt:Date.now(),stale:false,skipped,items},4000)
 }
 async positioning(a:any,s:AbortSignal){
   shape(a,['coin','period','limit']);
   const period=a.period??'1h',limit=int(a.limit,24,48);
   check(typeof period==='string'&&Object.hasOwn(intervals,period),'统计周期无效');
   const p=await this.pick(label(a.coin),'perp',s),symbol=p.symbol;
   const [oi,ratios,buys,bases,extra]=await Promise.all([
     ...['openInterestHist','globalLongShortAccountRatio','takerlongshortRatio','basis'].map((k,i)=>
       this.load(p,k,i===3?{pair:p.pair!,contractType:'PERPETUAL',period,limit}:{symbol,period,limit},s).then(list)),
     this.details(p,s)
   ]);
   const byTime=(arr:any)=>new Map<number,any>(arr.map((r:any)=>[time(r.timestamp),r]));
   const ratio=byTime(ratios),taker=byTime(buys),basis=byTime(bases);
   const rows=list(oi).slice(-limit);
   const series=rows.map((r,i)=>{
     const t=time(r.timestamp),l=ratio.get(t),b=basis.get(t),a=taker.get(t);
     check(r.symbol===symbol&&(!l||l.symbol===symbol)&&(!b||b.pair===p.pair),'统计品种不匹配');
     const interest=num(r.sumOpenInterest);check(interest.gte(0),'持仓数据无效');
     const prev=i?num(rows[i-1].sumOpenInterest):null;
     return {time:t,openInterest:fmt(interest),openInterestChangePct:prev?.gt(0)?pct(interest.div(prev).minus(1)):null,
        accountRatio:l?fmt(num(l.longShortRatio)):null,takerRatio:a?fmt(num(a.buySellRatio)):null,
        basisPct:b?pct(num(b.basisRate)):null}
   });
   return sized({source:'binance',market:p.market,symbol,quote:p.quote,asOf:series.at(-1)!.time,fetchedAt:Date.now(),stale:false,
      ...extra,period,series,missingIntervals:series.filter(x=>x.accountRatio===null||x.takerRatio===null||x.basisPct===null).length})
 }
 override async query(method:string,a:any,s=AbortSignal.timeout(15000)):Promise<any>{
   if(method==='market.search')return this.search(a,s);
   if(method==='market.rank')return this.rank(a,s);
   if(method==='market.positioning')return this.positioning(a,s);
   return super.query(method,a,s)
 }
}
