// Durable simulation boundary. There is no credential or network client here.
import {createHash} from 'node:crypto';
import {ensure} from '../market/metrics.js';
import type {Fields as R} from './evidence.js';
import type {Book} from './book.js';
import {rebuild,verifyGrid} from './execution.js';
export const localId=(strategy:string,purpose:string,level:number,cycle:number,attempt:number)=>
 createHash('sha256').update(JSON.stringify(['paper','simulation',strategy,purpose,level,cycle,attempt])).digest('hex').slice(0,32);

export function planAttempt(v:R,now:number,remote:number,reduceOnly=false){
 const diff=Math.abs(remote-now);
 ensure(reduceOnly||diff<=10000,'模拟行情时间偏差超过 10 秒，已停止开新单');
 const stamp=Math.max(now,(v.stamp??0)+1);
 const id=localId(v.strategy,v.purpose,v.level,v.cycle,v.attempt);
 return {id,stamp,expiry:stamp+15000,warning:diff>2000,state:'准备下单',probes:0,tryAt:stamp+10000}
}
// Caller checks by reference. A timeout alone must never create a second simulated intent.
export function reconcile(row:R,now:number,observed:'found'|'absent'|'unknown'){
 if(row.state==='已确认'||observed==='found')return {...row,state:'已确认'};
 if(now<row.tryAt)return row;
 if(observed==='absent'&&now>=row.expiry+5000)return {...row,state:'可重新计划'};
 const ms=[1000,2000,4000,8000][Math.min(row.probes,3)];
 return {...row,probes:row.probes+1,state:'结果不明',tryAt:now+ms}
}
export class Receipts{
 constructor(private book:Book){book.db.exec('CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY,stamp INTEGER NOT NULL,body TEXT)')}
 add(id:string,stamp:number,row:R){
   ensure(/^[a-f0-9]{32}$/.test(id)&&Number.isSafeInteger(stamp),'成交编号有误');
   return this.book.db.prepare('INSERT OR IGNORE INTO receipts VALUES(?,?,?)').run(id,stamp,JSON.stringify(row)).changes===1
 }
}
export function rebuildFromBook(points:string[],unit:string,base:number,delta:number,partial?:R){
 const empty=base-delta,orders=rebuild(points,empty,unit);
 if(partial){
  const current=orders.find(x=>x.i===partial.i);
  ensure(current&&+partial.filled>0&&+partial.filled<+unit,'需要核对部分成交');
  current.size=String(+unit-Number(partial.filled))
 }
 ensure(verifyGrid(orders,points.length-1,empty),'网格重排失败');
 return {orders,empty}
}
export function reconcileWallet(wallet:number,ledger:number[]){
 ensure(Number.isFinite(wallet)&&wallet>=0&&ledger.every(x=>x>=0&&Number.isFinite(x)),'模拟余额无效');
 return wallet>=ledger.reduce((s,n)=>s+n,0)
}
