import {present} from '../presentation.js';
import {num,fmt,time,rawPrice} from '../metrics.js';
import {session,type Clock} from './session.js';
import type {Pair} from './catalog.js';
import {check} from './policy.js';

export const pct=(value:ReturnType<typeof num>)=>value.mul(100).toSignificantDigits(8).toFixed();
export const iso=(t:number)=>String(present({time:t}).time);
export function describe(p:Pair,at:number,clock?:Clock,mark?:any){
 const base={kind:p.kind,region:p.region,unitMultiplier:p.unitMultiplier,
    ...(p.expiry?{expiry:p.expiry}:{}),...(p.quote==='USDC'?{quoteNote:'以 USDC 计价'}:{})};
 if(p.kind==='crypto')return base;
 const hours=session(clock,p.region,at);
 if(p.market==='spot')return {...base,...hours,priceType:'token_last',underlying:p.underlying,
     multiplier:p.multiplier??null,underlyingConfirmed:p.underlyingConfirmed??false};
 const indexPrice=mark?rawPrice(mark.indexPrice):null;
 return {...base,...hours,priceType:'perp_mark',indexPrice,
   premiumPct:indexPrice?pct(num(rawPrice(mark.markPrice)).div(indexPrice).minus(1)):null}
}
export function interest(p:Pair,quantity:unknown,mark:unknown){
 const value=num(quantity);check(value.gte(0),'持仓数量无效');
 if(p.venue==='coin'){
   if(!p.contractSize)return {openInterest:null,openInterestUSD:null};
   const usd=value.mul(p.contractSize);
   return {openInterest:mark?fmt(usd.div(rawPrice(mark))):null,openInterestUSD:fmt(usd)}
 }
 const units=value.mul(p.contractSize??1);
 return {openInterest:fmt(units),openInterestUSD:mark?fmt(units.mul(rawPrice(mark))):null}
}
export function tick(p:Pair,t:any){
 check(t?.symbol===p.symbol,'行情代码不匹配');
 const amount=p.venue==='coin'?num(t.volume).mul(p.contractSize!):num(t.quoteVolume);
 check(amount.gte(0),'成交额无效');
 return {symbol:p.symbol,quote:p.quote,change24h:fmt(num(t.priceChangePercent).div(100)),turnover:fmt(amount),
   changeBasis:'24h',asOf:time(t.closeTime),oraclePrice:null}
}
export function sized(result:Record<string,any>,limit=6000){
 const output:any=present(result);
 const rows=['items','bars','daily','special','strikes','expiries','series'].filter(k=>Array.isArray(output[k]));
 while(JSON.stringify(output).length>limit){
   const key=rows.filter(k=>output[k].length>1).sort((a,b)=>output[b].length-output[a].length)[0];
   check(key,'结果过大，请缩小查询范围');
   if(['bars','daily','series'].includes(key))output[key].shift();else output[key].pop();
   output.truncated=true;
   output.returned=Object.fromEntries(rows.map(k=>[k,output[k].length]));
 }
 return output
}
