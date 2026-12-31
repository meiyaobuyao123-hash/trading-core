import Decimal from 'decimal.js';

// Display strings only. Preserve all fractional digits and avoid binary conversion.
export function amount(value?:string|null, currency?:string):string {
  if(value==null || value==='')return '—';
  const match=/^([+-]?)(\d+)(?:\.(\d+))?$/.exec(value);
  if(!match)return value;
  const [,sign,integer,raw='']=match;
  const fraction=currency && ['USD','USDC','USDT'].includes(currency) ? raw.padEnd(2,'0') : raw;
  return (sign==='-'?'−':sign)+integer.replace(/\B(?=(\d{3})+(?!\d))/g,',')+(fraction?'.'+fraction:'');
}

export function money(raw?:string|null):string {
  if(raw==null || raw==='')return '—';
  const value=new Decimal(raw);
  if(!value.isZero() && value.abs().lt('0.01'))return amount(raw);
  return amount(value.toFixed(2, Decimal.ROUND_HALF_UP));
}

export function marginMode(mode?:string) {
  return mode==='cross'?'全仓':mode==='isolated'?'逐仓':mode;
}

export function leverage(value?:string){
  return value ? amount(value)+'x' : '—';
}

export function localTime(ms?:number, now=Date.now()):string {
  if(ms==null || !Number.isFinite(ms))return '—';
  const date=new Date(ms), ref=new Date(now);
  const pad=(value:number)=>String(value).padStart(2,'0');
  const hm=pad(date.getHours())+':'+pad(date.getMinutes());
  if(date.toDateString()===ref.toDateString())return hm+':'+pad(date.getSeconds());
  const prefix=date.getFullYear()===ref.getFullYear()?'':date.getFullYear()+'-';
  return prefix+pad(date.getMonth()+1)+'-'+pad(date.getDate())+' '+hm;
}

export function short(value:string) {
  const chars=Array.from(value);
  return chars.length>20 ? chars.slice(0,20).join('')+'…' : value;
}
// Values used in requests and stored receipts never pass through display formatting.
export function displayMoney(raw:unknown){
 if(raw==null||raw===''||!Number.isFinite(Number(raw)))return '—'
 const n=new Decimal(String(raw))
 return !n.isZero()&&n.abs().lt('.01')?(n.lt(0)?'>−0.01':'<0.01'):money(n.toString())
}
export function displayNumber(raw:unknown,kind:'price'|'size'|'pct'|'funding',step?:string){
 if(raw==null||raw===''||!Number.isFinite(Number(raw)))return '—'
 const n=new Decimal(String(raw))
 if(kind==='pct'||kind==='funding')return amount(n.toFixed(kind==='pct'?2:4))+'%'
 if(!step||!new Decimal(step).gt(0))return amount(n.toFixed())
 const s=new Decimal(step), rounded=n.div(s).round().mul(s)
 return amount(kind==='size'?rounded.toFixed():rounded.toFixed(s.decimalPlaces()))
}

export function pnlText(raw:unknown){
 const text=displayMoney(raw)
 return Number(raw)>0?'+'+text:text
}
export function netEquity(balance:{cash:string|number,floating:string|number}){
 return new Decimal(balance.cash).add(balance.floating).sub(10000).toString()
}
export function quoteUnit(f:{source?:string}){return f.source==='binance'?'USDT':'USDC'}
