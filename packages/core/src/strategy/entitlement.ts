import type {Book} from './book.js';
import {ensure} from '../market/metrics.js';

export type Ticket = {
 state:string; device:string; verifiedWall?:number; online?:boolean; deadline:number|null; offlineUntil:number; floor:number; features:string[];
};
const view=['ACTIVE','UNSAFE','CLOCK','STALE'];
const protective=['plan_status','strategy_status','strategy_stop','strategy_pause','journal_list','journal_close','draft_discard'];
const safe=['planView','defaultSource','events','seen','list','pause','pauseAll','stop','flatten','paper','cancelPending','discard'];
export function decide(p:{damaged:boolean;valid:boolean;same:boolean;status:string;exposure:boolean|null;now:number;expiresAt:number|null;clock:boolean;offlineDays:number;permanent:boolean;unsafe:boolean}){
 if(p.damaged)return 'DAMAGED';
 if(!p.valid)return 'UNACTIVATED';
 if(!p.same)return 'OTHER_MAC';
 if(p.status!=='active')return p.exposure!==false?'WINDDOWN':'ENDED';
 if(p.expiresAt!==null&&p.now>=p.expiresAt)return p.exposure!==false?'EXPIRED_WINDDOWN':'EXPIRED';
 if(p.clock)return 'CLOCK';
 if(!p.permanent&&p.offlineDays>=30)return 'STALE';
 return p.unsafe?'UNSAFE':'ACTIVE';
}
// 只接收父进程私有管道发来的摘要。外部工具请求不能更新通行状态。
export class Entitlement{
 private value?:Ticket;
 private high=0;
 update(x:Ticket){
  ensure(x&&typeof x.state==='string'&&/^[0-9a-f]{32}$/.test(x.device)&&
   [...view,'WINDDOWN','ENDED','EXPIRED','EXPIRED_WINDDOWN','OTHER_MAC','UNACTIVATED','DAMAGED'].includes(x.state)
   &&[x.floor,x.offlineUntil].every(Number.isSafeInteger)&&(x.deadline===null||Number.isSafeInteger(x.deadline))
   &&Array.isArray(x.features)&&x.features.every(v=>['binance','cn_stock','futu'].includes(v)),'授权摘要无效');
  this.value=structuredClone(x);this.high=x.floor;
 }
 state(now=Date.now()){
  const v=this.value;
  const delta=v?.online&&Number.isSafeInteger(v.verifiedWall)?v.verifiedWall!-v.floor:0;
  this.high=Math.max(this.high,delta>300000?now-delta:now);
  if(!v)return 'UNACTIVATED';
  if(!view.includes(v.state))return v.state;
  if(v.deadline!==null&&this.high>=v.deadline)return 'EXPIRED_WINDDOWN';
  if(now<this.high-600000)return 'CLOCK';
  return this.high>=v.offlineUntil?'STALE':v.state;
 }
 expiryNote(){
  const d=this.value?.deadline;
  if(!d||d>Math.max(Date.now(),this.high)+7*86400000)return '';
  return new Date(d).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})+' 北京时间到期，到期后只减仓、不加仓。';
 }
 continuing(){return view.includes(this.state())}
 module(name:string){return this.value?.features.includes(name)===true}
 permitsSource(f?:{source?:string;market?:string}){
  if(!f)return true
  const name=f.source==='binance'?'binance':f.market==='cn_stock'?'cn_stock':['us_stock','hk_stock'].includes(f.market??'')?'futu':''
  return !name||this.module(name)
 }
 require(op:string){
  if(safe.includes(op)||protective.includes(op))return;
  ensure(this.state()==='ACTIVE','授权受限，请在设置中核对或续费。仍可停止策略和模拟平仓。');
 }
 // 已有策略继续监控，但任何非 ACTIVE 状态都不能增仓或反向穿零。
 permits(qty:number,side:number,amount:number){
  return this.state()==='ACTIVE'||qty*side<0&&amount>0&&amount<=Math.abs(qty);
 }
 reconcile(book:Book){
  const device=this.value?.device;
  if(!device)return;
  book.tx(()=>{
   book.db.exec('CREATE TABLE IF NOT EXISTS license_owner (slot INTEGER PRIMARY KEY CHECK(slot=1), device TEXT NOT NULL)');
   const old=book.db.prepare('SELECT device FROM license_owner WHERE slot=1').get()?.device;
   const moved=!!old&&old!==device;
   {
    for(const r of book.list('strategies')){
     const disabled=!this.permitsSource(r.fields)
     if(!disabled&&!moved&&this.continuing())continue;
     if(r.archived||r.state==='正在停止')continue;
     const p=r.paper;
     if(r.state!=='运行中'&&!p?.orders?.length&&!(moved&&r.state==='已暂停')&&!r.autoPause)continue;
     delete r.autoPause;
     if(p){
      const protectedPosition=Number(p.qty)!==0&&!!p.stop;
      book.log(r.id,'核对保护',protectedPosition?'保留模拟止损':Number(p.qty)?'持仓没有保护，请立即核对':'无持仓');
      // 只处理本机模拟网格的未成交委托。保护条件保存在独立的 stop 字段中。
      p.orders=[];book.log(r.id,'取消模拟挂单','停止执行原网格');
     }
     r.state='已暂停';r.rev++;delete r.pending;
     r.next=disabled?'该行情模块未开通，请先核对授权':moved?'已换设备，请核对原设备挂单后手动恢复':'授权受限，已有持仓仍可平仓，请核对止损';
     if(moved)r.deviceReview=true;
     book.save(r,'strategies');
    }
   }
   if(old!==device)book.db.prepare('INSERT OR REPLACE INTO license_owner VALUES(1,?)').run(device);
  });
 }
}
