import {Explore} from './explore.js';
import {check,type Venue} from './policy.js';
import {list,fault} from './quotes.js';
import {num,rawPrice,fmt,time} from '../metrics.js';
import {sized,pct,iso} from './format.js';
import {label,known} from './catalog.js';
import {shape} from '../common.js';

export class AllMarkets extends Explore {
 protected override venues:Venue[]=['usdm','spot','coin','alpha','options'];
 async options(a:any,s:AbortSignal){
   shape(a,['underlying','expiry']);
   const base=label(a.underlying).toUpperCase();
   check(a.expiry===undefined||typeof a.expiry==='string'&&/^\d{4}-\d\d-\d\d$/.test(a.expiry),'到期日格式无效');
   const sheet=await this.catalog.get('options',s);check(!sheet.stale,'期权表过期');
   const rows=sheet.rows.filter(r=>r.status==='TRADING'&&r.base===base&&(!a.expiry||r.expiry!.slice(0,10)===a.expiry));
   check(rows.length,'没有对应到期日的期权');
   const underlying=rows[0].pair!,keys=known(rows);
   const [mark,index]=await Promise.all([this.wire.get('options','mark',{},keys,s),this.wire.get('options','index',{underlying},keys,s)]);
   const byCode=new Map(list(mark).map(x=>[x.symbol,x.markIV]));
   const indexPrice=rawPrice(index.indexPrice);
   const dates=[...new Set(rows.map(p=>p.expiry!))].sort();
   const expiries=await Promise.all(dates.map(async expiry=>{
     const group=rows.filter(p=>p.expiry===expiry);
     const date=expiry.slice(0,10);
     const strikes=[...new Set(group.map(x=>Number(x.strike)))].sort((x,y)=>x-y);
     const atm=strikes.reduce((x,y)=>Math.abs(x-Number(indexPrice))<=Math.abs(y-Number(indexPrice))?x:y);
     const vols=(strike:number,side:string)=>{
       const code=group.find(p=>Number(p.strike)===strike&&p.side===side)?.symbol;
       const iv=code?byCode.get(code):null;
       return iv==null?null:pct(num(iv))
     };
     const near=[...strikes.filter(k=>k<Number(indexPrice)).slice(-10),...strikes.filter(k=>k>=Number(indexPrice)).slice(0,10)];
     const item={expiry:date,atm,callIVPct:vols(atm,'CALL'),putIVPct:vols(atm,'PUT'),
       ...(a.expiry?{strikes:near.map(k=>({strike:k,callIVPct:vols(k,'CALL'),putIVPct:vols(k,'PUT')}))}:{})};
     try{
       const oi=list(await this.wire.get('options','openInterest',{underlyingAsset:base,expiration:date.replaceAll('-','').slice(2)},keys,s));
       const sides=new Map(group.map(r=>[r.symbol,r.side]));
       let put=num(0),call=num(0);
       const seen=new Set<string>();
       for(const row of oi){
         const value=num(row.sumOpenInterest);
         check(sides.has(row.symbol)&&value.gte(0)&&!seen.has(row.symbol),'期权持仓异常');seen.add(row.symbol);
         if(sides.get(row.symbol)==='PUT')put=put.add(value);else call=call.add(value)
       }
       return {...item,putOpenInterest:fmt(put),callOpenInterest:fmt(call),putCallRatio:call.isZero()?null:put.div(call).toSignificantDigits(8).toFixed(),asOf:time(Number(oi[0].timestamp))}
     }catch(e){return {...item,putCallRatio:null,reason:fault(e)}}
   }));
   return sized({source:'binance',market:'options',symbol:underlying,quote:rows[0].quote,
    indexPrice,asOf:time(index.time),fetchedAt:Date.now(),stale:false,expiries},8000)
 }
 async status(s:AbortSignal){
  return Promise.all(this.venues.map(async venue=>{
    const started=performance.now();
    try{
     const sheet=await this.catalog.get(venue,s);
     return {venue,latencyMs:Math.max(1,Math.round(performance.now()-started)),asOf:iso(sheet.asOf),warning:sheet.warning,stale:sheet.stale,
       markets:sheet.rows.reduce<Record<string,number>>((result,p)=>{
         if(p.status!=='TRADING')return result;
         const key=p.market==='perp'&&p.kind!=='crypto'?'tradfi':p.market==='spot'&&p.kind==='stock'?'bstocks':p.market;
         result[key]=(result[key]??0)+1;return result
       },{})}
    }catch(e){return {venue,stale:true,warning:fault(e)}}
  }))
 }
 override async query(method:string,a:any,s=AbortSignal.timeout(15000)):Promise<any>{
   if(method==='market.options')return this.options(a,s);
   return super.query(method,a,s)
 }
}
