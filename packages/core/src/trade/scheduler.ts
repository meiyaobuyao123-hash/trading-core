import {compare} from '../strategy/signal.js'
import D from 'decimal.js'
import {randomUUID} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {ensure} from '../market/metrics.js'
import {advance,guardTick,calendarAfter,type Guard,type Cursor,type Tick,type Program,type Move} from '../strategy/program.js'
import {type Grant,type Venue,closed} from './types.js'
import type {Ledger} from './ledger.js'
import type {TradeBroker} from './broker.js'
export type Scheduled={p:Program;c:Cursor;note:string}
const key=(id:string)=>'program/'+id
// A confirmed, untouched exit limit can rest while a trailing stop tightens.
export function blocksStep(row:import('./types.js').Order,kind:Program['kind']){
 const {response:r,intent:i}=row
 if(i.purpose==='protect')return +r.filled>0||!closed(r.state)&&r.state!=='pending'
 if((kind==='trailing'||kind==='dca')&&i.purpose==='reduce'&&i.orderType==='takeProfit'&&r.state==='pending'&&r.external&&r.filled==='0')return false
 return !closed(r.state)
}
export class Scheduler{
 private offered=new Map<string,{t:Tick;rowCount:number;until:number}>()
 private failures=new Map<string,number>()
 private rotating=0
 constructor(private db:Ledger,private broker:TradeBroker,private venue:(g:Grant)=>Venue|undefined,
  private active:(g:Grant)=>boolean,private notify:(id:string,message:string)=>void,private changed:(id:string)=>void=()=>{},private funding?:(g:Grant)=>Promise<string|undefined>){}
 read(id:string){return this.db.get<Scheduled>(key(id))}
 attach(g:Grant,p:Program,note:string){
  const id=g.strategy
  ensure(!this.read(id)&&this.broker.permits(g)&&!(p.resting&&p.local)&&!!p.local===!!g.local&&(!p.resting||g.environment==='demo')&&(p.kind===g.kind||p.kind==='trailing'&&g.kind==='single'),'策略已在运行或环境不匹配')
  const now=Date.now()
  const c={index:0,next:p.calendar?calendarAfter(p,now):now}
  this.db.set(key(id),{p,c,note})
  this.db.event(now,id,'scheduled')
 }
 guard(id:string){
  const item=this.db.get<Guard>('guard/'+id)
  return item&&!item.cursor.finished&&item.program.until>Date.now()?item:undefined
 }
 link(g:Grant,guard:Guard){
  const id=g.strategy
  ensure(!this.guard(id)&&this.can(g)&&guard.program.guardOnly&&guard.version===g.version&&guard.target===id,'原策略或信号已变化')
  this.db.set('guard/'+id,guard)
  this.db.event(Date.now(),id,'guard-armed')
 }
 private scheduled(g:Grant){
  const run=this.read(g.strategy)
  if(run)return run
  const guard=this.guard(g.strategy)
  if(guard)return {p:{...guard.program,terms:[]},c:{index:0,next:0,finished:true},note:''}
 }
 private can(g:Grant){
  const id=g.strategy,now=Date.now()
  return this.active(g)&&!this.db.ended(id)&&!this.db.getGrant(id).stopped&&!this.db.get('paused/'+id)&&
    !this.db.get('halt')&&this.broker.permits(g)&&g.expires>now&&!!this.venue(g)
 }
 async manage(id:string,op:'pause'|'continue'){
  const {g,stopped}=this.db.getGrant(id),run=this.read(id)
  ensure(run&&!stopped&&!this.db.ended(id),'策略未运行')
  for(const [k,{t}] of this.offered)if(t.id===id)this.offered.delete(k)
  this.failures.delete(id)
  if(op==='pause')return this.broker.manage(id,'pause')
  ensure(this.active(g)&&!this.db.get('halt')&&this.db.get('paused/'+id)&&g.expires>Date.now()&&await this.broker.reconcile(id),'请核对状态后恢复')
  ensure(!this.db.getGrant(id).stopped&&!this.db.get('inflight/'+id),'上一笔意图状态待核对')
  this.db.set('paused/'+id,false)
  return true
 }
 private async perform(g:Grant,run:Scheduled,m:Move){
  const id=g.strategy
  ensure(this.can(g),'已暂停')
  this.db.transaction(()=>{
   if(this.read(id))this.db.set(key(id),{...run,c:m.state})
   if(run.p.kind==='rule'){
    if(!run.c.gap&&m.state.gap)this.db.event(Date.now(),id,'signal-data-gap')
    if(run.c.gap&&!m.state.gap||run.c.observed!=null&&(m.state.observed??0)-run.c.observed>60000){
      this.db.event(Date.now(),id,'signal-resumed')
      this.notify(id,'行情中断后重新建立判断基准，没有补发中断期间的委托。')
    }
    if(m.order&&m.readings){
     const values=this.db.get<unknown[]>('signals/'+id)??[]
     this.db.set('signals/'+id,[...values,{at:Date.now(),terms:run.p.terms,values:m.readings}])
     this.db.event(Date.now(),id,'signal-trigger')
    }
   }
   if(m.skipped==='funds'&&(m.state.shortfalls??0)>=3)this.db.set('paused/'+id,true)
   if(m.guard){
    const guard=this.guard(id)!
    this.db.set('guard/'+id,{...guard,cursor:m.guard.state})
    if(m.guard.fire){
     const values=this.db.get<unknown[]>('signals/'+id)??[]
     this.db.set('signals/'+id,[...values.slice(-99),{at:Date.now(),terms:guard.program.terms,values:m.guard.readings}])
     this.db.event(Date.now(),id,'signal-'+guard.op)
    }
    if(m.guard.state.gap&&!guard.cursor.gap)this.db.event(Date.now(),id,'signal-data-gap')
    if(guard.cursor.gap&&!m.guard.state.gap)this.db.event(Date.now(),id,'signal-resumed')
   }
   if(m.order||m.tighten||m.exit||m.cancelLevel)this.db.set('inflight/'+id,true)
  })
  try{
   if(m.guard?.fire){
    const guard=this.db.get<Guard>('guard/'+id)!,pos=this.broker.position(g)
    ensure(guard.version===g.version&&guard.target===id&&(guard.op==='pause'||pos.qty.gt(0)&&guard.side===(pos.signed.lt(0)?'sell':'buy')),'目标持仓已变化')
    await this.broker.manage(id,guard.op,guard.op==='reduce'?guard.pct+'|'+pos.qty.toFixed()+'|'+g.version:undefined)
    this.changed(id)
    return true
   }
   if(m.skipped){
    this.notify(id,m.skipped==='lot'?'本次金额不足一手，已跳过':m.skipped==='late'?'迟到超过三十分钟，跳过本次定投':(m.state.shortfalls??0)>=3?'连续三次余额不足，已暂停定投':'余额不足，已跳过本次定投')
    return true
   }
   if(m.cancelLevel){
    const stale=this.db.rows(id).find(r=>r.intent.level===m.cancelLevel&&r.intent.orderType==='limit'&&r.response.state==='pending')
    ensure(stale&&g.kind==='grid','挂单已变化')
    await this.broker.cancelGrid(id,stale.id)
   }else if(m.exit)await this.broker.manage(id,'close')
   else if(m.tighten)await this.broker.manage(id,'changeStop',m.tighten)
   else if(m.order){
    const r=await this.broker.submit(m.order)
    ensure(!['unknown','rejected','recorded','sent'].includes(r.state),'委托未确认')
   }
   return true
  }catch{
   this.db.set('paused/'+id,true)
   this.notify(id,'策略已暂停，请核对本次委托和保护状态')
   throw Error('策略未能执行')
  }finally{this.db.set('inflight/'+id,false);if(m.order||m.exit||m.tighten||m.cancelLevel)this.changed(id)}
 }
 async next(visited:string[]=[]){
  const now=Date.now()
  for(const [k,q] of this.offered)if(now>=q.until)this.offered.delete(k)
  const list=this.db.active().filter(g=>!visited.includes(g.strategy)&&this.can(g)&&this.scheduled(g))
  for(let j=0;j<list.length;j++){
   const g=list[this.rotating++%list.length],id=g.strategy
   const {p,c}=this.scheduled(g)!,guard=this.guard(id)
   if(!guard&&(c.next>now||c.finished||p.until<=now)||[...this.offered.values()].some(v=>v.t.id===id))continue
   if(this.db.get('inflight/'+id)){
    this.db.set('paused/'+id,true)
    this.notify(id,'上次运行中断，请核对后停止策略')
    continue
   }
   const orders=this.db.rows(id)
   if(orders.some(r=>{
    if(!p.resting)return blocksStep(r,p.kind)
    if(r.intent.purpose==='protect')return blocksStep(r,p.kind)
    return !closed(r.response.state)&&!['pending','partial'].includes(r.response.state)
   }))continue
   const s=await this.venue(g)!.snapshot(g)
   ensure(s.tradable&&s.at<=Date.now()&&Date.now()-s.at<=10000&&s.platform===g.platform&&s.market===g.market&&s.account===g.account&&s.symbol===g.symbol&&s.environment===g.environment,'行情不可信')
   if(!this.can(g))continue
   const pos=this.broker.position(g)
   const t:Tick={id,market:g.market,platform:g.platform,single:g.single,rev:g.version,program:p,cursor:c,at:now,price:s.price,step:s.step,minimum:s.minimum,tick:s.tick,symbol:g.symbol,
    leverage:g.leverage,stop:g.stop??'',qty:(p.upperGuard?pos.signed:pos.qty).toFixed(),used:pos.cost.add(pos.reserved).toFixed(),side:g.side}
   // OpenD simulation supports regular limits only. The broker verifies the same order terms.
   if(g.platform==='futu')t.limitOnly=true
   if(p.kind==='grid'&&p.targetNet){
    const funding=g.market==='spot'?'0':await this.funding?.(g)
    if(funding!=null&&!this.db.get('adjust/'+id)){
     let net=pos.signed.mul(s.price).plus(funding)
     for(const {intent:i,response:r} of orders){
      if(i.purpose==='cancel')continue
      net=net.add(new D(r.avg).mul(r.filled).mul(i.side==='buy'?-1:1))
      if(!r.baseFee)net=net.minus(r.fee)
     }
     t.net=net.toFixed()
    }
   }
   const first=orders.slice(c.from??0).find(r=>r.intent.purpose==='open'&&+r.response.filled>0)
   if(first)t.first=first.response.avg
   if(p.resting)t.working=orders.slice(c.from??0).filter(r=>(r.intent.purpose==='open'||r.intent.purpose==='reduce'&&r.intent.orderType==='limit')&&
    (p.kind==='dca'||!closed(r.response.state))).map(({intent:i,response:r})=>({side:i.side,level:i.level,price:i.price,qty:i.qty,purpose:i.purpose,state:r.state,filled:r.filled}))
   if(pos.qty.gt(0))t.mean=pos.cost.div(pos.qty).toFixed()
   // Send the decision bit only, never the balance, to the strategy worker.
   if(guard)t.guard=guard
   if((p.kind==='rule'||guard)&&pos.qty.gt(0)){
    t.positionPnl=pos.qty.mul(s.price).sub(pos.cost).mul(pos.signed.lt(0)?-1:1).toFixed()
    if([...p.terms??[],...guard?.program.terms??[]].some(v=>v.metric==='liquidation_distance')){
     const price=await this.venue(g)?.liquidationPrice?.(g)
     if(price&&new D(price).gt(0))t.distance=new D(price).minus(s.price).abs().div(s.price).mul(100).toFixed()
    }
   }
   if(p.kind==='recurring'){
    const intent=advance(t).order
    if(intent&&new D(s.available).mul(t.leverage).lt(new D(intent.qty).mul(intent.price)))t.insufficient=true
   }
   const ref=randomUUID()
   this.offered.set(ref,{t,rowCount:orders.length,until:s.at+10000})
   return {ref,tick:t}
  }
  return null
 }
 failed(ref:string,reason:string){
  const q=this.offered.get(ref)
  this.offered.delete(ref)
  ensure(q,'无效决策引用')
  const {id,rev}=q.t,{g}=this.db.getGrant(id)
  if(g.version!==rev||!this.can(g))return false
  const n=(this.failures.get(id)??0)+1
  if(n<3){this.failures.set(id,n);return false}
  this.failures.delete(id)
  this.db.set('paused/'+id,true)
  this.db.event(Date.now(),id,'decision-failed')
  const cause=/^[一-鿿，。、： ]{1,60}$/.test(reason)?reason:'决策服务未返回有效结果'
  this.notify(id,'重要：策略决策连续三次失败，已暂停。'+cause)
  this.changed(id)
  return true
 }
 async send(ref:string,move:Move){
  const q=this.offered.get(ref)
  this.offered.delete(ref)
  ensure(q&&q.until>=Date.now(),'已过期')
  const id=q.t.id,{g}=this.db.getGrant(id),run=this.scheduled(g)
  if(q.t.program.kind==='rule'&&move.readings!=null)compare(q.t,move.readings,Date.now())
  if(q.t.guard&&move.guard?.readings!=null)compare(guardTick(q.t),move.guard.readings,Date.now())
  const checked=q.t.program.kind==='rule'?{...q.t,readings:move.readings}:q.t
  ensure(run&&isDeepStrictEqual(run.p,q.t.program)&&g.version===q.t.rev&&(g.stop??'')===q.t.stop&&isDeepStrictEqual(run.c,q.t.cursor)&&
   isDeepStrictEqual(this.guard(id),q.t.guard)&&this.db.rows(id).length===q.rowCount&&isDeepStrictEqual(advance(checked,move.guard?.readings),move),'意图和授权不符')
  this.failures.delete(id)
  if(isDeepStrictEqual(move,{state:run.c}))return true
  return this.perform(g,run,move)
 }
}
