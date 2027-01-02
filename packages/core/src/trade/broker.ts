import {ReversedPosition} from './adapters/exit.js'
import {FillReversed} from './adapters/futu.js'
import D from 'decimal.js'
import {ensure} from '../market/metrics.js'
import {type Grant,type Intent,type Venue,type Rules,type Receipt,type Order,day,number,initial,closed,resting,identifiers,checkIntent,group,shape} from './types.js'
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
const lockedStops=(g:Grant)=>g.market==='spot'||g.platform==='futu'
const floor=(n:D,tick:string)=>n.div(number(tick)).floor().mul(tick)
class Lane {
 private busy=false
 private pending:{priority:number;run:()=>Promise<void>}[]=[]
 push<T>(priority:number,f:()=>Promise<T>){
  return new Promise<T>((resolve,reject)=>{
   this.pending.push({priority,run:async()=>{try{resolve(await f())}catch(e){reject(e)}}})
   if(!this.busy)void this.drain()
  })
 }
 private async drain(){
  this.busy=true
  try{
   while(this.pending.length){
    this.pending.sort((a,b)=>a.priority-b.priority)
    await this.pending.shift()!.run()
   }
  }finally{this.busy=false}
 }
}
export class TradeBroker{
 private readonly firstBreach=new Map<string,{at:number;wall:number}>()
 private lanes=new Map<string,Lane>()
 permits(g:Grant){return g.environment==='demo'||this.live&&g.environment==='live'}
 constructor(readonly db:Ledger,private readonly host:Host,private readonly live=false){}
 private serial<T>(key:string,priority:number,fn:()=>Promise<T>){
  let lane=this.lanes.get(key)
  if(!lane){lane=new Lane();this.lanes.set(key,lane)}
  return lane.push(priority,fn)
 }
 private nonce(g:Grant){
  const key='nonce/'+binding(g)
  const nonce=Math.max(this.host.time(),(this.db.get<number>(key)??0)+1)
  this.db.set(key,nonce);return nonce
 }
 private async margin(g:Grant,api:Venue){
  if(g.market!=='perp'||this.db.get('isolated/'+g.strategy))return
  if(api.isolate)await api.isolate(g)
  else if(api.leverage)await api.leverage(g,this.nonce(g))
  else throw Error('无法确认逐仓和杠杆')
  this.db.set('isolated/'+g.strategy,true)
 }
 // Never exposed to the strategy pipe. Confirmations enter via the native host only.
 confirm(g:Grant){
  ensure(this.host.active()&&this.host.enabled(g)&&(g.environment==='demo'||this.live),'未开通交易')
  ensure(!this.db.get('halt')&&!this.db.get('stop/'+binding(g)),'已停用')
  if(g.environment==='live')ensure(this.db.get('limits/'+group(g)),'未保存限额')
  ensure(!this.db.active().some(other=>exposure(other)===exposure(g)&&(!this.db.getGrant(other.strategy).stopped||this.position(other).qty.gt(0)||this.db.rows(other.strategy).some(r=>!closed(r.response.state)))),'已有策略占用该标的')
  this.db.grant(g,this.host.time())
 }
 position(g:Grant){
  let qty=new D(0),cost=new D(0),reserved=new D(0),reducing=new D(0)
  const base=this.db.get<{count:number;qty:string;cost:string;filled:Record<string,string>}>('adjust/'+g.strategy)
  if(g.wholeStop&&!base){
   // Work in the order fills were booked. A stop placed before an add can
   // close all later fills. A neutral grid may cross zero in either direction.
   const rows=this.db.rows(g.strategy)
   const orders=new Map(rows.map(r=>[r.id,r]))
   let signed=new D(0)
   for(const f of this.db.db.prepare('SELECT f.* FROM fills f JOIN orders o ON o.id=f.id WHERE o.strategy=? ORDER BY f.rowid').all(g.strategy)){
    const r=orders.get(String(f.id))!
    if(new D(String(f.cumulative)).gt(r.response.filled))continue
    const amount=new D(String(f.qty)),value=new D(String(f.cost)),step=r.intent.side==='buy'?amount:amount.neg()
    if(!signed.isZero()&&step.isPositive()!==signed.isPositive()){
     ensure(amount.lte(signed.abs())||g.upperGuard&&r.intent.purpose==='open','减仓数量待核对')
     cost=amount.gt(signed.abs())?value.mul(amount.sub(signed.abs())).div(amount):cost.mul(signed.abs().sub(amount)).div(signed.abs())
    }else{
     ensure(r.intent.purpose==='open','保护方向异常')
     cost=cost.add(value)
    }
    signed=signed.add(step)
   }
   for(const {intent:i,response:r} of rows)if(!closed(r.state)){
    const left=new D(i.qty).sub(r.filled)
    if(i.purpose==='open')reserved=reserved.add(left.mul(i.price))
    if(i.purpose==='reduce')reducing=reducing.add(left)
   }
   return {qty:signed.abs(),cost,reserved,reducing,signed}
  }
  let cursor=0
  if(base){qty=new D(base.qty);cost=new D(base.cost)}
  for(const row of this.db.rows(g.strategy)){
   const carry=!!base&&cursor++<base.count
   const r=row.response,i=row.intent
   if(i.purpose==='cancel')continue
   const size=number(r.filled,true).sub(carry?base!.filled[row.id]??0:0)
   if(i.purpose==='open'){
    const net=size.sub(carry?'0':r.baseFee??'0')
    ensure(net.gte(0),'手续费超过成交量')
    qty=qty.plus(net);cost=cost.add(net.mul(r.avg))
    if(!closed(r.state))reserved=reserved.add(new D(i.qty).sub(size).mul(i.price))
   }else{
    if(size.gt(0)){
     ensure(qty.gte(size),'减仓数量待核对')
     cost=cost.mul(qty.sub(size)).div(qty);qty=qty.sub(size)
    }
    if(i.purpose==='reduce'&&!closed(r.state))reducing=reducing.add(new D(i.qty).sub(size))
   }
  }
  return {qty,cost,reserved,reducing,signed:g.side==='buy'?qty:qty.neg()}
 }
 private risk(g:Grant,i:Intent,s:Rules,now:number){
  ensure(this.host.active()&&this.host.enabled(g)&&!this.db.get('halt')&&!this.db.get('stop/'+binding(g)),'已停用或授权到期')
  ensure(!this.db.get('review/'+exposure(g)),'持仓不一致，请核对')
  ensure(now<g.expires,'授权已过期')
  ensure(s.authorized&&s.tradable,'交易权限或标的异常')
  if(s.expires!=null){
   ensure(s.expires-now>86400000,'授权不足一天')
   if(s.expires-now<=7*86400000&&!this.db.get(day(now,group(g))+binding(g))){this.db.set(day(now,group(g))+binding(g),true);this.host.notify(g.strategy,'交易授权将在七天内到期')}
  }
  ensure(Number.isSafeInteger(s.at)&&now>=s.at&&now-s.at<=10000&&Number.isSafeInteger(s.rulesAt)&&s.rulesAt<=now&&now-s.rulesAt<3600000,'行情或规则过期')
  ensure(Number.isSafeInteger(s.serverTime)&&Math.abs(now-s.serverTime)<=10000,'时钟偏差超过十秒')
  if(Math.abs(now-s.serverTime)>2000){
   const prior=this.db.get<number>('clockWarning')
   if(!prior||now-prior>86400000){this.db.set('clockWarning',now);this.host.notify(g.strategy,'时钟偏差超过两秒')}
  }
  const px=number(i.price),qty=number(i.qty),notional=qty.mul(px)
  // A passive, confirmed price away from market cannot cause an adverse fill beyond its limit.
  const grid=this.db.get<{p:{resting?:boolean;kind:string}}>('program/'+g.strategy)?.p
  const restingEntry=g.environment==='demo'&&grid?.resting&&grid.kind===g.kind&&['grid','dca'].includes(g.kind)&&i.orderType==='limit'&&i.tif==='GTC'
  const worse=px.div(number(s.price)).sub(1).mul(i.side==='buy'?1:-1)
  ensure((restingEntry?worse:worse.abs()).lte(g.deviation),'价格偏离过大')
  if(g.upperGuard)ensure(number(g.upperGuard).gt(px)&&number(s.price).lt(g.upperGuard)&&number(s.price).gt(g.stop!),'双向止损已触发')
  if(g.stop)ensure(g.side==='buy'?number(g.stop).lt(px):number(g.stop).gt(px),'止损价已穿过')
  if(g.stop)ensure(number(g.stop).mod(number(s.tick)).isZero(),'止损价精度错误')
  if(g.takeProfit)ensure(number(g.takeProfit).mod(number(s.tick)).isZero()&&(g.side==='buy'?new D(g.takeProfit).gt(px):new D(g.takeProfit).lt(px)),'止盈价精度或方向错误')
  ensure(!s.reserved&&number(s.available,true).gte(notional.div(g.leverage)),'余额不足或标的已占用')
  if(g.environment==='live'&&group(g)==='crypto')ensure(s.volume!==undefined&&number(s.volume,true).gte(1e7),'未取得成交额或成交额不足')
  const own=this.position(g),bucket=group(g)
  ensure(own.cost.add(own.reserved).add(notional).lte(number(g.capital).mul(g.leverage))&&notional.lte(g.single),'超出启动授权')
  const grants=this.db.active().filter(h=>h.environment===g.environment)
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
  const daily=this.db.db.prepare('SELECT loss FROM daily WHERE day=? AND bucket=?').get(day(now,group(g)),bucket+'/'+g.environment)
  const paused=this.db.get('loss/'+day(now,group(g))+'/'+bucket)
  if(paused||notional.gt(single)||gross.add(notional.div(g.leverage)).gt(total)||g.leverage>leverage||
   (max&&count>max)||(loss&&new D(String(daily?.loss??0)).gte(loss))){
   if(g.environment==='demo')this.host.notify(g.strategy,'按你的实盘限额会被拒绝')
   else throw Error('超过单笔、总投入、杠杆、策略数或当日亏损上限')
  }
 }
 private receive(g:Grant,row:Order,next:Receipt,commit?:()=>void){
  shape(next,'state filled avg fee external reason baseFee feeCurrency childId liquidated')
  ensure(['pending','partial','filled','rejected','cancelled','expired','unknown'].includes(next.state),'回执异常')
  ensure(next.external===undefined||/^[a-zA-Z0-9_-]{1,80}$/.test(next.external),'回执编号无效')
  ensure(next.reason===undefined||['auth','funds','rate','rule'].includes(next.reason),'未知原因')
  const prev=row.response,f=number(next.filled,true),delta=f.sub(prev.filled),avg=number(next.avg,true)
  if(next.childId!==undefined)ensure(/^[0-9]+$/.test(next.childId),'成交订单编号无效')
  if(next.feeCurrency!==undefined)ensure(/^[A-Z0-9._-]{1,24}$/.test(next.feeCurrency),'手续费币种无效')
  if(closed(prev.state)||delta.lt(0)||(prev.state==='partial'&&next.state==='pending'))return prev
  const baseFee=D.max(number(prev.baseFee??'0',true),number(next.baseFee??'0',true))
  if(baseFee.gt(0))ensure(g.market==='spot'&&row.intent.purpose==='open'&&baseFee.lt(f),'扣费数量无效')
  const fee=D.max('0',number(next.fee,true).sub(prev.fee))
  next={...next,fee:fee.add(prev.fee).toFixed(),...(baseFee.gt(0)?{baseFee:baseFee.toFixed()}:{}),
    ...(prev.feeCurrency&&!next.feeCurrency?{feeCurrency:prev.feeCurrency}:{})}
  // Quantity on a position stop is advisory. Match a full receipt against confirmed
  // net fills, including fills which occurred after this stop was acknowledged.
  const whole=g.wholeStop&&row.intent.purpose==='protect'
  const available=whole?this.position(g).qty.add(prev.filled):number(row.intent.qty)
  ensure(f.lte(available)&&(!f.gt(0)||avg.gt(0)),'成交数据异常')
  if(next.state==='filled')ensure(f.eq(available),'成交数量不明')
  if(next.state==='partial')ensure(f.gt(0)&&f.lt(available),'部分成交数量异常')
  if(next.state==='rejected')ensure(f.isZero(),'成交状态冲突')
  if(!delta.gt(0)&&!avg.eq(prev.avg))throw Error('成交记录需要核实')
  if(prev.external&&!next.external)next={...next,external:prev.external}
  if(prev.external&&next.external)ensure(prev.external===next.external,'订单号不匹配')
  const now=this.host.time()
  this.db.transaction(()=>{
   if(delta.gt(0)||fee.gt(0)){
    const cost=f.mul(avg).minus(new D(prev.filled).mul(prev.avg))
    if(delta.gt(0)){
     ensure(cost.gt(0),'成交额错误')
     this.db.db.prepare('INSERT INTO fills VALUES(?,?,?,?,?,?)').run(row.id,f.toString(),delta.toString(),cost.toString(),fee.toString(),now)
    }else{
     const old=this.db.db.prepare('SELECT fee FROM fills WHERE id=? AND cumulative=?').get(row.id,f.toString())
     ensure(old,'缺少手续费对应的成交')
     this.db.db.prepare('UPDATE fills SET fee=? WHERE id=? AND cumulative=?').run(new D(String(old.fee)).add(fee).toFixed(),row.id,f.toString())
    }
    let loss=fee
    if(delta.gt(0)&&g.upperGuard){
     const prior=this.position(g)
     if(prior.qty.gt(0)&&prior.signed.isPositive()!==(row.intent.side==='buy')){
      const closing=D.min(prior.qty,delta)
      loss=loss.add(prior.cost.div(prior.qty).sub(cost.div(delta)).mul(closing).mul(prior.signed.gt(0)?1:-1))
     }
    }else if(delta.gt(0)&&row.intent.purpose!=='open'){
     const p=this.position(g);ensure(p.qty.gte(delta),'平仓超出持仓')
     loss=loss.add(p.cost.div(p.qty).mul(delta).sub(cost).mul(g.side==='buy'?1:-1))
    }
    const args=[day(now,group(g)),group(g)+'/'+g.environment]
    const last=this.db.db.prepare('SELECT loss FROM daily WHERE day=? AND bucket=?').get(...args)
    const sum=new D(String(last?.loss??0)).add(loss)
    this.db.db.prepare('INSERT OR REPLACE INTO daily VALUES(?,?,?)').run(...args,sum.toString())
   }
   this.db.write({...row,response:next});this.db.event(now,row.id,next.state)
   commit?.()
   if(delta.gt(0)&&row.intent.purpose!=='open')this.markLoss(g,avg.toFixed())
   const bucket=group(g),today=day(now,bucket),limit=this.db.get<number[]>('limits/'+bucket)?.[2]
   if(g.environment==='live'&&limit){
    const total=this.db.db.prepare('SELECT loss FROM daily WHERE day=? AND bucket=?').get(today,bucket+'/'+g.environment)
    if(new D(String(total?.loss??0)).gte(limit))this.db.set('loss/'+today+'/'+bucket,true)
   }
  })
  row.response=next
  if(next.liquidated){this.db.stop(g.strategy);this.host.notify(g.strategy,'紧急：平台报告强平，请核对持仓')}
  if(delta.gt(0)||next.state==='rejected')this.host.notify(g.strategy,[g.platform,g.symbol,next.state==='rejected'?'被拒绝':'成交',next.filled,next.avg].join(' '))
  return next
 }
 private async send(i:Intent,protect=true,deadline=Infinity,internal=false):Promise<Receipt>{
  const {g,stopped}=this.db.getGrant(i.strategy)
  checkIntent(g,i)
  const requestedQty=i.qty
  const ids=identifiers(g,i), prior=this.db.find(ids.id)
  if(prior){
   ensure(Object.entries(prior.intent).every(([k,v])=>i[k as keyof Intent]===(k==='qty'&&prior.requestedQty?prior.requestedQty:v))&&Object.keys(i).every(k=>Object.hasOwn(prior.intent,k)||i[k as keyof Intent]===undefined),'重复编号内容不符')
   return prior.response
  }
  ensure(!this.db.ended(g.strategy),'策略已结束')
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
   const count=Number(this.db.db.prepare(`SELECT count(*) AS n FROM orders o JOIN grants g ON g.id=o.strategy
   WHERE o.stamp>? AND json_extract(g.body,'$.platform')=? AND json_extract(g.body,'$.environment')=?
   AND json_extract(g.body,'$.account')=?`).get(now-30000,g.platform,g.environment,g.account)?.n)
   ensure(count<(i.purpose==='open'?10:15),'账户写入限速')
  }
  if(i.purpose==='open'){
   ensure(!this.db.get('local/'+g.strategy)||g.platform==='hyperliquid'||g.environment==='demo','请处理本地保护')
   ensure(!stopped&&!this.db.get('paused/'+g.strategy),'策略已停止')
   ensure(all.filter(r=>r.stamp>now-60000).length<30,'每分钟最多三十单')
   if(g.kind==='single'&&g.orderType)ensure(all.every(r=>r.intent.purpose!=='open'||r.response.state==='expired'&&this.db.get('absent/'+r.id)),'单笔授权已使用')
   if(g.market==='fund')ensure(all.length===0,'每笔基金委托都要确认')
   if(i.attempt>0){
    const p=this.db.find(identifiers(g,{...i,attempt:i.attempt-1}).id)
    ensure(p&&p.response.state==='expired'&&p.response.filled==='0'&&this.db.get('absent/'+p.id),'尚未确认上一单不存在')
   }
   if(i.orderType==='limit'&&['grid','dca'].includes(g.kind)&&this.db.get<{p:{resting?:boolean}}>('program/'+g.strategy)?.p.resting){
    ensure((!g.upperGuard||this.twoStops(g,all))&&all.some(r=>r.intent.purpose==='protect'&&r.response.state==='pending'&&r.intent.price===g.stop),'需要先确认平台整仓止损，旧策略请重新创建')
   }
   this.risk(g,i,s,now)
   await this.margin(g,api)
   this.risk(g,i,s,this.host.time())
   ensure(!this.db.getGrant(g.strategy).stopped&&!this.db.get('paused/'+g.strategy),'策略已停止')
  }else if(g.market==='fund'){
   ensure(!stopped&&this.host.active()&&this.host.enabled(g)&&g.expires>now&&s.authorized&&!all.length&&api.verifyFundExit,'该笔基金委托尚未确认')
   api.verifyFundExit(g,i)
  }else if(i.purpose==='cancel'){
   const target=this.db.find(i.target!)
   ensure(target?.intent.strategy===g.strategy&&!closed(target.response.state)&&target.intent.purpose!=='cancel','不能撤销这张单')
   ensure(internal||target.intent.purpose!=='protect'||this.position(g).qty.eq(0)||all.some(r=>r.id!==target.id&&r.intent.purpose==='protect'&&r.response.state==='pending'&&number(r.intent.qty).eq(this.position(g).qty)),'仍需止损保护')
  }else{
   const p=this.position(g)
   if(g.upperGuard&&i.purpose==='reduce')ensure(p.qty.gt(0)&&i.side===(p.signed.gt(0)?'sell':'buy'),'只能减少净持仓')
   if(i.purpose==='reduce'&&lockedStops(g)&&protect){
    const maxQty=floor(D.min(p.qty,number(await api.position(this.oriented(g)),true)),s.step)
    ensure(maxQty.gt(0),'实际可卖数量不足')
    ensure(qty.lte(p.qty.add(this.db.rows(g.strategy).reduce((a,r)=>a.add(r.response.baseFee||'0'),new D(0)))),'只能减少本策略仓位')
    if(qty.gt(maxQty)){
     // Retain the caller's original quantity for duplicate-intent checks.
     i={...i,qty:maxQty.toFixed()}
    }
   }
   if(!(internal&&g.upperGuard&&i.purpose==='protect')){
   ensure(number(i.qty).lte(p.qty.sub(i.purpose==='reduce'?p.reducing:0)),'只能减少本策略仓位')
   ensure(number(i.qty).lte(number(await api.position(this.oriented(g)),true)),'平台仓位不足')
   }
   if(i.purpose==='reduce'&&protect&&lockedStops(g)){
    const until=this.host.time()+5000
    try{
     for(const stop of all.filter(x=>x.intent.purpose==='protect'&&!closed(x.response.state)))await this.drop(g,stop,until)
    }catch(e){await this.protect(g);throw e}
    deadline=Math.min(deadline,until-2000)
   }
  }
  const nonceKey='nonce/'+binding(g)
  const row:Order={...ids,...(requestedQty===i.qty?{}:{requestedQty}),intent:i,stamp:now,nonce:Math.max(now,(this.db.get<number>(nonceKey)??0)+1),response:initial('recorded')}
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
  if(i.purpose==='open'&&closed(row.response.state)&&+row.response.filled===0)this.finish(g)
  if(g.market==='fund')return row.response
  if(i.purpose==='cancel'&&row.response.state==='cancelled'){
   const target=this.db.find(i.target!)!, latest=await api.lookup(g,target)
   if(latest){this.receive(g,target,latest);if(protect)await this.protect(g)}
  }
  if(protect&&(number(row.response.filled,true).gt(0)||i.purpose==='reduce')){
   if(i.purpose==='reduce'&&uncertain(row)){
    this.db.stop(g.strategy)
    this.host.notify(g.strategy,'紧急：减仓结果未确认，正在核实剩余持仓')
    this.db.set('review/'+exposure(g),true)
    return row.response
   }
   await this.protect(g)
   await this.targets(g)
   this.finish(g)
  }
  return row.response
 }
 // Only a confirmed, fully settled take-profit can restart the scheduled program.
 private afterProfit(g:Grant){
  if(g.kind!=='dca')return false
  const key='program/'+g.strategy,run=this.db.get<import('./scheduler.js').Scheduled>(key)
  if(!run||!run.p.rounds||run.p.rounds<=1)return false
  const i=run.c.cycle??0,rows=this.db.rows(g.strategy)
  if(i+1>=run.p.rounds||this.db.ended(g.strategy)||this.db.getGrant(g.strategy).stopped||
   this.host.time()>=g.expires||this.db.get('paused/'+g.strategy)||rows.some(r=>!closed(r.response.state)||r.response.liquidated||r.intent.purpose==='protect'&&+r.response.filled>0))return false
  const fills=rows.slice(run.c.from??0).filter(r=>r.intent.purpose!=='cancel'&&+r.response.filled>0)
  const last=fills.at(-1)
  if(!last||!this.position(g).qty.eq(0))return false
  if(g.market==='spot'){
   if(last.intent.purpose!=='reduce'||last.intent.level!==20001||last.response.state!=='filled'||!number(last.response.filled).eq(last.intent.qty))return false
  }else if(last.intent.orderType!=='takeProfit')return false
  this.db.transaction(()=>{
   const next={...g};delete next.takeProfit
   ensure(this.db.db.prepare('UPDATE grants SET body=? WHERE id=? AND body=?').run(JSON.stringify(next),g.strategy,JSON.stringify(g)).changes===1,'策略已经变化')
   this.db.set(key,{...run,c:{index:0,next:this.host.time(),from:rows.length,cycle:i+1}})
   this.db.event(this.host.time(),g.strategy,'round-complete')
  })
  return true
 }
 private finish(g:Grant){
  const rows=this.db.rows(g.strategy)
  if(!rows.length&&this.db.getGrant(g.strategy).stopped){this.db.end(g.strategy,this.host.time());return}
  if(!rows.length||rows.some(x=>!closed(x.response.state))||!this.position(g).qty.isZero())return
  if(this.afterProfit(g))return
  const from=g.kind==='dca'?this.db.get<import('./scheduler.js').Scheduled>('program/'+g.strategy)?.c.from??0:0
  if(from&&from===rows.length&&!this.db.getGrant(g.strategy).stopped)return
  const rejected=g.kind==='single'&&rows.every(r=>r.intent.purpose==='open'&&r.response.state==='rejected')
  const emptyIoc=g.kind==='single'&&rows.some(r=>r.intent.purpose==='open'&&r.intent.tif==='IOC'&&
    !this.db.get('absent/'+r.id)&&['expired','cancelled'].includes(r.response.state)&&+r.response.filled===0)
  if(emptyIoc&&!this.db.ended(g.strategy))this.host.notify(g.strategy,'本次未成交，单笔委托已结束')
  if(emptyIoc||rejected||this.db.getGrant(g.strategy).stopped||rows.some(x=>x.intent.purpose==='protect'&&+x.response.filled>0)||
    rows.slice(from).some(x=>x.intent.purpose==='reduce'&&+x.response.filled>0&&((g.kind!=='grid'&&!resting(g,x.intent))||x.intent.orderType==='takeProfit'))){
   this.db.end(g.strategy,this.host.time())
  }
 }
 private async drop(g:Grant,stop:Order,until:number){
  const r=await this.send({...stop.intent,purpose:'cancel',target:stop.id,side:g.side,round:this.db.rows(g.strategy).length,
   orderType:undefined,tif:undefined,level:0,attempt:0},false,until,true)
  ensure(r.state==='cancelled'&&this.db.find(stop.id)?.response.state==='cancelled','止损撤销未确认')
 }
 private settleRemainder(g:Grant,step:string){
  if(g.market!=='spot'||!['binance','okx','hyperliquid'].includes(g.platform))return false
  const qty=this.position(g).qty,rows=this.db.rows(g.strategy)
  if(!qty.gt(0)||qty.gte(step)||!rows.every(r=>closed(r.response.state))||
    !rows.some(r=>['protect','reduce'].includes(r.intent.purpose)&&number(r.response.filled,true).gt(0)))return false
  if(g.kind==='grid'&&!this.db.getGrant(g.strategy).stopped&&!rows.some(r=>r.intent.purpose==='protect'&&+r.response.filled>0))return true
  if(g.kind==='dca'&&rows.at(-1)?.intent.level===20001&&rows.at(-1)?.response.state==='filled'&&!this.db.ended(g.strategy)){
   this.db.set('dust/'+g.strategy,qty.plus(this.db.get<string>('dust/'+g.strategy)??'0').toFixed())
   this.resetPosition(g,new D(0))
   this.host.notify(g.strategy,'剩余数量不足一手，记录为零头，不计入下一轮')
   return true
  }
  if(!this.db.ended(g.strategy)){
   this.db.set('dust/'+g.strategy,qty.toFixed())
   this.db.end(g.strategy,this.host.time())
   this.host.notify(g.strategy,'现货剩余 '+qty.toFixed()+' '+g.symbol+' 低于交易步长，留在账户，未卖出')
  }
  return true
 }
 private async flatten(g:Grant,requested:D){
  const api=this.host.venue(g),side=this.position(g).signed.lt(0)?'buy':'sell'
  for(const percent of (g.platform==='futu'?[0.5]:[1,2,5])){
   const p=this.position(g),s=await api.snapshot(g)
   const qty=floor(D.min(p.qty.sub(p.reducing),requested,number(await api.position(this.oriented(g)),true)),s.step)
   if(!qty.gt(0))return p.qty.isZero()||this.settleRemainder(g,s.step)
   const units=number(s.price).mul(side==='sell'?100-percent:100+percent).div(100).div(number(s.tick))
   const price=(side==='sell'?units.floor():units.ceil()).mul(s.tick).toFixed()
   const r=await this.send({strategy:g.strategy,symbol:g.symbol,version:g.version,side,purpose:'reduce',orderType:'market',tif:'IOC',
    level:0,round:this.db.rows(g.strategy).length,attempt:0,price,qty:qty.toFixed()},false)
   requested=requested.sub(r.filled)
   if(requested.lte(0))return true
   if(!closed(r.state))return false
  }
  this.host.notify(g.strategy,'紧急：平仓未完成，需要你处理')
  return false
 }
 private oriented(g:Grant):Grant{
  return g.upperGuard&&this.position(g).signed.lt(0)?{...g,side:'sell'}:g
 }
 private async protect(g:Grant){
  if(g.market==='fund'||!g.stop)return
  const rows=this.db.rows(g.strategy)
  const open=rows.filter(r=>r.intent.purpose==='protect'&&['pending','partial'].includes(r.response.state))
  if(rows.some(r=>['protect','reduce','cancel'].includes(r.intent.purpose)&&uncertain(r))){
   this.db.stop(g.strategy);this.host.notify(g.strategy,'紧急：止损状态未确认，请立即核对');return
  }
  const api=this.host.venue(g),deadline=this.host.time()+5000
  const s=await api.snapshot(g)
  const own=this.position(g)
  const qty=floor(D.min(own.qty,number(await api.position(this.oriented(g)),true)),s.step)
  const left=(r:Order)=>number(r.intent.qty).sub(r.response.filled)
  if(g.upperGuard&&g.platform==='binance'){
   const terminated=this.db.getGrant(g.strategy).stopped
   if(!terminated&&rows.some(r=>r.intent.purpose==='open')){
    if(!this.twoStops(g,rows)){
     this.db.stop(g.strategy)
     await this.cancelOpening(g)
     this.host.notify(g.strategy,'紧急：双侧止损缺失，停止网格并核对持仓')
    }else return
   }
   if(qty.gt(0)){
    const sell=this.position(g).signed.gt(0)
    if(open.some(r=>r.intent.side===(sell?'sell':'buy')))return
    ensure(await this.flatten(g,qty),'止损缺失，平仓待核对')
    return
   }
   if(!terminated)return
  }
  if(qty.isZero()){
   if(this.settleRemainder(g,s.step))return
   if(own.qty.gt(0)){
    this.db.stop(g.strategy);this.host.notify(g.strategy,'紧急：可保护数量不足，请核对');return
   }
   for(const old of open)await this.drop(g,old,deadline)
   this.db.set('local/'+g.strategy,false)
   return
  }
  if(g.platform==='hyperliquid'&&g.market==='spot'||g.platform==='futu'&&g.environment==='demo'){
   this.db.set('local/'+g.strategy,true);return
  }
  // DAY orders expire overnight. Leave a pending renewal until the platform
  // reports an eligible pre-open session. Never send an opening order early.
  if(g.platform==='futu'&&g.environment==='live'&&!s.tradable&&
     !open.length&&rows.some(r=>r.intent.purpose==='protect'&&r.response.state==='expired')){
   const quote=await api.snapshot(g)
   if(!quote.preOpen&&!quote.tradable){
    if(!this.db.get('day-renew/'+g.strategy))this.host.notify(g.strategy,'紧急：当日止损已过期，保持 Mac 运行，盘前将尝试续挂，请核对持仓')
    this.db.set('day-renew/'+g.strategy,true)
    return
   }
  }
  const stopSide=g.upperGuard&&own.signed.lt(0)?'buy':g.side==='buy'?'sell':'buy'
  const stopPrice=g.upperGuard&&stopSide==='buy'?g.upperGuard:g.stop
  if(g.upperGuard){
   for(const previous of open.filter(r=>r.intent.side!==stopSide)){
    await this.drop(g,previous,deadline)
    open.splice(open.indexOf(previous),1)
   }
  }
  const matching=open.find(r=>(g.wholeStop||left(r).eq(qty))&&r.intent.price===stopPrice&&r.intent.side===stopSide)
  if(matching){
   for(const old of open)if(old!==matching)await this.drop(g,old,deadline)
   return
  }
  const replace=lockedStops(g)
  let removed=new D(0)
  if(replace){
   for(const old of open){
    try{await this.drop(g,old,deadline);removed=removed.plus(left(old))}
    catch{this.db.stop(g.strategy);this.host.notify(g.strategy,'紧急：旧止损未确认撤销，请核对');return}
   }
  }
  const put=async(size:D,level:number,ms:number)=>{
   const i:Intent={strategy:g.strategy,version:g.version,symbol:g.symbol,side:stopSide,purpose:'protect',
    qty:size.toFixed(),price:stopPrice,level,round:this.db.rows(g.strategy).length,attempt:0,orderType:'stop',tif:'GTC'}
   return this.send(i,false,Math.min(deadline,this.host.time()+ms))
  }
  for(let attempt=0;attempt<3&&this.host.time()<deadline;attempt++){
   let r:Receipt
   try{r=await put(qty,attempt,removed.gt(0)?1000:1500)}catch{break}
   if(['pending','filled'].includes(r.state)){
    if(g.platform==='futu')this.db.set('day-renew/'+g.strategy,false)
    // A failed cleanup must never turn an already protected add into a market exit.
    if(!replace)for(const old of open){
     try{await this.drop(g,old,deadline)}
     catch{this.db.set('review/'+exposure(g),true);this.host.notify(g.strategy,'新止损已确认，旧止损正在核对');return}
    }
    return
   }
   if(!closed(r.state)){
    this.db.set('review/'+exposure(g),true);this.host.notify(g.strategy,'紧急：止损结果待核实，禁止重复提交');return
   }
  }
  this.db.stop(g.strategy)
  if(removed.gt(0)){
   try{
    const r=await put(D.min(qty,removed),3,1500)
    if(r.state==='pending'||r.state==='filled'){
     this.host.notify(g.strategy,'紧急：已恢复旧数量的止损，新增部分需要你处理');return
    }
    if(!closed(r.state)){this.host.notify(g.strategy,'紧急：旧止损恢复待确认');return}
   }catch{}
  }
  this.host.notify(g.strategy,'紧急：止损未确认，请立即核对')
  if(g.platform==='futu'){this.db.set('local/'+g.strategy,true);return}
  const uncovered=replace?qty:qty.sub(open.reduce((a,r)=>a.add(left(r)),new D(0)))
  if(uncovered.gt(0))await this.flatten(g,uncovered)
 }
 private async targets(g:Grant){
  if(g.kind==='dca'&&g.market==='perp'){
   const p=this.db.get<{p:{resting?:boolean;local?:boolean;take:number}}>('program/'+g.strategy)?.p
   const q=this.position(g)
   if((p?.resting||p?.local)&&p.take>0&&q.qty.gt(0)){
    const {tick}=await this.host.venue(g).snapshot(g)
    const target=q.cost.div(q.qty).mul(new D(p.take).div(100).mul(g.side==='buy'?1:-1).add(1)).div(tick).toDecimalPlaces(0,g.side==='buy'?D.ROUND_CEIL:D.ROUND_FLOOR).mul(tick).toFixed()
    if(target!==g.takeProfit){
     const next={...g,takeProfit:target}
     this.db.db.prepare('UPDATE grants SET body=? WHERE id=? AND body=?').run(JSON.stringify(next),g.strategy,JSON.stringify(g))
     if(this.db.getGrant(g.strategy).g.takeProfit!==target)return
     g=next
    }
   }
  }
  if(g.market==='spot'&&g.takeProfit&&!g.stop&&g.kind==='single'){
   const qty=this.position(g).qty,rows=this.db.rows(g.strategy)
   if(this.db.getGrant(g.strategy).stopped||rows.some(r=>uncertain(r)))return
   const s=await this.host.venue(g).snapshot(g)
   const q=floor(qty,s.step),open=rows.filter(r=>r.intent.orderType==='takeProfit'&&!closed(r.response.state))
   if(open.length===1&&open[0].intent.price===g.takeProfit&&number(open[0].intent.qty).minus(open[0].response.filled).eq(q))return
   for(const old of open)await this.drop(g,old,this.host.time()+5000)
   if(!this.position(g).qty.eq(qty)||q.eq(0)||q.times(g.takeProfit).lt(s.minimum))return
   const reply=await this.send({strategy:g.strategy,version:g.version,symbol:g.symbol,purpose:'reduce',orderType:'takeProfit',tif:'GTC',
    price:g.takeProfit,qty:q.toFixed(),side:'sell',round:this.db.rows(g.strategy).length,level:1,attempt:0},false)
   if(!['filled','pending','partial'].includes(reply.state)){
    this.db.set('paused/'+g.strategy,true)
    this.host.notify(g.strategy,'止盈限价单未确认，请核对平台挂单和持仓')
   }
   return
  }
  if(g.market!=='perp'||!g.takeProfit||g.platform==='okx'&&g.kind!=='dca')return
  const position=this.position(g)
  const open=this.db.rows(g.strategy).filter(r=>r.intent.orderType==='takeProfit'&&!closed(r.response.state))
  if(open.some(uncertain))return
  const same=open.find(r=>r.intent.price===g.takeProfit&&number(r.intent.qty).sub(r.response.filled).eq(position.qty))
  for(const r of open)if(same!==r)await this.drop(g,r,this.host.time()+5000)
  if(same||position.qty.isZero()||this.db.getGrant(g.strategy).stopped)return
  if(!this.db.rows(g.strategy).some(r=>r.intent.purpose==='protect'&&r.response.state==='pending'))return
  await this.send({strategy:g.strategy,version:g.version,symbol:g.symbol,purpose:'reduce',orderType:'takeProfit',tif:'GTC',
   price:g.takeProfit,qty:position.qty.toFixed(),side:g.side==='buy'?'sell':'buy',round:this.db.rows(g.strategy).length,level:1,attempt:0},false)
 }
 async manage(id:string,op:'reduce'|'close'|'cancel'|'stop'|'changeStop'|'pause'|'retry'|'adopt',value?:string){
  const {g}=this.db.getGrant(id)
  if(op==='stop'||op==='close')this.db.stop(id)
  if(op==='pause')this.db.set('paused/'+id,true)
  return this.serial(binding(g),0,async()=>{
   ensure(!this.db.ended(id),'策略已结束')
   if(op==='retry'){
    const k='blocked/'+id
    const reason=this.db.get<string>(k)
    ensure(reason,'没有待重试操作')
    this.db.transaction(()=>{this.db.set(reason,0);this.db.set(k,null)})
    return true
   }
   if(op==='adopt'){
    // A blocked recovery is not permission to resend an unconfirmed close.
    // Check the specific missing order and the current balance again first.
    const block=this.db.get<string>('blocked/'+id)
    if(block&&!this.db.get('mismatch/'+id)){
     const api=this.host.venue(g)
     const pending=this.db.rows(id).filter(uncertain)
     ensure(pending.length===1&&pending[0].intent.purpose!=='open','还有未确认的委托，请核对')
     const row=pending[0],q=this.position(g).qty
     const reply=await api.lookup(g,row)
     if(reply)this.receive(g,row,reply)
     else{
      const held=number(await api.position(this.oriented(g)),true)
      if(g.market==='spot'?held.lt(q):!held.eq(q)){
       this.db.set('mismatch/'+id,{own:q.toFixed(),held:held.toFixed()})
       throw Error('平台数量有变，请再次核对')
      }
      if(row.intent.purpose==='cancel'){
       const target=this.db.find(row.intent.target!)
       ensure(target&&target.intent.strategy===id,'撤单目标不可核对')
       const found=await api.lookup(g,target)
       if(found)this.receive(g,target,found)
       else if(!uncertain(target))this.receive(g,target,{...target.response,state:'cancelled'})
      }
      this.receive(g,row,initial('expired'))
     }
     ensure(this.db.rows(id).every(r=>!uncertain(r)),'状态仍待确认')
     this.db.transaction(()=>{
      this.db.set('blocked/'+id,null);this.db.set(block,0);this.db.set('resend/'+id,null)
      this.db.set('paused/'+id,true);this.db.event(this.host.time(),id,'accept-platform')
     })
     await this.protect(g)
     this.finish(g)
     return true
    }
    return this.adopt(g,value)
   }
   if(op==='reduce'){
    ensure((['perp','spot'].includes(g.market)||g.platform==='futu')&&!this.db.get('review/'+exposure(g))&&!this.db.get('inflight/'+id),'请先核对策略和持仓')
    const [v,base,rev,...rest]=(value??'').split('|')
    const pct=number(v)
    ensure(!rest.length&&pct.lt(100)&&pct.gt(0)&&String(g.version)===rev,'减仓比例或策略版本错误')
    const venue=this.host.venue(g),s=await venue.snapshot(g),position=this.position(g)
    ensure(position.qty.eq(number(base))&&!this.db.rows(id).some(uncertain),'持仓或订单已变化，请重新确认')
    const qty=floor(position.qty.mul(pct).div(100),s.step)
    ensure(qty.mul(s.price).gte(s.minimum)&&qty.gt(0),'本次减仓不足最小金额')
    ensure(position.qty.minus(qty).mul(s.price).gte(s.minimum),'剩余不足最小金额，请选择全部平仓')
    ensure(number(await venue.position(this.oriented(g)),true).gte(position.qty),'平台数量有变，请核对')
    // Prevent a grid from buying back the same level immediately after a user reduction.
    this.db.set('paused/'+id,true)
    await this.cancelOpening(g)
    try{
     for(const row of this.db.rows(id).filter(x=>x.intent.purpose==='reduce'&&!closed(x.response.state)))await this.drop(g,row,this.host.time()+5000)
     ensure(this.position(g).qty.eq(position.qty)&&!this.db.rows(id).some(uncertain),'持仓已变化，请重新确认')
     const intent:Intent={strategy:id,version:g.version,symbol:g.symbol,side:position.signed.lt(0)?'buy':'sell',
      purpose:'reduce',orderType:g.platform==='futu'?'limit':'market',tif:g.platform==='futu'?'GTC':'IOC',level:0,round:this.db.rows(id).length,attempt:0,
      price:number(s.price).div(s.tick).round().mul(s.tick).toFixed(),qty:qty.toFixed()}
     const answer=await this.send(intent)
     ensure(answer.state==='filled'&&qty.eq(answer.filled),'减仓未全部成交，请核对持仓')
    }finally{
     await this.protect(g)
     if(!this.db.rows(id).some(uncertain))await this.targets(g)
    }
    this.db.event(this.host.time(),id,'user-reduced')
    return true
   }
   if(op==='changeStop'){
    ensure(!g.upperGuard,'双向网格不能单独更改一侧止损，请停止后重新确认')
    const snap=await this.host.venue(g).snapshot(g)
    const next=number(value)
    ensure(g.stop&&next.mod(number(snap.tick)).eq(0)&&this.position(g).qty.gt(0)&&
     (g.side==='buy'?next.gt(g.stop)&&next.lt(snap.price):next.lt(g.stop)&&next.gt(snap.price)),'只能按最小价位收紧保护')
    this.db.db.prepare('UPDATE grants SET body=? WHERE id=? AND body=?').run(JSON.stringify({...g,stop:value}),id,JSON.stringify(g))
    ensure(this.db.getGrant(id).g.stop===value,'保护已变化')
    await this.protect({...g,stop:value})
    ensure(((g.market==='spot'&&g.platform==='hyperliquid'||g.platform==='futu'&&g.environment==='demo')&&this.db.get('local/'+id))||this.db.rows(id).some(r=>r.intent.purpose==='protect'&&r.intent.price===value&&r.response.state==='pending'),'止损更改未确认')
   }else if(op==='cancel'){
    const row=this.db.find(value!)
    ensure(row&&row.intent.strategy===id&&row.intent.purpose==='open'&&!closed(row.response.state),'只能撤销本策略开仓单')
    if(g.kind==='single')this.db.stop(id)
    await this.drop(g,row,this.host.time()+5000)
    await this.protect(g)
   }else{
    ensure(op==='close'||op==='stop'||op==='pause','未知操作')
    await this.cancelOpening(g)
    if(g.upperGuard&&!this.position(g).qty.gt(0)&&op!=='pause')await this.protect(g)
    if(op==='close'){
     ensure(!this.db.rows(id).some(r=>uncertain(r)&&r.intent.purpose!=='open'),'正在核对上次请求，不能重复平仓')
     for(const r of this.db.rows(id).filter(x=>x.intent.purpose==='reduce'&&!closed(x.response.state)))await this.drop(g,r,this.host.time()+5000)
     const qty=this.position(g).qty
     if(qty.gt(0)){
      if(lockedStops(g))for(const r of this.db.rows(id).filter(x=>x.intent.purpose==='protect'&&!closed(x.response.state)))await this.drop(g,r,this.host.time()+5000)
      try{ensure(await this.flatten(g,qty),'平仓待核对')}finally{await this.protect(g)}
     }
    }
   }
   this.finish(g)
   return true
  })
 }
 async cancelGrid(id:string,ref:string){
  const g=this.db.getGrant(id).g
  const r=this.db.find(ref)
  ensure(g.kind==='grid'&&g.environment==='demo'&&r?.intent.strategy===id&&r.intent.orderType==='limit'&&r.response.state==='pending','网格单已变化')
  if(r.intent.purpose==='open')return this.manage(id,'cancel',ref)
  ensure(r.intent.purpose==='reduce','不能撤销保护')
  return this.submit({...r.intent,side:g.side,purpose:'cancel',target:ref,orderType:undefined,tif:undefined,round:this.db.rows(id).length,attempt:0})
 }
 async halt(){
  this.db.set('halt',true)
  const results=await Promise.allSettled(this.db.active().map(g=>this.manage(g.strategy,'stop')))
  ensure(results.every(r=>r.status==='fulfilled'),'已暂停，部分订单待核对')
  return true
 }
 private async cancelOpening(g:Grant){
  for(const row of this.db.rows(g.strategy)){
   if((row.intent.purpose!=='open'&&!(g.kind==='grid'&&row.intent.purpose==='reduce'&&row.intent.orderType==='limit'))||closed(row.response.state)||uncertain(row))continue
   await this.send({...row.intent,side:g.side,orderType:undefined,tif:undefined,purpose:'cancel',level:0,round:this.db.rows(g.strategy).length,attempt:0,target:row.id})
  }
 }
 // Daily loss = fees - realised P&L - change in open P&L since the last mark.
 // The cumulative mark and day delta are updated together, including on final settlement.
 private markLoss(g:Grant,price?:string){
  const pos=this.position(g)
  const key='floating/'+g.strategy
  const prior=this.db.get<string>(key)
  if(!prior&&!pos.qty.gt(0))return
  if(pos.qty.gt(0)&&!price)return
  const current=!pos.qty.gt(0)?new D(0):pos.qty.mul(number(price)).sub(pos.cost).mul(pos.signed.gt(0)?1:-1)
  const change=new D(prior??0).sub(current)
  if(change.eq(0))return
  const bucket=group(g),today=day(this.host.time(),bucket),args=[today,bucket+'/'+g.environment]
  const row=this.db.db.prepare('SELECT loss FROM daily WHERE day=? AND bucket=?').get(...args)
  const loss=new D(String(row?.loss??0)).add(change)
  this.db.db.prepare('INSERT OR REPLACE INTO daily VALUES(?,?,?)').run(...args,loss.toString())
  this.db.set(key,current.toFixed())
  const max=this.db.get<number[]>('limits/'+bucket)?.[2]
  if(max&&loss.gte(max)&&g.environment==='live')this.db.set('loss/'+today+'/'+bucket,true)
 }
 private resetPosition(g:Grant,qty:D,entry?:D){
  const old=this.position(g),rows=this.db.rows(g.strategy)
  this.db.set('adjust/'+g.strategy,{count:rows.length,qty:qty.toFixed(),cost:entry?entry.mul(qty).toFixed():old.qty.eq(0)?'0':old.cost.mul(qty).div(old.qty).toFixed(),
   filled:Object.fromEntries(rows.map(r=>[r.id,r.response.filled]))})
 }
 private async adopt(g:Grant,value?:string){
  const id=g.strategy,api=this.host.venue(g),diff=this.db.get<{held:string;own:string}>('mismatch/'+id)
  // Never carry a long stop over to a short or vice versa. The user must
  // confirm the exact opposite size and a new stop. No permission to reopen.
  if(diff?.held.startsWith('-')){
   ensure(g.market==='perp'&&this.permits(g)&&typeof value==='string','请确认反向仓位数量及新止损')
   const tokens=value.split('|')
   ensure(tokens.length===2&&tokens[0]===diff.held,'请先核对反向仓位数量')
   const qty=number(diff.held.slice(1)),stop=number(tokens[1])
   const verify=async()=>{
    const flip=await api.position(g).then(()=>null,e=>e instanceof ReversedPosition?e:null)
    ensure(flip&&number(flip.opposite).eq(qty)&&flip.entry!=null,'反向仓位或开仓价未能核对')
    return number(flip.entry)
   }
   const entry=await verify(),own=this.position(g).qty
   ensure(own.eq(diff.own)&&qty.lte(own)&&qty.mul(entry).lte(number(g.capital).mul(g.leverage)),'反向仓位超过已确认的范围')
   const snap=await api.snapshot(g)
   ensure(snap.platform===g.platform&&snap.symbol===g.symbol&&snap.market===g.market&&snap.environment===g.environment&&snap.account===g.account&&snap.tradable&&snap.authorized&&
    this.host.time()-snap.at>=0&&this.host.time()-snap.at<=10000&&stop.mod(number(snap.tick)).eq(0)&&qty.mod(number(snap.step)).eq(0)&&
    (g.side==='buy'?stop.gt(snap.price):stop.lt(snap.price)),'新止损价精度或方向不对')
   await this.cancelOpening(g)
   for(const r of this.db.rows(id))if(r.intent.purpose==='reduce'&&!closed(r.response.state)&&!uncertain(r))await this.drop(g,r,this.host.time()+5000)
   ensure(this.db.rows(id).every(r=>closed(r.response.state)||r.intent.purpose==='protect'&&r.response.state==='pending'),'仍有未确认订单')
   ensure(entry.eq(await verify())&&this.position(g).qty.eq(own),'持仓变化，请重新核对')
   const next:Grant={...g,side:g.side==='buy'?'sell':'buy',stop:stop.toFixed(),takeProfit:undefined,purpose:['protect','reduce','cancel']}
   this.db.transaction(()=>{
    this.db.stop(id)
    this.db.set('paused/'+id,true)
    this.db.set('beforeFlip/'+id,g)
    const changed=this.db.db.prepare('UPDATE grants SET body=? WHERE id=? AND body=?').run(JSON.stringify(next),id,JSON.stringify(g))
    ensure(changed.changes===1,'委托已变化')
    this.resetPosition(next,qty,entry)
    this.db.event(this.host.time(),id,'adopt-reversed-reduce-only')
    this.db.set('mismatch/'+id,null)
   })
   await this.protect(next)
   ensure(this.position(next).qty.isZero()||this.db.rows(id).some(r=>r.intent.purpose==='protect'&&r.intent.side===g.side&&r.intent.price===next.stop&&r.response.state==='pending'&&qty.eq(r.intent.qty)),'保护仍待核对')
   return true
  }
  ensure(diff&&value===diff.held,'请先核对最新持仓')
  const current=number(await api.position(this.oriented(g)),true),own=this.position(g)
  ensure(current.eq(value)&&current.lte(own.qty)&&own.qty.eq(diff.own),'平台数量或方向已变化，不能扩大授权')
  await this.cancelOpening(g)
  ensure(this.db.rows(id).every(r=>!uncertain(r)&&(r.intent.purpose!=='open'||closed(r.response.state))),'尚有未确认的订单')
  ensure(current.eq(await api.position(g))&&this.position(g).qty.eq(own.qty),'持仓变化，请重新核对')
  this.db.set('paused/'+id,true)
  this.resetPosition(g,current)
  this.db.event(this.host.time(),id,'adopt')
  await this.protect(g)
  await this.targets(g)
  if(!current.gt(0))this.db.stop(id)
  this.db.set('mismatch/'+id,null)
  this.finish(g)
  return true
 }
 private async checkLoss(g:Grant){
  if(this.position(g).qty.gt(0)&&g.market!=='fund'){
   const quote=await this.host.venue(g).snapshot(g).catch(()=>null)
   if(!quote){
    this.db.set('review/'+exposure(g),true)
    this.host.notify(g.strategy,'暂时无法更新浮动盈亏，下次核对时重算')
    return false
   }
   const age=this.host.time()-quote.at
   ensure(quote.account===g.account&&quote.environment===g.environment&&quote.platform===g.platform&&quote.market===g.market&&quote.symbol===g.symbol&&age>=0&&age<=10000,'浮动盈亏行情不匹配')
   this.db.transaction(()=>{this.db.set('mark/'+g.strategy,quote.price);this.markLoss(g,quote.price)})
  }
  if(g.environment==='live'&&this.db.get('loss/'+day(this.host.time(),group(g))+'/'+group(g))){
   for(const h of this.db.active().filter(h=>group(h)===group(g)&&h.environment==='live'))await this.cancelOpening(h)
  }
 }
 disable(g:Pick<Grant,'platform'|'environment'|'account'>){
  const key='stop/'+binding(g)
  this.db.set(key,true)
  return this.serial(binding(g),0,async()=>{
   const remaining=[]
   for(const h of this.db.active().filter(h=>binding(h)===binding(g))){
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
 private twoStops(g:Grant,rows:Order[]){
  return (['sell','buy'] as const).every(side=>rows.some(r=>r.intent.purpose==='protect'&&r.intent.side===side&&
    r.intent.price===(side==='sell'?g.stop:g.upperGuard)&&r.response.state==='pending'))
 }
 private async armNeutral(g:Grant,i:Intent){
  const id=g.strategy,rows=this.db.rows(id)
  if(g.platform!=='binance'||this.twoStops(g,rows))return
  const api=this.host.venue(g)
  ensure(!rows.length&&!this.db.getGrant(id).stopped&&!this.db.get('paused/'+id)&&number(await api.position(g),true).isZero(),'中性网格必须空仓启动')
  this.risk(g,i,await api.snapshot(g),this.host.time())
  await this.margin(g,api)
  try{
   for(const side of ['sell','buy'] as const){
    const r=await this.send({...i,side,price:side==='sell'?g.stop!:g.upperGuard!,purpose:'protect',orderType:'stop',tif:'GTC',
     level:side==='sell'?0:1},false,this.host.time()+5000,true)
    ensure(r.state==='pending','交易平台没有确认双侧整仓止损')
   }
  }catch(e){
   this.db.stop(id)
   for(const r of this.db.rows(id))if(r.response.state==='pending')await this.drop(g,r,this.host.time()+5000)
   throw e
  }
 }
 async submit(intent:Intent){
  const i=structuredClone(intent)
  const key=binding(this.db.getGrant(i.strategy).g)
  return this.serial(key,i.purpose==='open'?2:0,async()=>{
   try{
    const bound=this.db.getGrant(i.strategy).g
    if(bound.upperGuard&&i.purpose==='open'){
     checkIntent(bound,i)
     await this.armNeutral(bound,i)
    }
    const r=await this.send(i)
    const accepted=this.db.getGrant(i.strategy).g
    // Never turn an acknowledged fill into a failed submit. Fail closed for the next opening.
    try{await this.checkLoss(accepted)}
    catch{
     this.db.set('review/'+exposure(accepted),true)
     this.host.notify(i.strategy,'盈亏行情待核对，已保留平台回执')
    }
    return r
   }
   catch(err){this.db.event(this.host.time(),'intent','denied');throw Error(safe(err))}
  })
 }
 // Absence is evidence only after successful queries, never after transport errors.
 private async missing(g:Grant,r:Order){
  const id=g.strategy,api=this.host.venue(g),i=r.intent,now=this.host.time()
  const spot=g.market==='spot',cancel=i.purpose==='cancel'
  const mark='miss/'+r.id,probe=this.db.get<{at:number;n:number}>(mark)??{at:r.stamp,n:0}
  if(spot&&!cancel&&g.stop){
   const q=await api.snapshot(g)
   ensure(q.symbol===g.symbol&&q.market===g.market&&q.platform===g.platform&&q.account===g.account&&q.environment===g.environment&&now-q.at<=10000&&q.at<=this.host.time(),'保护行情不匹配')
   if(number(q.price).lte(g.stop))this.db.set('breach/'+id,true)
  }
  const target=cancel?this.db.find(i.target!):undefined
  if(cancel){
   ensure(target?.intent.strategy===id,'撤单目标无效')
   if(!closed(target.response.state)){
    const actual=await api.lookup(g,target)
    if(actual)this.receive(g,target,actual)
    else if(!uncertain(target))this.receive(g,target,{...target.response,state:'cancelled'})
   }
   if(closed(target.response.state)){
    this.receive(g,r,initial('cancelled'));return true
   }
   if(uncertain(target))return false
  }else{
   const delays=spot?[1,2,4,8]:[1,2,4]
   if(probe.n<delays.length){
    if(now-probe.at<delays[probe.n]*1000)return false
    this.db.set(mark,{at:now,n:++probe.n})
    if(probe.n<delays.length)return false
   }
   if(spot&&now-r.stamp<(g.platform==='binance'?10000:20000))return false
  }
  const budget='retries/'+id+'/'+i.purpose+'/'+(i.target??i.orderType??'')
  const n=this.db.get<number>(budget)??0
  if(n>=3){
   if(!this.db.get('blocked/'+id))this.host.notify(id,'紧急：连续三次未确认，需要你处理')
   this.db.set('blocked/'+id,budget);this.db.set('paused/'+id,true)
   return false
  }
  if(cancel&&target!.intent.purpose==='protect'&&g.market==='perp'){
   const qty=this.position(g).qty
   if(qty.gt(0)&&!this.db.rows(id).some(x=>x.id!==target!.id&&x.intent.purpose==='protect'&&x.response.state==='pending'&&number(x.intent.qty).gte(qty))){
    this.receive(g,r,initial('expired'))
    return true
   }
  }
  // Commit the rejection and its retry together: a crash cannot strand an unsubmitted close.
  this.receive(g,r,initial('expired'),()=>{
   this.db.set(budget,n+1)
   this.db.set('resend/'+id,{from:r.id,count:this.db.rows(id).length,budget})
  })
  return this.resend(g)
 }
 private async resend(g:Grant){
  const id=g.strategy,key='resend/'+id
  const job=this.db.get<{from:string;count:number;budget:string}>(key)
  if(!job)return true
  const r=this.db.find(job.from)!,i=r.intent
  if(this.db.rows(id).length===job.count){
   if(i.purpose==='cancel'){
    const t=this.db.find(i.target!)!
    if(!closed(t.response.state))await this.drop(g,t,this.host.time()+5000)
   }else{
    const own=this.position(g).qty,actual=number(await this.host.venue(g).position(g),true)
    if(g.market==='spot'?actual.lt(own):!actual.eq(own)){this.db.set(key,null);return true}
    if(own.gt(0)){
     if(g.market==='spot'&&this.db.get('breach/'+id)){
      for(const stop of this.db.rows(id).filter(x=>x.intent.purpose==='protect'&&!closed(x.response.state)))await this.drop(g,stop,this.host.time()+5000)
      if(await this.flatten(g,own))this.db.set('breach/'+id,false)
     }else if(i.purpose==='reduce'&&g.market==='perp'&&i.orderType!=='takeProfit'){
      await this.flatten(g,D.min(i.qty,own))
     }else await this.protect(g)
    }
   }
  }
  if(this.db.rows(id).slice(job.count).some(uncertain))return false
  this.db.set(job.budget,0);this.db.set(key,null);this.db.set('blocked/'+id,null)
  return true
 }
 async reconcile(id:string){
  if(this.db.ended(id))return true
  return this.serial(binding(this.db.getGrant(id).g),1,async()=>{
   if(this.db.ended(id))return true
   const {g}=this.db.getGrant(id),api=this.host.venue(g)
   const key='review/'+exposure(g)
   this.db.set(key,true)
   const unfilled=new Set<string>()
   let manualOrphan=false
   if(api.inventory&&api.cancelOrphan){
    for(const id of await api.inventory(g)){
     if(typeof id!=='string'){
      if(/^ma[0-9a-f]{28}$/.test(id.ref)&&!this.db.find(id.ref)){
       this.host.notify(g.strategy,'持仓不一致，平台有未登记的保护单，请到平台核对')
       this.db.set('paused/'+g.strategy,true)
       manualOrphan=true
      }
      continue
     }
     unfilled.add(id)
     if(/^ma[0-9a-f]{28}$/.test(id)&&!this.db.find(id)){
      await api.cancelOrphan(g,id)
      this.db.event(this.host.time(),id,'orphan')
     }
    }
   }
   let manual=manualOrphan
   const pending=this.db.rows(id).filter(r=>!closed(r.response.state))
   if(g.wholeStop)pending.sort((a,b)=>Number(a.intent.purpose==='protect')-Number(b.intent.purpose==='protect'))
   for(const r of pending){
    if(closed(this.db.find(r.id)!.response.state))continue
    if(r.intent.purpose==='open'&&r.response.state==='pending'&&+r.response.filled===0&&unfilled.has(r.id))continue
    if(r.intent.purpose==='cancel'&&uncertain(r)&&['hyperliquid','binance','okx'].includes(g.platform)){
     if(!await this.missing(g,r))return false
     continue
    }
    const reply=await api.lookup(g,r).catch(error=>{
     if(g.platform==='futu'&&error instanceof FillReversed){
      this.db.stop(id);this.db.event(this.host.time(),id,'reversed')
      this.host.notify(id,'紧急：成交已被交易所取消，请核对持仓和委托')
     }
     throw error
    })
    if(reply){
     this.receive(g,r,reply)
     if(r.intent.purpose==='open'&&(g.market==='fund'||g.platform==='futu'||resting(g,r.intent))&&reply.state==='cancelled'&&!this.db.rows(id).some(x=>x.intent.target===r.id)){
      this.db.stop(id);manual=true;this.host.notify(id,'订单已在平台撤销，请核对')
     }
    }
    else if(uncertain(r)&&r.intent.purpose==='open'&&['hyperliquid','binance','okx'].includes(g.platform)&&this.host.time()-r.stamp>=(g.platform==='binance'?30000:20000)){
     this.receive(g,r,initial('expired'));this.db.set('absent/'+r.id,true)
    }else if(uncertain(r)&&g.market!=='fund'&&g.platform!=='futu'&&r.intent.purpose!=='open'){
     if(!await this.missing(g,r))return false
    }else if(!reply&&pending.some(x=>x.intent.purpose==='cancel'&&x.intent.target===r.id&&uncertain(x))){
     continue
    }else if(!reply){this.host.notify(id,'结果不明，请到平台核对');return false}
   }
   if(g.wholeStop&&this.db.rows(id).some(r=>r.intent.purpose==='protect'&&+r.response.filled>0)){
    this.db.stop(id)
    await this.cancelOpening(g)
   }
   if(!await this.resend(g))return false
   const total=this.db.active().filter(h=>exposure(h)===exposure(g)).reduce((a,h)=>a.add(this.position(h).qty),new D(0))
   const held=await api.position(this.oriented(g)).then(v=>number(v,true)).catch(error=>{
    if(!(error instanceof ReversedPosition))throw error
    this.db.set('mismatch/'+id,{own:total.toFixed(),held:'-'+error.opposite})
    this.db.set('paused/'+id,true)
    this.host.notify(id,'紧急：持仓方向相反，不能用原授权操作反向仓位')
    return null
   })
   if(!held)return false
   if(g.market==='perp'&&total.gt(0)&&held.isZero()&&this.position(g).qty.eq(total)){
    this.db.stop(id)
    await this.cancelOpening(g)
    if(this.db.rows(id).some(r=>r.intent.purpose==='open'&&!closed(r.response.state))||!number(await api.position(this.oriented(g)),true).isZero())return false
    const rows=this.db.rows(id)
    const exit=await api.recentExit?.(g,total.toFixed(),rows.find(r=>+r.response.filled>0)?.stamp??0).catch(()=>undefined)
    // Without trade evidence a single empty positions reply cannot remove a protective order.
    const zero='zero/'+id,first=this.db.get<number>(zero)
    if(!exit&&(!first||this.host.time()-first<1000)){
     if(!first)this.db.set(zero,this.host.time())
     this.host.notify(id,'平台报告空仓，正在复核成交和止损')
     return false
    }
    for(const old of rows.filter(x=>!closed(x.response.state)))await this.drop(g,old,this.host.time()+5000)
    if(!number(await api.position(this.oriented(g)),true).isZero())return false
    const reason=exit?.liquidated?'被强平':'在平台上平仓'
    this.db.set('exit/'+id,{reason,qty:total.toFixed(),...exit})
    this.resetPosition(g,new D(0))
    this.db.end(id,this.host.time())
    this.db.set(key,false);this.db.set('mismatch/'+id,null)
    this.host.notify(id,(exit?.liquidated?'紧急：':'')+reason+(exit?'':'，成交明细待核对'))
    return true
   }
   if(this.db.get('zero/'+id))this.db.set('zero/'+id,null)
   if(g.market==='spot'?held.lt(total):!held.eq(total)){
    if(!this.db.get('mismatch/'+id))this.host.notify(id,'持仓不一致，请核对')
    this.db.set('mismatch/'+id,{own:total.toFixed(),held:held.toFixed()})
    return false
   }
   this.db.set('mismatch/'+id,null)
   if(!this.db.get('local/'+id))await this.protect(g)
   await this.targets(g)
   if(g.kind==='dca'&&this.position(g).qty.isZero()&&this.db.rows(id).slice(this.db.get<import('./scheduler.js').Scheduled>('program/'+id)?.c.from??0).some(r=>r.intent.orderType==='takeProfit'&&+r.response.filled>0)){
    await this.cancelOpening(g)
    if(this.afterProfit(g)){this.db.set(key,false);return true}
    this.db.stop(id)
    this.finish(g)
    return this.db.ended(id)
   }
   if(this.db.get('local/'+id)&&g.stop){
    const s=await api.snapshot(g)
    ensure(s.platform===g.platform&&s.symbol===g.symbol&&s.environment===g.environment&&s.market===g.market&&s.account===g.account,'本地保护行情不匹配')
    const q=this.position(g),qty=q.qty.minus(q.reducing)
    const age=this.host.time()-s.at
    ensure(age>=0&&age<=10000,'保护行情过期')
    const breached=qty.gt(0)&&s.tradable&&number(s.price).lte(g.stop)
    const take=(g.platform==='hyperliquid'&&g.market==='spot'||g.platform==='futu'&&g.environment==='demo')&&qty.gt(0)&&s.tradable&&g.takeProfit!=null&&number(s.price).gte(g.takeProfit)
    let confirmed=breached||take
    if(g.platform==='futu'&&!take){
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
     const done=await this.flatten(g,qty)
     this.host.notify(id,take?(done?'本机止盈成交':'本机止盈待核对'):done?'本机止损成交':'本机止损待核对')
     if(!done)return false
     this.db.set('local/'+id,false)
     this.settleRemainder(g,s.step)
    }
   }
   if(await this.checkLoss(g)===false)return false
   if(!this.db.rows(id).some(uncertain))this.db.set('blocked/'+id,null)
   if(manual||this.db.rows(id).some(uncertain))return false
   this.db.set(key,false);this.finish(g);return true
  })
 }
}
