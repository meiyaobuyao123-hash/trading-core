import {dateBJ,start,guard,iso,type Row} from './http.js';
export function exchangeDay(raw:unknown){
  const s=String(raw).replace(/^(\d{4})(\d{2})(\d{2})$/,'$1-$2-$3');
  guard(/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(start(s))&&dateBJ(start(s))===s,'日期须为有效的 YYYY-MM-DD');
  return s;
}
export function calendar(items:Row[],now:number,requested?:string){
  const dates=[...new Set(items.map(x=>exchangeDay(x.date)))].sort();
  const today=dateBJ(now),min=(now-start(today))/60000,open=dates.includes(today);
  const session=!open?'休市':min<555?'盘前':min<570?'集合竞价':min<690?'交易中':min<780?'午休':min<900?'交易中':'已收盘';
  const live=open&&min>=555&&min<905;
  const fallback=dates.filter(x=>x<today||x===today&&min>=570).at(-1);
  if(requested&&!dates.includes(exchangeDay(requested))){
    const near=dates.sort((a,b)=>Math.abs(start(a)-start(requested))-Math.abs(start(b)-start(requested)))[0];
    guard(false,'非交易日或超出日历范围，最近交易日 '+(near??'未知'));
  }
  const tradeDate=requested??fallback;
  guard(tradeDate,'缺少最近交易日');
  // 交易日历只延伸到今天。跨午夜先重新查日历，遇到开盘前沿用的缓存绝不跨过下一次开盘。
  const nextOpen=start(today)+(open&&min<555?555:1440+555)*60000;
  return {today,session,tradeDate,live,nextOpen,now:iso(now)};
}
