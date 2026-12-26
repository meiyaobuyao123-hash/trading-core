import {num,ensure} from './metrics.js';

// Apply display units only to the final tool value. Keep upstream timestamps
// and dimensionless fractions for arithmetic, expiry and pagination.
function localTime(value:number){
  const date=new Date(value);
  const offset=-date.getTimezoneOffset();
  ensure(Number.isFinite(offset));
  const digits=(n:number)=>String(n).padStart(2,'0');
  const wall=new Date(value+offset*60000).toISOString().replace(/(?:\.000)?Z$/,'');
  return wall+(offset<0?'-':'+')+digits(Math.floor(Math.abs(offset)/60))+':'+digits(Math.abs(offset)%60);
}
const times=new Set(['asOf','fetchedAt','start','end','time']);
const ratios=new Set(['change24h','rate','hourly','annualized','mean','max','min','positive','negative','total','volumeRatio']);
const calculated=new Set(['openInterestUSD','ema20','ema50','rsi14','atr14','high20','low20','quantity','notional']);
function display(key:string,value:unknown):[string,unknown] {
  if(key==='day')return ['dayUTC',value];
  if(times.has(key))return [key,value===null?null:localTime(Number(value))];
  if(key==='percent')return ['distancePct',value];
  if(key==='spreadBps')return ['spreadPct',num(value).div(100).toSignificantDigits(8).toFixed()];
  if(ratios.has(key))return [key+'Pct',value===null?null:num(value).mul(100).toSignificantDigits(8).toFixed()];
  if(calculated.has(key)&&value!==null)return [key,num(value).toSignificantDigits(8).toFixed()];
  if(Array.isArray(value))return [key,value.map(row=>present(row))];
  if(value!==null&&typeof value==='object')return [key,present(value)];
  return [key,value];
}
export function present(data:object):Record<string,unknown>{
  return Object.fromEntries(Object.entries(data).map(([key,value])=>display(key,value)));
}
