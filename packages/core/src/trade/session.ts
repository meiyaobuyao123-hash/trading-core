import {Funding} from './funding.js'
import D from 'decimal.js'
import {createHash} from 'node:crypto'
import {setTimeout as sleep} from 'node:timers/promises'
import {ensure} from '../market/metrics.js'
import {Entitlement,type Ticket} from '../strategy/entitlement.js'
import {Activation,type TrialPort} from './activation.js'
import {Scheduler} from './scheduler.js'
import {TradeBroker} from './broker.js'
import {AccountUnavailable} from './adapters/transport.js'
import {Ledger} from './ledger.js'
import {type Venue,type Grant,type Intent,type Group,day,group,venues,closed,shape} from './types.js'

type Platform=Grant['platform']
type Environment=Grant['environment']
export type Identity={platform:Platform;environment:Environment;account:string}
export type Channel=Identity & {ownerProof?():Promise<string>;api:Venue;canSchedule?():boolean;refreshExpiry?():Promise<void>;credentialDays?():number|undefined;destroy():void}
const binding=(x:Identity)=>[x.platform,x.environment,x.account].join('/')
export const draftDigest=(g:Omit<Grant,'hash'>)=>{
 const fields=Object.entries(g).filter(([k])=>k!=='hash').sort(([a],[b])=>a<b?-1:a>b?1:0)
 return createHash('sha256').update(JSON.stringify(fields)).digest('hex')
}
export class Session{
 private licence=new Entitlement()
 private trials=new Map<string,{flow:Activation;channel:Channel}>()
 private channels=new Map<string,Channel>()
 private broker:TradeBroker
 readonly scheduler:Scheduler
 private lastFull=new Map<string,{at:number;count:number}>()
 private polling=false
 private shutdown=new AbortController()
 private recovering=new Set<Promise<void>>()
 private checked=0
 private checkpointLock=false
 private stale=true // clock / restore only, never the result of another venue's reconciliation
 private failed=new Set<string>()
 private scope(g:Grant){return [binding(g),g.market,g.symbol].join('/')}
 private ready(g:Grant){
  const k=this.scope(g)
  if(this.failed.has(k))throw Error(({binance:'币安',okx:'欧易',hyperliquid:'链上平台',futu:'富途',fund:'基金'})[g.platform]+'该标的尚未核对，请检查连接或持仓')
  return this.channels.has(binding(g))
 }
 private reducing(){return ['EXPIRED','ENDED','EXPIRED_WINDDOWN','WINDDOWN'].includes(this.licence.state())}
 private pendingExpiry=new Set<string>()
 private async windDown(g:Grant){
  const id=g.strategy
  if(!this.reducing()||this.db.ended(id))return
  const pending=()=>this.db.rows(id).filter(r=>r.intent.purpose==='open'&&!closed(r.response.state))
  if(!this.db.getGrant(id).stopped||pending().length){
   this.db.stop(id)
   if(this.channels.has(binding(g))){
    try{await this.broker.manage(id,'stop')}catch{/* Never infer a cancellation from a timeout. */}
   }
   const remaining=pending()
   for(const r of remaining)if(!this.pendingExpiry.has(r.id)){
    this.notify(id,'紧急：授权失效，'+g.symbol+' 开仓单 '+r.id+' 未确认撤销，请到平台处理')
    this.pendingExpiry.add(r.id)
   }
   return remaining.length===0
  }
  return true
 }
 private next=0
 private unavailable=new Set<string>()
 private funding:Funding
 constructor(private db:Ledger,private live:boolean,private notify:(ref:string,message:string)=>void,private demo=false){
  this.funding=new Funding(db)
  this.broker=new TradeBroker(db,{
   time:Date.now,active:()=>!this.checkpointLock&&this.licence.state()==='ACTIVE'&&!this.stale,
   enabled:g=>this.ready(g),
   venue:g=>{const c=this.channels.get(binding(g));ensure(c,'尚未开通');return c.api},
   notify,wait:ms=>sleep(ms,undefined,{signal:this.shutdown.signal})
  },live)
  this.scheduler=new Scheduler(db,this.broker,g=>this.channels.get(binding(g))?.api,g=>!this.checkpointLock&&this.valid(g.platform)&&!this.stale&&!this.failed.has(this.scope(g))&&!db.get('stop/'+binding(g)),notify,id=>{this.lastFull.delete(id);this.next=0},async g=>{
   const v=this.channels.get(binding(g))?.api
   if(!v)return undefined
   await this.funding.refresh(g,v,Date.now())
   const f=this.funding.view(g)
   return f.fundingPending?undefined:f.funding??'0'
  })
 }
 // Only a verified adapter on the separate credential pipe can install a binding.
 begin(channel:Channel,port:TrialPort){
  const k=binding(channel)
  ensure(this.live||channel.environment==='demo','当前版本不支持实盘')
  ensure(!this.channels.has(k)&&!this.trials.has(k),'重复绑定')
  const flow=new Activation(this.db,channel,port,Date.now,()=>this.licence.state()==='ACTIVE',step=>this.notify('trial',step))
  this.trials.set(k,{flow,channel})
  return flow
 }
 attach(identity:Identity){
  const trial=this.trials.get(binding(identity))
  ensure(trial,'尚未完成平台验证')
  const channel=trial.flow.verified()
  ensure(venues.includes(channel.platform)&&['live','demo'].includes(channel.environment)&&/^[0-9a-f]{32}$/.test(channel.account),'绑定无效')
  ensure(this.live||channel.environment==='demo','当前版本不支持实盘')
  const k=binding(channel)
  ensure(!this.channels.has(k),'重复绑定')
  this.trials.delete(k);this.channels.set(k,channel);this.stale=true
  void channel.refreshExpiry?.().catch(()=>this.notify("license","无法核对平台授权到期时间，请检查连接"))
 }
 // Persist only a trading checkpoint. Both executables keep the newest execution ledger.
 private checkpoint(){
  return this.db.active().map(g=>{
   const id=g.strategy,rows=this.db.rows(id),pos=this.owned(g)
   ensure(this.channels.has(binding(g))&&!this.db.get('inflight/'+id)&&!this.db.get('mismatch/'+id)&&
    !this.db.get('review/'+this.scope(g))&&!this.db.get('blocked/'+id)&&
    rows.every(r=>closed(r.response.state)||['pending','partial'].includes(r.response.state)&&!!r.response.external),
    '持仓、保护或在途订单未核对，不能更新')
   return {id,version:g.version,qty:pos.signed.toFixed(),paused:!!this.db.get('paused/'+id),stopped:this.db.getGrant(id).stopped,
    orders:rows.map(r=>[r.id,r.response.state,r.response.filled,r.response.external??''])}
  }).sort((a,b)=>a.id.localeCompare(b.id))
 }
 async freezeForUpdate(){
  this.checkpointLock=true
  try{
   ensure(await this.poll(true),'对账未完成，不能更新')
   const before=this.db.get<ReturnType<Session['checkpoint']>|null>('update/trades')
   if(!before){
    const checkpoint=this.checkpoint()
    this.db.transaction(()=>{
     this.db.set('update/trades',checkpoint)
     for(const r of checkpoint)this.db.set('paused/'+r.id,true)
    })
   }else this.checkpoint()
   return true
  }catch(e){this.checkpointLock=false;throw e}
 }
 async resumeAfterUpdate(){
  const before=this.db.get<ReturnType<Session['checkpoint']>|null>('update/trades')
  if(!before){this.checkpointLock=false;return true}
  this.checkpointLock=true
  try{
   if(before.some(r=>!this.channels.has(binding(this.db.getGrant(r.id).g))))return false
   ensure(await this.poll(true),'平台未完成对账')
   const now=this.checkpoint()
   const match=now.length===before.length&&before.every((r,i)=>now[i].paused&&
    JSON.stringify({...r,paused:true})===JSON.stringify(now[i]))
   ensure(match,'订单或持仓已发生变化')
   this.db.transaction(()=>{
    for(const r of before)if(!r.paused&&!r.stopped)this.db.set('paused/'+r.id,false)
    this.db.set('update/trades',null)
    this.db.event(Date.now(),'update','reconciled')
   })
   return true
  }catch{
   this.db.transaction(()=>{
    for(const g of this.db.active())this.db.set('paused/'+g.strategy,true)
    this.db.set('update/trades',null)
    this.db.event(Date.now(),'update','paused')
   })
   this.notify('license','更新前后订单或持仓未核对一致，策略保持暂停。请逐个平台核对。')
   return false
  }finally{this.checkpointLock=false}
 }
 async verifyFor(g:Grant){
  if(this.polling)throw Error('正在核对订单，请稍后确认')
  await this.poll(true)
  ensure(this.ready(g)&&!this.stale&&!this.db.get('review/'+this.scope(g)),'请先核对该标的的持仓')
 }
 async poll(force=false){
  const now=Date.now()
  if(this.polling)return false
  if(now-this.checked>45000||now<this.checked)this.stale=true
  if(!force&&!this.stale&&now<this.next)return this.failed.size===0
  this.polling=true
  let pending=false,ok=true
  try{
   const jobs:Promise<void>[]=[],failed=new Set<string>()
   for(const g of this.db.active()){
    if(!this.channels.has(binding(g))){
     if(this.reducing()&&!await this.windDown(g)){ok=false;failed.add(this.scope(g));pending=true}
     continue
    }
    if(this.db.get('local/'+g.strategy)||this.db.rows(g.strategy).some(x=>!closed(x.response.state)))pending=true
    const id=g.strategy
    jobs.push((async()=>{
     if(this.reducing())this.db.stop(id)
     try{
      const last=this.lastFull.get(id),rows=this.db.rows(id)
      if(!force&&!this.stale&&!this.reducing()&&last&&last.count===rows.length&&now>=last.at&&now-last.at<15000&&
       !this.failed.has(this.scope(g))&&!this.db.get('local/'+id)&&!this.db.get('review/'+this.scope(g))&&
       !rows.some(x=>!closed(x.response.state)&&x.response.state!=='pending')&&['binance','okx','hyperliquid'].includes(g.platform)){
       const held=await this.channels.get(binding(g))!.api.position(g).catch(()=>null)
       if(held!=null&&new D(held).eq(this.broker.position(g).qty))return true
      }
      const matched=await this.broker.reconcile(id)
      if(matched&&!this.reducing())void this.funding.refresh(g,this.channels.get(binding(g))!.api,now)
      if(matched)this.lastFull.set(id,{at:now,count:this.db.rows(id).length})
      else this.lastFull.delete(id)
      return matched
     }
     finally{if(this.reducing()&&!(await this.windDown(g))&&!this.db.ended(id)){failed.add(this.scope(g));ok=false}}
    })().then(result=>{
     if(!result){ok=false;failed.add(this.scope(g))}
     else this.unavailable.delete(id)
    },error=>{
     ok=false;failed.add(this.scope(g))
     if(error instanceof AccountUnavailable){
      if(!this.unavailable.has(id))this.notify(id,'需要你处理：平台拒绝验证。已暂停开仓，请查看记录并核对平台持仓、挂单和保护单')
      this.unavailable.add(id)
     }else if(!this.stale)this.notify(id,'平台未能核对，请处理')
    }))
   }
   await Promise.all(jobs)
   this.checked=Date.now();this.next=this.checked+(this.db.active().some(h=>this.db.rows(h.strategy).some(o=>o.response.state==='unknown'))?1000:pending||this.db.active().length?3000:30000);this.failed=failed;this.stale=false;return ok
  }finally{this.polling=false}
 }
 // Called exclusively by the intent dispatcher. There is no command selector here.
 async intent(x:Intent){
  if(this.stale||Date.now()-this.checked>45000)await this.poll(true)
  const result=await this.broker.submit(x)
  if(result.state==='unknown'){
   // Capture identity before shutdown. Abort only backoff timers, never discard a pending order.
   const scope=this.scope(this.db.getGrant(x.strategy).g)
   const recovery=this.broker.recover(x.strategy).then(()=>{},()=>{
    if(!this.shutdown.signal.aborted)this.failed.add(scope)
   })
   this.recovering.add(recovery)
   void recovery.then(()=>this.recovering.delete(recovery))
  }
  this.lastFull.delete(x.strategy);this.next=0
  return result
 }
 // A private UI estimate. Never use it as an available balance or for authorization.
 demoBudget(additional='0',environment:Environment='demo'){
  if(this.unavailable.size)return null
  try{
   const byVenue:Partial<Record<Platform,string>>={}
   let used=new D(0)
   for(const g of this.db.active()){
    if(g.environment!==environment||group(g)!=='crypto')continue
    const pos=this.broker.position(g)
    const amount=pos.cost.add(pos.reserved).div(g.leverage)
    byVenue[g.platform]=amount.add(byVenue[g.platform]??0).toFixed()
    used=used.add(amount)
   }
   const loss=this.db.db.prepare('SELECT loss FROM daily WHERE day=? AND bucket=?').get(day(Date.now(),'crypto'),'crypto/'+environment)
   let lifetime=new D(0)
   const history=this.db.db.prepare('SELECT day,loss FROM daily WHERE bucket=? ORDER BY day').all('crypto/'+environment)
   const curveDays=history.slice(-30).map(row=>String(row.day))
   const curve=history.map(row=>{
    lifetime=lifetime.sub(String(row.loss))
    return lifetime.toFixed()
   }).slice(-30)
   const limit=this.db.get<number[]>('limits/crypto')?.[1]
   return {used:used.toFixed(),byVenue,curve,curveDays,total:lifetime.toFixed(),limit,pnl:new D(String(loss?.loss??0)).negated().toFixed(),
    remaining:limit===undefined?null:new D(limit).sub(used).sub(additional).toFixed()}
  }catch{return null}
 }
 alertTrial(c:Identity){this.notify('trial','紧急：'+c.platform+' '+c.environment+' ETH 试单买入后收尾未确认，请再次处理或到平台核对')}
 preflight(g:Grant,volume?:string){
  if(group(g)!=='crypto')return
  const caps=this.db.get<number[]>('limits/crypto')
  if(!caps){ensure(g.environment==='demo','请先保存实盘限额');return}
  const budget=this.demoBudget('0',g.environment)
  if(!budget){ensure(g.environment==='demo','未核实账户占用');return}
  const checks:[string,D,number][]=[
   ['总投入',new D(budget.used).plus(g.capital),caps[1]],['单笔',new D(g.single),caps[0]],['杠杆',new D(g.leverage),caps[3]],
   ['策略数',new D(this.db.active().filter(h=>h.environment===g.environment&&group(h)==='crypto').length+1),caps[4]]]
  if(caps[2]>0&&new D(budget.pnl).negated().gte(caps[2]))checks.unshift(['当日亏损',new D(budget.pnl).negated(),caps[2]])
  const bad=checks.find(([name,used,limit])=>name==='当日亏损'||used.gt(limit))
  if(bad){
   if(g.environment==='live')throw Error(bad[0]+' '+bad[1].toFixed()+'，上限 '+bad[2]+'，请去修改限额')
   this.notify(g.strategy,'模拟提醒：'+bad[0]+'超过实盘限额')
  }
  if(g.environment==='live')ensure(volume&&new D(volume).gte(10000000),'未取得成交额或成交额不足')
 }
 summary(){
  return venues.map(platform=>{
   const supported=this.demo&&['binance','okx','hyperliquid'].includes(platform)
   const phase=this.db.get<{phase:string}>('connection/'+platform+'/demo')?.phase
   // This projection is a contract with the crypto credential helper. OpenD and
   // fund connections have separate state methods and do not use that helper.
   const bound=[...this.channels.values()].filter(c=>c.platform!=='futu'&&c.platform===platform&&!this.db.get('stop/'+binding(c)))
   const livePhase=this.live&&supported?this.db.get<{phase:string}>('connection/'+platform+'/live')?.phase:undefined
   return {platform,...(livePhase&&['verified','deleting'].includes(livePhase)?{livePhase}:{}),...(supported&&['verified','deleting'].includes(phase??'')?{phase}:{}),
    ready:(supported?(['demo',...(this.live?['live']:[])] as Environment[]).filter(e=>!bound.some(c=>c.environment===e)):[]),environments:bound.map(c=>c.environment)}
  })
 }
 valid(platform:Platform='binance'){return this.licence.state()==='ACTIVE'&&(platform!=='binance'||this.licence.module('binance'))}
 restore(channel:Channel){
  const k=binding(channel)
  ensure((channel.environment==='demo'||channel.environment==='live'&&this.live)&&this.db.get<{phase:string}>('trial/'+k)?.phase==='done'&&!this.db.get('stop/'+k),'本机开通记录不一致')
  this.channels.set(k,channel);this.stale=true
  void channel.refreshExpiry?.().catch(()=>this.notify("license","无法核对平台授权到期时间，请检查连接"))
 }
 cancelTrial(channel:Channel){this.trials.delete(binding(channel));channel.destroy()}
 orders(id:string){
  return this.db.rows(id).map(({id,intent,response,stamp})=>({id,purpose:intent.purpose,symbol:intent.symbol,side:intent.side,price:intent.price,qty:intent.qty,at:stamp,state:response.state,filled:response.filled,average:response.avg,fee:response.fee,baseFee:response.baseFee,external:response.external,child:response.childId}))
 }
 owned(g:Grant){return this.broker.position(g)}
 register(g:Grant){
  ensure(draftDigest(g)===g.hash,'草稿已变化')
  this.broker.confirm(g)
 }
 async control(x:{op:string;value:unknown}){
  shape(x,'op value')
  switch(x.op){
   case 'ticket':{
    const was=this.reducing()
    this.licence.update(x.value as Ticket)
    if(!was&&this.reducing()){this.next=0;this.notify('license','紧急：授权失效，已停止开仓，正在核对撤单')}
    return true
   }
   case 'status':return this.summary()
   case 'orders':ensure(typeof x.value==='string','策略编号无效');return this.orders(x.value).slice(-20)
   case 'programNext':{
    if(!this.demo||this.polling)return null
    const visited=(x.value as {visited?:string[]}|null)?.visited??[]
    ensure(Array.isArray(visited),'推进参数不合法')
    const deferred=this.db.active().filter(g=>this.channels.get(binding(g))?.canSchedule?.()===false).map(g=>g.strategy)
    return this.scheduler.next([...visited,...deferred])
   }
   case 'programSend':{
    const v=x.value as any
    if(typeof v?.error==='string'){
     shape(v,'ref error')
     return this.scheduler.failed(v.ref,v.error)
    }
    shape(v,'ref move')
    return this.scheduler.send(v.ref,v.move)
   }
   case 'manage':{
    const m=x.value as any
    if(this.reducing())ensure(['pause','stop','close','reduce','changeStop','cancel','adopt'].includes(m.op),'授权失效，只能减仓')
    if(m.op==='pause'||m.op==='continue'){
     shape(m,'op strategy')
     return this.scheduler.manage(m.strategy,m.op)
    }
    const p=x.value as {op:'stop'|'reduce'|'close'|'cancel'|'changeStop'|'adopt'|'retry';strategy:string;value?:string}
    shape(p,'op strategy value')
    return this.broker.manage(p.strategy,p.op,p.value)
   }
   case 'halt':return this.broker.halt()
   case 'resume':ensure(this.licence.state()==='ACTIVE'&&await this.poll(true),'请先核对');this.db.set('halt',false);return true
   case 'history':return {clockWarning:this.db.get('clockWarning'),age:[...this.channels.values()].flatMap(c=>{
    const days=c.credentialDays?.()
    return days===undefined?[]:[{platform:c.platform,environment:c.environment,days}]
   }),budget:this.demoBudget(),...(this.live?{liveBudget:this.demoBudget('0','live')}:{}),unverified:this.unavailable.size>0,halt:this.db.get('halt')===true,strategies:this.db.grants().reverse().map(g=>({
    ...this.funding.view(g),id:g.strategy,version:g.version,platform:g.platform,kind:g.kind,side:g.upperGuard&&this.owned(g).signed.lt(0)?'sell':g.side,leverage:g.leverage,market:g.market,local:!!this.db.get('local/'+g.strategy),remainder:this.db.get('dust/'+g.strategy),environment:g.environment,symbol:g.symbol,stop:g.stop,takeProfit:g.takeProfit,
    planMargin:this.owned(g).cost.div(g.leverage).toFixed(8),quantity:this.owned(g).qty.toFixed(),mark:this.db.get('mark/'+g.strategy),floating:this.db.get('floating/'+g.strategy),
    protections:this.db.rows(g.strategy).filter(r=>r.intent.purpose==='protect'&&['pending','partial'].includes(r.response.state)).length,
    mismatch:this.db.get('mismatch/'+g.strategy),exit:this.db.get('exit/'+g.strategy),blocked:!!this.db.get('blocked/'+g.strategy),
    guard:this.scheduler.guard(g.strategy)?.op,signals:this.db.get("signals/"+g.strategy),program:this.scheduler.read(g.strategy)?.note,steps:this.scheduler.read(g.strategy)?.c.index,
    state:this.db.ended(g.strategy)?'已结束':this.db.getGrant(g.strategy).stopped?'已停止':this.db.get('paused/'+g.strategy)?'已暂停':this.scheduler.read(g.strategy)?.c.finished?'守护持仓':'运行中',orders:this.orders(g.strategy)
   }))}
   case 'wake':this.stale=true;return this.poll(true)
   case 'limits':{
    const p=x.value as {group:Group;limits:number[]}
    shape(p,'group limits');this.db.limits(p.group,p.limits);return true
   }
   case 'confirm':{
    const g=x.value as Grant
    this.register(g);return true
   }
   case 'disable':{
    const id=x.value as Identity
    const c=this.channels.get(binding(id));ensure(c,'尚未开通')
    const remaining=await this.broker.disable(c)
    this.channels.delete(binding(id));c.destroy()
    return remaining
   }
   default:throw Error('拒绝未授权操作')
  }
 }
 async drain(){
  this.shutdown.abort()
  await Promise.allSettled(this.recovering)
 }
 close(){this.shutdown.abort();for(const t of this.trials.values())t.channel.destroy();this.trials.clear();for(const c of this.channels.values())c.destroy();this.channels.clear();this.db.close()}
}
