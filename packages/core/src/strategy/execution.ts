// Only the paper port is implemented. This file has no exchange client or network access.
import D from 'decimal.js';
import {ensure} from '../market/metrics.js';
import type {Fields as R} from './evidence.js';
export type Limits={single:number;gross:number;leverage:number;loss:number;count:number};
export const keys=['single','gross','leverage','loss','count'] as const;
export function limits(value:Limits){
 ensure(value&&Object.keys(value).length===keys.length&&keys.every(k=>Number.isFinite(value[k])&&value[k]>0&&value[k]<=1e9)
  &&Number.isInteger(value.count)&&value.count<=100&&Number.isInteger(value.leverage)&&value.leverage<=100,'各项限额必须是正数，数量和杠杆用整数');
 return Object.fromEntries(keys.map(k=>[k,value[k]])) as Limits
}
export function checkLimits(l:Limits|undefined,v:R){
 if(!l)return ['未设置限额'];
 return [[v.single,l.single,'单笔名义金额'],[v.gross,l.gross,'总占用'],[v.leverage,l.leverage,'杠杆'],[v.count,l.count,'运行数量'],[v.loss,l.loss,'日亏损']]
  .filter(([value,cap,label])=>!Number.isFinite(value)||value<0||(label==='日亏损'?value>=cap:value>cap)).map(x=>String(x[2]))
}
// Isolated account-side simulation. Only a host-owned database issues grants.
// It does not accept a remote credential, order endpoint or exchange adapter.
export class PaperGuard{
 constructor(private db:import('node:sqlite').DatabaseSync){
   db.exec('CREATE TABLE IF NOT EXISTS grants(id TEXT PRIMARY KEY,params TEXT,cap REAL,loss REAL DEFAULT 0);CREATE TABLE IF NOT EXISTS guard_limits(id INTEGER PRIMARY KEY,prefs TEXT);CREATE TABLE IF NOT EXISTS reservations(orderRef TEXT PRIMARY KEY,id TEXT,margin REAL);')
 }
 settings(value:Limits){this.db.prepare('INSERT OR REPLACE INTO guard_limits VALUES(1,?)').run(JSON.stringify(limits(value)))}
 confirm(id:string,v:{symbol:string;market:string;leverage:number;capital:number;side:string;expires:number}){
   ensure(v.expires>Date.now()&&['perp','spot'].includes(v.market)&&v.capital>0&&Number.isFinite(v.capital)&&Number.isInteger(v.leverage)&&v.leverage>0&&(v.market!=='spot'||v.leverage===1),'无效的启动授权');
   const l=this.db.prepare('SELECT prefs FROM guard_limits').get();
   ensure(l,'未设置限额');
   const used=this.db.prepare('SELECT COUNT(*) AS n,sum(cap) AS capital FROM grants').get()!;
   const pref=JSON.parse(String(l.prefs));
   ensure(Number(used.n)<pref.count&&Number(used.capital??0)+v.capital<=pref.gross&&v.leverage<=pref.leverage,'超过账户限额');
   this.db.prepare('INSERT INTO grants(id,params,cap) VALUES(?,?,?)').run(id,JSON.stringify(v),v.capital)
 }
 revoke(id:string){this.db.prepare('DELETE FROM grants WHERE id=?').run(id)}
 reserve(v:R,loss:number){
  this.db.exec('BEGIN IMMEDIATE');
  try{
   const row=this.db.prepare('SELECT * FROM grants WHERE id=?').get(v.id);
   ensure(row&&v.source==='hyperliquid','缺少授权');
   const p=JSON.parse(String(row.params));
   ensure(p.expires>Date.now(),'授权已过期');
   ensure(['symbol','market','leverage','side'].every(k=>v[k]===p[k]),'请求越权');
   const used=this.db.prepare('SELECT sum(margin) AS n FROM reservations WHERE id=?').get(v.id)!;
   const total=this.db.prepare('SELECT count(*) AS n,sum(cap) AS capital FROM grants').get()!;
   const l=JSON.parse(String(this.db.prepare('SELECT prefs FROM guard_limits').get()?.prefs));
   const single=Number(v.price)*Number(v.qty),margin=single/p.leverage;
   ensure(Number(v.price)>0&&Number(v.qty)>0&&Number(used.n??0)+margin<=Number(row.cap) &&
   !checkLimits(l,{single,leverage:p.leverage,gross:Number(total.capital),count:Number(total.n),loss}).length,'账户独立限额拒绝');
   this.db.prepare('INSERT INTO reservations VALUES(?,?,?)').run(v.orderRef,v.id,margin);
   this.db.exec('COMMIT')
  }catch(e){this.db.exec('ROLLBACK');throw e}
 }
}
export type Depth={bids:string[][];asks:string[][]};
export interface ExecutionPort{
 simulate(side:1|-1,qty:D,mark:D,depth:Depth,slippage:number):{price:D;size:D}[]
}
export class PaperDepth implements ExecutionPort{
 simulate(side:1|-1,qty:D,mark:D,depth:Depth,slippage:number){
   const levels=side===1?depth.asks:depth.bids,executions:{price:D,size:D}[]=[];
   let prior:D|undefined;
   for(const line of levels){
    const price=new D(line[0]),size=new D(line[1]);
    ensure(price.gt(0)&&price.isFinite()&&size.gt(0)&&size.isFinite()&&(!prior||price.sub(prior).mul(side).gte(0)),'盘口数据异常');
    prior=price;
    if(price.div(mark).minus(1).mul(side).gt(slippage))break;
    const fill=D.min(size,qty);if(fill.gt(0))executions.push({price,size:fill});
    qty=qty.sub(fill);if(qty.isZero())break
   }
   return executions
 }
}
export function onceThrough(previous:D,now:D,level:D,buy:boolean){
 return buy?previous.gte(level)&&now.lt(level):previous.lte(level)&&now.gt(level)
}
export function allocate(s:R,side:number,raw:D,price:D,rate:D){
 const pos=new D(s.qty),old=new D(s.avg);
 const fee=price.mul(raw).mul(rate),size=s.spot&&side===1?raw.mul(new D(1).minus(rate)):raw;
 const signed=size.mul(side),newQty=pos.add(signed),closing=pos.mul(signed).lt(0);
 ensure(!s.spot||newQty.gte(0),'模拟持币不足');
 const realized=closing?D.min(pos.abs(),size).mul(price.sub(old)).mul(D.sign(pos)):new D(0);
 const average=newQty.isZero()?new D(0):!closing?pos.abs().mul(old).add(price.mul(size)).div(newQty.abs()).toSignificantDigits(16,D.ROUND_FLOOR):newQty.mul(pos).lt(0)?price:old;
 const used=newQty.abs().mul(average).div(s.leverage);
 ensure(used.lte(s.cap)||newQty.abs().lte(pos.abs()),'模拟单会超出确认本金');
 Object.assign(s,{qty:newQty.toString(),avg:average.toString(),realized:new D(s.realized).add(realized).toString(),fees:new D(s.fees).add(fee).toString()});
 return {qty:size.toString(),gross:raw.toString(),price:price.toString(),fee:fee.toString(),side:side>0?'买入':'卖出',realized:realized.toString()}
}
export function schedule(f:R,after:number){
 if(f.every==='hours')return after+f.hours*3600000;
 const [h,m]=f.time.split(':').map(Number);
 for(let i=0;i<=367;i++){
  const local=new Date(after);local.setHours(12,0,0,0);local.setDate(local.getDate()+i);
  if(f.every==='week'&&(local.getDay()||7)!==f.weekday)continue;
  if(f.every==='month'&&local.getDate()!==Math.min(f.monthDay,new Date(local.getFullYear(),local.getMonth()+1,0).getDate()))continue;
  local.setHours(h,m,0,0);
  if(local.getHours()!==h)local.setMinutes(0);
  if(+local>after)return +local
 }
 throw Error('请核对定投时刻')
}
export function rebuild(lines:string[],blank:number,unit:string){
 ensure(Number.isInteger(blank)&&blank>=0&&blank<lines.length,'网格空线无效');
 return lines.flatMap((price,i)=>i===blank?[]:[{i,price,side:i<blank?1:-1,size:unit}])
}
export function verifyGrid(orders:R[],n:number,empty:number){
 return orders.length===n&&new Set(orders.map(x=>x.i)).size===n&&orders.every(x=>x.i>=0&&x.i<=n&&x.side===(x.i<empty?1:-1)&&x.i!==empty)
}
