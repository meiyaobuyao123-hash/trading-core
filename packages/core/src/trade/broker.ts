import D from 'decimal.js'
import {ensure} from '../market/metrics.js'
import {type Grant,type Intent,type Venue,type Rules,type Receipt,type Order,day,number,initial,closed,identifiers,checkIntent,group,shape} from './types.js'
import {Ledger} from './ledger.js'

export interface Host {
 time():number
 active():boolean
 enabled(g:Grant):boolean
 venue(g:Grant):Venue
 wait(ms:number):Promise<void>
 notify(id:string,message:string):void
}
const uncertain=(r:Order)=>['recorded','sent','unknown'].includes(r.response.state)
const binding=(g:Pick<Grant,'platform'|'environment'|'account'>)=>[g.platform,g.environment,g.account].join('/')
const exposure=(g:Grant)=>binding(g)+'/'+g.market+'/'+g.symbol
const safe=(s:unknown)=>s instanceof Error&&/^[\u4e00-\u9fff，。；、：0-9 ]+$/.test(s.message)?s.message:'交易服务异常'
export class TradeBroker{
 private readonly firstBreach=new Map<string,{at:number;wall:number}>()
 private chain:Promise<unknown>=Promise.resolve()
 constructor(readonly db:Ledger,private readonly host:Host,private readonly live=false){}
 private serial<T>(fn:()=>Promise<T>){
  const result=this.chain.then(fn,fn);this.chain=result.catch(()=>{});return result
 }
 // Never exposed to the strategy pipe. Confirmations enter via the native host only.
 confirm(g:Grant){
  ensure(this.host.active()&&this.host.enabled(g)&&(g.environment==='demo'||this.live),'未开通交易')
  ensure(!this.db.get('halt')&&!this.db.get('stop/'+binding(g)),'已停用')
  if(g.environment==='live')ensure(this.db.get('limits/'+group(g)),'未保存限额')
  ensure(!this.db.grants().some(other=>exposure(other)===exposure(g)&&(!this.db.getGrant(other.strategy).stopped||this.position(other).qty.gt(0)||this.db.rows(other.strategy).some(r=>!closed(r.response.state)))),'已有策略占用该标的')
  this.db.grant(g,this.host.time())
 }
 private position(g:Grant){
  let qty=new D(0),cost=new D(0),reserved=new D(0),reducing=new D(0)
  for(const row of this.db.rows(g.strategy)){
   const r=row.response,i=row.intent
   if(i.purpose==='cancel')continue
   const size=number(r.filled,true)
   if(i.purpose==='open'){
    qty=qty.plus(size);cost=cost.add(size.mul(r.avg))
    if(!closed(r.state))reserved=reserved.add(new D(i.qty).sub(size).mul(i.price))
   }else{
    if(size.gt(0)){
     ensure(qty.gte(size),'减仓数量待核对')
     cost=cost.mul(qty.sub(size)).div(qty);qty=qty.sub(size)
    }
    if(i.purpose==='reduce'&&!closed(r.state))reducing=reducing.add(new D(i.qty).sub(size))
   }
  }
  return {qty,cost,reserved,reducing}
 }
 private risk(g:Grant,i:Intent,s:Rules,now:number){
  ensure(this.host.active()&&this.host.enabled(g)&&!this.db.get('halt')&&!this.db.get('stop/'+binding(g)),'已停用或授权到期')
  ensure(!this.db.get('review/'+exposure(g)),'持仓不一致，请核对')
  ensure(now<g.expires,'授权已过期')
  ensure(s.authorized&&s.tradable,'交易权限或标的异常')
  if(s.expires!=null){
   ensure(s.expires-now>86400000,'授权不足一天')
   if(s.expires-now<=7*86400000&&!this.db.get(day(now)+binding(g))){this.db.set(day(now)+binding(g),true);this.host.notify(g.strategy,'交易授权将在七天内到期')}
  }
  ensure(Number.isSafeInteger(s.at)&&now>=s.at&&now-s.at<=10000&&Number.isSafeInteger(s.rulesAt)&&s.rulesAt<=now&&now-s.rulesAt<3600000,'行情或规则过期')
  ensure(Number.isSafeInteger(s.serverTime)&&Math.abs(now-s.serverTime)<=10000,'时钟偏差超过十秒')
  if(Math.abs(now-s.serverTime)>2000)this.host.notify(g.strategy,'时钟偏差超过两秒')
  const px=number(i.price),qty=number(i.qty),notional=qty.mul(px)
  ensure(px.div(number(s.price)).sub(1).abs().lte(g.deviation),'价格偏离过大')
  if(g.stop)ensure(g.side==='buy'?number(g.stop).lt(px):number(g.stop).gt(px),'止损价已穿过')
  ensure(!s.reserved&&number(s.available,true).gte(notional.div(g.leverage)),'余额不足或标的已占用')
  if(s.volume!==undefined)ensure(number(s.volume,true).gte(1e7),'成交额不足')
  const own=this.position(g),bucket=group(g)
  ensure(own.cost.add(own.reserved).add(notional).lte(number(g.capital).mul(g.leverage))&&notional.lte(g.single),'超出启动授权')
  const grants=this.db.grants().filter(h=>h.environment===g.environment)
  for(const h of grants.filter(h=>exposure(h)===exposure(g))){
   ensure(!this.db.rows(h.strategy).some(uncertain),'存在结果不明的订单')
  }
  const prefs=this.db.get<number[]>('limits/'+bucket)
  if(!prefs){ensure(g.environment==='demo','未保存限额');return}
  const [single,total,loss,leverage,max]=prefs
  let gross=new D(0),count=0
  for(const h of grants){
   const pos=this.position(h),used=pos.cost.add(pos.reserved)
   const running=used.gt(0)||h.strategy===g.strategy||(!this.db.getGrant(h.strategy).stopped&&h.expires>now)
   if(group(h)===bucket)gross=gross.add(used.div(h.leverage))
   if(running&&(group(h)===bucket||(['HK','US'].includes(group(h))&&['HK','US'].includes(bucket))))count++
  }
  const daily=this.db.db.prepare('SELECT loss FROM daily WHERE day=? AND bucket=?').get(day(now),bucket+'/'+g.environment)
  const paused=this.db.get('loss/'+day(now)+'/'+bucket)
  if(paused||notional.gt(single)||gross.add(notional.div(g.leverage)).gt(total)||g.leverage>leverage||
   (max&&count>max)||(loss&&new D(String(daily?.loss??0)).gte(loss))){
   if(g.environment==='demo')this.host.notify(g.strategy,'按你的实盘限额会被拒绝')
   else throw Error('超过单笔、总投入、杠杆、策略数或当日亏损上限')
  }
 }
 private receive(g:Grant,row:Order,next:Receipt){
  shape(next,'state filled avg fee external reason')
  ensure(['pending','partial','filled','rejected','cancelled','expired','unknown'].includes(next.state),'回执异常')
  ensure(next.external===undefined||/^[a-zA-Z0-9_-]{1,80}$/.test(next.external),'回执编号无效')
  ensure(next.reason===undefined||['auth','funds','rate','rule'].includes(next.reason),'未知原因')
  const prev=row.response,f=number(next.filled,true),delta=f.sub(prev.filled),fee=number(next.fee,true).sub(prev.fee),avg=number(next.avg,true)
  ensure(f.lte(row.intent.qty)&&(!f.gt(0)||avg.gt(0)),'成交数据异常')
  if(closed(prev.state)||delta.lt(0)||fee.lt(0)||(prev.state==='partial'&&next.state==='pending'))return prev
  if(next.state==='filled')ensure(f.eq(row.intent.qty),'成交数量不明')
  if(next.state==='partial')ensure(f.gt(0)&&f.lt(row.intent.qty),'部分成交数量异常')
  if(next.state==='rejected')ensure(f.isZero(),'成交状态冲突')
  if(!delta.gt(0)&&(!avg.eq(prev.avg)||fee.gt(0)))throw Error('成交记录需要核实')
  if(prev.external&&!next.external)next={...next,external:prev.external}
  if(prev.external&&next.external)ensure(prev.external===next.external,'订单号不匹配')
  const now=this.host.time()
  this.db.transaction(()=>{
   if(delta.gt(0)){
    const cost=f.mul(avg).minus(new D(prev.filled).mul(prev.avg))
    ensure(cost.gt(0),'成交额错误')
    this.db.db.prepare('INSERT INTO fills VALUES(?,?,?,?,?,?)').run(row.id,f.toString(),delta.toString(),cost.toString(),fee.toString(),now)
    let loss=fee
    if(row.intent.purpose!=='open'){
     const p=this.position(g);ensure(p.qty.gte(delta),'平仓超出持仓')
     loss=loss.add(p.cost.div(p.qty).mul(delta).sub(cost).mul(g.side==='buy'?1:-1))
    }
    const args=[day(now),group(g)+'/'+g.environment]
    const last=this.db.db.prepare('SELECT loss FROM daily WHERE day=? AND bucket=?').get(...args)
    const sum=new D(String(last?.loss??0)).add(loss)
    this.db.db.prepare('INSERT OR REPLACE INTO daily VALUES(?,?,?)').run(...args,sum.toString())
    const limit=this.db.get<number[]>('limits/'+group(g))?.[2]
    if(g.environment==='live'&&limit&&sum.gte(limit))this.db.set('loss/'+day(now)+'/'+group(g),true)
   }
   this.db.write({...row,response:next});this.db.event(now,row.id,next.state)
  })
  row.response=next
  if(delta.gt(0)||next.state==='rejected')this.host.notify(g.strategy,[g.platform,g.symbol,next.state==='rejected'?'被拒绝':'成交',next.filled,next.avg].join(' '))
  return next
 }
 private async send(i:Intent,protect=true,deadline=Infinity):Promise<Receipt>{
  const {g,stopped}=this.db.getGrant(i.strategy)
  checkIntent(g,i)
  const ids=identifiers(g,i), prior=this.db.find(ids.id)
  if(prior){
   ensure(Object.entries(prior.intent).every(([k,v])=>i[k as keyof Intent]===v)&&Object.keys(prior.intent).length===Object.keys(i).length,'重复编号内容不符')
   return prior.response
  }
  ensure(g.environment==='demo'||this.live,'版本不支持实盘')
  const api=this.host.venue(g),s=await api.snapshot(g),now=this.host.time()
  ensure(now<deadline,'已超时')
  ensure(s.platform===g.platform&&s.environment===g.environment&&s.account===g.account&&s.symbol===g.symbol&&s.market===g.market,'行情与平台不符')
  const qty=number(i.qty),price=number(i.price)
  if(i.purpose!=='cancel'){
   ensure(qty.mod(number(s.step)).isZero()&&price.mod(number(s.tick)).isZero(),'价格或数量精度错误')
   if(i.purpose==='open')ensure(price.mul(qty).gte(number(s.minimum,true)),'金额太小')
  }
  const all=this.db.rows(g.strategy)
  if(g.platform==='futu'){
   const count=this.db.grants().filter(h=>binding(h)===binding(g)).flatMap(h=>this.db.rows(h.strategy)).filter(r=>r.stamp>now-30000).length
   ensure(count<(i.purpose==='open'?10:15),'账户写入限速')
  }
  if(i.purpose==='open'){
   ensure(!this.db.get('local/'+g.strategy)||g.platform==='hyperliquid'||g.environment==='demo','请处理本地保护')
   ensure(!stopped,'策略已停止')
   ensure(all.filter(r=>r.stamp>now-60000).length<30,'每分钟最多三十单')
   if(g.market==='fund')ensure(all.length===0,'每笔基金委托都要确认')
   if(i.attempt>0){
    const p=this.db.find(identifiers(g,{...i,attempt:i.attempt-1}).id)
    ensure(p&&p.response.state==='expired'&&p.response.filled==='0'&&this.db.get('absent/'+p.id),'尚未确认上一单不存在')
   }
   this.risk(g,i,s,now)
  }else if(i.purpose==='cancel'){
   const target=this.db.find(i.target!)
   ensure(target?.intent.strategy===g.strategy&&!closed(target.response.state)&&target.intent.purpose!=='cancel','不能撤销这张单')
   ensure(target.intent.purpose!=='protect'||this.position(g).qty.eq(0)||all.some(r=>r.id!==target.id&&r.intent.purpose==='protect'&&r.response.state==='pending'&&number(r.intent.qty).eq(this.position(g).qty)),'仍需止损保护')
  }else{
   const p=this.position(g)
   ensure(qty.lte(p.qty.sub(i.purpose==='reduce'?p.reducing:0)),'只能减少本策略仓位')
   ensure(qty.lte(number(await api.position(g),true)),'平台仓位不足')
  }
  const nonceKey='nonce/'+binding(g)
  const row:Order={...ids,intent:i,stamp:now,nonce:Math.max(now,(this.db.get<number>(nonceKey)??0)+1),response:initial('recorded')}
  this.db.transaction(()=>{this.db.set(nonceKey,row.nonce);this.db.write(row);this.db.event(now,row.id,'recorded')})
  row.response=initial('sent');this.db.write(row)
  const ms=Math.min(10000,deadline-this.host.time())
  let timeout:ReturnType<typeof setTimeout>|undefined
  try{
   ensure(ms>0,'已超时')
   const result=await Promise.race([api.place(g,row,AbortSignal.timeout(ms)),new Promise<never>((_,reject)=>{timeout=setTimeout(()=>reject(Error()),ms)})])
   this.receive(g,row,result)
  }catch{
   row.response=initial('unknown');this.db.write(row);this.db.event(now,row.id,'unknown')
  }finally{clearTimeout(timeout)}
  if(i.purpose==='cancel'&&row.response.state==='cancelled'){
   const target=this.db.find(i.target!)!, latest=await api.lookup(g,target)
   if(latest){this.receive(g,target,latest);if(protect)await this.protect(g)}
  }
  if(protect&&number(row.response.filled,true).gt(0))await this.protect(g)
  return row.response
 }
 private async protect(g:Grant){
  if(g.market==='fund'||!g.stop)return
  const rows=this.db.rows(g.strategy)
  const open=rows.filter(r=>r.intent.purpose==='protect'&&r.response.state==='pending')
  const qty=this.position(g).qty
  if(rows.some(r=>r.intent.purpose!=='open'&&uncertain(r)))return
  const n=rows.length,deadline=this.host.time()+5000
  const make=(purpose:Intent['purpose'],level:number):Intent=>({strategy:g.strategy,symbol:g.symbol,version:g.version,purpose,level,round:n,attempt:0,side:purpose==='cancel'?g.side:g.side==='buy'?'sell':'buy',qty:qty.toFixed(),price:g.stop!})
  if(qty.eq(0)&&this.db.get('local/'+g.strategy))this.db.set('local/'+g.strategy,false)
  if(qty.gt(0)&&!open.some(r=>qty.eq(r.intent.qty))){
   if(g.platform==='hyperliquid'&&g.market==='spot'||g.platform==='futu'&&g.environment==='demo'){
    this.db.set('local/'+g.strategy,true);return
   }
   let ok=false
   for(let k=0;k<3&&this.host.time()<deadline;k++){
    try{
     const r=await this.send(make('protect',k),false,Math.min(deadline,this.host.time()+1500))
     if(r.state==='pending'||r.state==='filled'){ok=true;break}
     if(r.state==='unknown')break
    }catch{break}
   }
   if(!ok){
    this.db.stop(g.strategy);this.host.notify(g.strategy,'紧急：止损未确认，请立即核对')
    if(g.platform==='futu'){this.db.set('local/'+g.strategy,true);return}
    const remaining=D.max(0,qty.sub(open.reduce((a,x)=>a.add(x.intent.qty),new D(0))))
    if(remaining.gt(0))await this.send({...make('reduce',0),qty:remaining.toFixed(),price:(await this.host.venue(g).snapshot(g)).price},false)
    return
   }
  }
  for(const [k,r] of open.entries())if(!qty.eq(r.intent.qty))await this.send({...make('cancel',k),target:r.id,qty:r.intent.qty},false)
 }
 private async cancelOpening(g:Grant){
  for(const row of this.db.rows(g.strategy)){
   if(row.intent.purpose!=='open'||closed(row.response.state)||uncertain(row))continue
   await this.send({...row.intent,purpose:'cancel',level:0,round:this.db.rows(g.strategy).length,attempt:0,target:row.id})
  }
 }
 private async checkLoss(g:Grant){
  if(g.environment==='live'&&this.db.get('loss/'+day(this.host.time())+'/'+group(g))){
   for(const h of this.db.grants().filter(h=>group(h)===group(g)&&h.environment==='live'))await this.cancelOpening(h)
  }
 }
 disable(g:Pick<Grant,'platform'|'environment'|'account'>){
  const key='stop/'+binding(g)
  this.db.set(key,true)
  return this.serial(async()=>{
   const remaining=[]
   for(const h of this.db.grants().filter(h=>binding(h)===binding(g))){
    this.db.stop(h.strategy)
    await this.cancelOpening(h)
    const orders=this.db.rows(h.strategy).filter(r=>!closed(r.response.state))
    ensure(!orders.some(r=>r.intent.purpose==='open'),'仍有开仓订单，请到平台核实')
    remaining.push({symbol:h.symbol,qty:await this.host.venue(h).position(h),orders:orders.map(r=>({id:r.id,purpose:r.intent.purpose}))})
   }
   return remaining
  })
 }
 async recover(strategy:string){
  const {g}=this.db.getGrant(strategy)
  const pauses=['futu','fund'].includes(g.platform)?[30000]:[1000,2000,4000,8000,5000,10000]
  for(const ms of pauses){
   await this.host.wait(ms)
   if(await this.reconcile(strategy))return true
  }
  return false
 }
 submit(intent:Intent){
  const i=structuredClone(intent)
  return this.serial(async()=>{
   try{
    const r=await this.send(i)
    await this.checkLoss(this.db.getGrant(i.strategy).g)
    return r
   }
   catch(err){this.db.event(this.host.time(),'intent','denied');throw Error(safe(err))}
  })
 }
 reconcile(id:string){
  return this.serial(async()=>{
   const {g}=this.db.getGrant(id),api=this.host.venue(g)
   const key='review/'+exposure(g)
   this.db.set(key,true)
   if(api.inventory&&api.cancelOrphan){
    for(const id of await api.inventory(g)){
     if(/^ma[0-9a-f]{28}$/.test(id)&&!this.db.find(id)){
      await api.cancelOrphan(g,id)
      this.db.event(this.host.time(),id,'orphan')
     }
    }
   }
   let manual=false
   for(const r of this.db.rows(id).filter(r=>!closed(r.response.state))){
    const reply=await api.lookup(g,r)
    if(reply){
     this.receive(g,r,reply)
     if(r.intent.purpose==='open'&&reply.state==='cancelled'&&!this.db.rows(id).some(x=>x.intent.target===r.id)){
      this.db.stop(id);manual=true;this.host.notify(id,'订单已在平台撤销，请核对')
     }
    }
    else if(uncertain(r)&&r.intent.purpose==='open'&&['hyperliquid','binance','okx'].includes(g.platform)&&this.host.time()-r.stamp>=(g.platform==='binance'?30000:20000)){
     this.receive(g,r,initial('expired'));this.db.set('absent/'+r.id,true)
    }else if(!reply){this.host.notify(id,'结果不明，请到平台核对');return false}
   }
   if(!this.position(g).qty.eq(await api.position(g))){this.host.notify(id,'持仓不一致，请核对');return false}
   if(!this.db.get('local/'+id))await this.protect(g)
   if(this.db.get('local/'+id)&&g.stop){
    const s=await api.snapshot(g)
    ensure(s.platform===g.platform&&s.symbol===g.symbol&&s.environment===g.environment&&s.market===g.market&&s.account===g.account,'本地保护行情不匹配')
    const q=this.position(g),qty=q.qty.minus(q.reducing)
    const age=this.host.time()-s.at
    ensure(age>=0&&age<=10000,'保护行情过期')
    const breached=qty.gt(0)&&s.tradable&&number(s.price).lte(g.stop)
    let confirmed=breached
    if(g.platform==='futu'){
     const first=this.firstBreach.get(id),now=this.host.time()
     if(!breached)this.firstBreach.delete(id)
     else if(!first||now-first.wall>5000||now<first.wall||s.at<first.at){
      this.firstBreach.set(id,{at:s.at,wall:now})
      confirmed=false
     }else{
      confirmed=s.at>first.at&&now-first.wall>=2000
      if(confirmed)this.firstBreach.delete(id)
     }
    }
    if(confirmed){
     this.db.stop(id)
     await this.cancelOpening(g)
     const r=await this.send({strategy:g.strategy,version:g.version,symbol:g.symbol,side:'sell',purpose:'reduce',qty:qty.toFixed(),
      level:0,round:this.db.rows(id).length,attempt:0,price:s.price},false)
     this.host.notify(id,r.state==='filled'?'本机止损成交':'本机止损待核对')
     if(r.state!=='filled')return false
     this.db.set('local/'+id,false)
    }
   }
   await this.checkLoss(g)
   if(manual||this.db.rows(id).some(uncertain))return false
   this.db.set(key,false);return true
  })
 }
}
