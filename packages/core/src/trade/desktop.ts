// Private native-host protocol. The model and the browser have no transport to this class.
import {addLines,lattice} from '../strategy/resting.js'
import {createHash} from 'node:crypto'
import {ensure} from '../market/metrics.js'
import {defaults,ceilings,number,reviewLevels,validateGrant,shape,type Grant,type Intent} from './types.js'
import {Session,draftDigest} from './session.js'
import type {Ledger} from './ledger.js'
import {futuresChannel} from './adapters/binance-channel.js'
import type {Wire} from './adapters/transport.js'
import {quantize} from './adapters/transport.js'
import type {Activation} from './activation.js'
import {okxChannel} from './adapters/okx-channel.js'
import {hyperliquidChannel} from './adapters/hl-channel.js'
const adapters={binance:futuresChannel,okx:okxChannel,hyperliquid:hyperliquidChannel}
type Connection=ReturnType<typeof futuresChannel>
const digest=(x:object)=>createHash('sha256').update(JSON.stringify(Object.entries(x).sort(([a],[b])=>a.localeCompare(b)))).digest('hex')
import type {Program} from '../strategy/program.js'
type Arm={arm:string;strategy:string;version:number;symbol:string}
type Exit={op:'pause'|'reduce'|'close';pct:number;qty:string;side:'buy'|'sell'}
type Plan={pct?:number;target?:string;selection?:string;schedule?:Program;stopPct?:number;takePct?:number;executionPlatform?:string;market?:'spot'|'perp';draft:string;rev:number;symbol:string;action:'open_long'|'open_short'|'buy'|'pause'|'close'|'reduce';amount:string;leverage:number;stop:string;takeProfit?:string;orderType:'market'|'limit';price?:string}
export class DesktopTrading {
 private link?:Connection
 private prepared?:Connection
 private flow?:Activation
 private reviews=new Map<string,{grant:Grant;intent:Intent|Arm;exit?:Exit;program?:Program;note?:string;deadline:number;approved?:boolean}>()
 constructor(private app:Session,private db:Ledger,private wire:Wire,readonly platform:keyof typeof adapters='binance',readonly environment:'demo'|'live'='demo'){ensure(['demo','live'].includes(environment))}
 private get slot(){return 'connection/'+this.platform+'/'+this.environment}
 restoringUpdate=()=>false
 state(){return this.db.get<{account:string;rotation?:number;proof?:string;phase:'verified'|'ready'|'deleting'}>(this.slot)}
 private async proof(c:Connection){
  const id=await c.channel.ownerProof?.()
  ensure(id,'无法核对账户')
  return digest({id,platform:this.platform,env:this.environment})
 }
 async renew(input:Record<string,string>){
  const state=this.state(),old=this.link
  ensure(old&&state?.phase==='ready'&&this.app.valid(this.platform)&&!this.prepared,'请先完成账户开通')
  const c=adapters[this.platform](input,this.db,this.wire,this.environment,state.account)
  try{
   const proof=await this.proof(old)
   const until=Date.now()+50000
   for(;;){
    try{ensure(await this.proof(c)===proof,'新凭证与原账户不同，已保留旧凭证');break}
    catch(e){
     if(this.platform!=='hyperliquid'||!(e instanceof Error)||e.message!=='钱包没有获得该账户的授权'||Date.now()>=until)throw e
     await new Promise(done=>setTimeout(done,2000))
    }
   }
   ensure(this.link===old&&this.state()?.phase==='ready','账户状态已变化')
   this.prepared=c
   return {ok:true}
  }catch(e){c.channel.destroy();throw e}
 }
 async commitRenewal(){
  const state=this.state(),old=this.link,c=this.prepared
  ensure(old&&c&&state?.phase==='ready'&&c.channel.account===state.account,'凭证尚未核对')
  try{
   const proof=await this.proof(c)
   ensure(this.link===old&&proof===await this.proof(old)&&this.state()?.phase==='ready','账户核对失败，保留原凭证')
   this.db.transaction(()=>{
    this.db.set(this.slot,{...state,proof,rotation:state.rotation===1?2:1})
    this.db.event(Date.now(),this.platform,'credential-replaced')
    this.app.restore(c.channel)
   })
   this.link=c;this.flow=undefined;this.reviews.clear()
   const clean=setTimeout(()=>old.channel.destroy(),60000);clean.unref()
   return {ok:true}
  }catch(e){c.channel.destroy();throw e}finally{this.prepared=undefined}
 }
 async credentials(input:Record<string,string>,restore:boolean){
  const saved=this.state()
  const c=adapters[this.platform](input,this.db,this.wire,this.environment,restore&&saved?.rotation?saved.account:undefined)
  try{
   ensure(!this.link,'平台已连接')
   const old=this.state()
   ensure(restore?old?.account===c.channel.account:!old,'请核对原有绑定')
   if(restore&&old?.rotation)ensure(await this.proof(c)===old.proof,'账户核对失败，禁止加载')
   if(!restore){
    ensure(this.app.valid(this.platform),'软件授权未生效')
    const until=Date.now()+55000
    for(;;){
     try{await c.port.check();break}
     catch(e){
      if(this.platform!=='hyperliquid'||!(e instanceof Error)||e.message!=='钱包没有获得该账户的授权'||Date.now()>=until)throw e
      await new Promise(done=>setTimeout(done,2000))
     }
    }
    this.db.set(this.slot,{account:c.channel.account,phase:'verified'})
    this.db.set('stop/'+this.platform+'/'+this.environment+'/'+c.channel.account,false)
    this.db.set('trial/'+this.platform+'/'+this.environment+'/'+c.channel.account,{phase:'start',ref:crypto.randomUUID()})
   }
   this.link=c
   if(old?.phase==='ready'){
    this.app.restore(c.channel)
    if(!this.restoringUpdate())await this.app.poll(true)
   }else if(old?.phase!=='deleting'){
    this.flow=this.app.begin(c.channel,c.port)
    if(restore)await this.flow.resumeCleanup().catch(()=>this.app.alertTrial(c.channel))
   }
   return {ok:true}
  }catch(e){c.channel.destroy();this.link=undefined;throw e}
 }
 async action(op:string,x:any){
  if(op==='readCaps'||op==='setCaps'){
   const read=()=>this.db.get<number[]>('limits/crypto')??[...defaults.crypto]
   if(op==='setCaps'){
    shape(x,'value before approved')
    this.db.transaction(()=>{
     const before=read()
     ensure(JSON.stringify(before)===JSON.stringify(x.before),'其他窗口已修改限额，请重新核对')
     ensure(Array.isArray(x.value)&&typeof x.approved==='boolean'&&(x.approved||x.value.every((n:number,i:number)=>n<=before[i])),'调高限额需要确认')
     this.db.limits('crypto',x.value)
    })
   }
   return {values:read(),ceilings:ceilings.crypto}
  }
  if(op==='rotation')return this.state()?.rotation??0
  if(op==='commitRenewal')return this.commitRenewal()
  if(op==='cancelRenewal'){this.prepared?.channel.destroy();this.prepared=undefined;return true}
  if(op==='binding')return this.state()?.phase??'none'
  if(op==='forgotten'||op==='unsaved'){
   const state=this.state()
   ensure(state?.phase===(op==='forgotten'?'deleting':'verified'),'无法更改开通记录')
   this.db.set(this.slot,null)
   if(this.link)this.app.cancelTrial(this.link.channel)
   this.link=undefined;this.flow=undefined;return true
  }
  if(['history','manage','halt','resume'].includes(op))return this.app.control({op,value:x})
  const link=this.link
  ensure(link&&this.state()?.account===link.channel.account,'请先开通所选环境')
  if(op==='disable'){
   // Never destroy the only recovery handle while a previously confirmed trial is exposed.
   if(this.flow)await this.flow.resumeCleanup()
   let remaining:unknown=[]
   if(this.state()?.phase==='ready')remaining=await this.app.control({op:'disable',value:link.channel})
   this.db.set(this.slot,{...this.state(),phase:'deleting'})
   this.reviews.clear();return {ok:true,remaining}
  }
  if(op==='preview'||op==='approve'||op==='execute'){
   ensure(this.state()?.phase==='ready'&&this.app.valid(this.platform)&&!this.db.get('halt'),'请检查授权或暂停状态')
   if(op==='preview')return this.preview(x)
   const review=this.reviews.get(x.hash)
   ensure(review&&review.deadline>=Date.now(),'确认卡已过期，请重新核对')
   if(op==='approve'){
    ensure(x.rev===review.intent.version&&x.draft===review.intent.strategy,'草稿已变化')
    await this.app.verifyFor(review.grant)
    ensure(!review.approved,'已经确认，请先核对')
    review.approved=true
    return review.intent
   }
   ensure(review.approved&&digest(review.intent)===digest(x.intent),'意图与本次授权不符')
   this.reviews.delete(x.hash)
   const id=review.grant.strategy
   if(review.exit){
    const {grant:g,exit:e,program:p,intent}=review
    const pos=this.app.owned(g)
    ensure(this.db.getGrant(id).g.hash===g.hash&&!this.db.ended(id)&&pos.qty.eq(e.qty)&&
      e.side===(pos.signed.lt(0)?'sell':'buy'),'持仓数量或方向已变化，请重新确认')
    if(p){
     this.app.scheduler.link(g,{target:id,version:g.version,op:e.op,side:e.side,pct:e.pct,id:intent.strategy,program:p,cursor:{index:0,next:Date.now()}})
     return {state:'scheduled'}
    }
    await this.app.control({op:'manage',value:{strategy:id,op:e.op,...(e.op==='reduce'?{value:e.pct+'|'+e.qty+'|'+g.version}:{})}})
    return {state:e.op==='close'?this.app.owned(g).qty.eq(0)?'filled':'recorded':this.app.owned(g).qty.lt(e.qty)?'filled':'recorded'}
   }
   if(review.program){
    const g=review.grant,p=review.program
    if(p.kind==='trailing'){
     const current=this.db.getGrant(g.strategy)
     ensure(!current.stopped&&current.g.hash===g.hash&&!this.db.ended(g.strategy)&&current.g.stop===g.stop,'原持仓已变化')
     this.app.scheduler.attach(g,p,review.note!)
    }else{
     this.db.transaction(()=>{
      // Confirm and schedule are one local transaction. No first trade before both persist.
      this.app.register(g)
      this.app.scheduler.attach(g,p,review.note!)
     })
    }
    return {state:'scheduled'}
   }
   await this.app.control({op:'confirm',value:review.grant})
   try{return await this.app.intent(x.intent)}
   catch(e){
    // A failed preflight has no journal row. Never end a sent or ambiguous order.
    if(!this.db.rows(id).length)this.db.end(id,Date.now())
    throw e
   }
  }
  ensure(this.flow&&this.app.valid(this.platform),'请确认开通步骤和授权状态')
  switch(op){
   case 'check':await this.flow.resumeCleanup();await link.port.check();return {ok:true}
   case 'limits':ensure(x?.length===1&&x[0]?.group==='crypto','请选择数字货币限额');this.db.limits('crypto',x[0].limits);return {ok:true}
   case 'test':{
    ensure(this.db.get('limits/crypto'),'请先保存限额')
    const out=await this.flow.prepare()
    return {...out,ok:!!out.review}
   }
   case 'confirm':{
    await this.flow.confirm(x.hash)
    this.app.attach(link.channel)
    this.db.set(this.slot,{account:link.channel.account,phase:'ready'})
    this.flow=undefined
    if(!this.restoringUpdate())await this.app.poll(true)
    return {ok:true,state:'filled',symbol:'ETH',quantity:'已核对',price:'试单已平仓',done:true}
   }
   default:throw Error('未授权操作')
  }
 }
 private async preview(x:Plan){
  ensure(!x.executionPlatform||x.executionPlatform===this.platform,'与指定平台不符')
  if(x.action==='close'||x.action==='reduce'||x.action==='pause'){
   shape(x,'executionPlatform market draft rev symbol action pct schedule target selection')
   const channel=this.link!.channel,op=x.action,p=x.schedule,pct=x.pct!
   ensure(Number.isFinite(pct)&&pct>0&&(op==='reduce'?pct<100:pct===100)&&(!p||p.kind==='rule'&&p.guardOnly&&p.terms?.length&&p.terms.length<=3)&&
    (op!=='pause'||p),'请检查减仓比例或触发条件')
   const candidates=this.db.active().filter(g=>g.platform===this.platform&&g.environment===this.environment&&g.market===x.market&&g.account===channel.account&&g.symbol===x.symbol&&
     (!x.target||x.target===g.strategy)&&!this.db.getGrant(g.strategy).stopped&&
     (op==='pause'?this.app.scheduler.read(g.strategy):this.app.owned(g).qty.gt(0)))
   ensure(candidates.length,'没有本软件买入的对应持仓，请到平台操作原有资产')
   const options=candidates.map(g=>({id:g.strategy,summary:g.symbol+' · '+g.strategy.slice(-8)+' · '+this.app.owned(g).qty.toFixed()}))
   if(!x.selection&&options.length>1)return {options}
   const g=candidates.find(g=>!x.selection||g.strategy===x.selection)
   ensure(g&&(!p||!this.app.scheduler.guard(g.strategy)),'请选择对应策略，或先处理现有信号')
   const s=await channel.api.snapshot(g),pos=this.app.owned(g),price=number(s.price),lot=number(s.step)
   ensure(s.tradable&&s.at+10000>Date.now()&&s.symbol===g.symbol&&s.account===g.account,'平台或报价已变化')
   const sold=op==='pause'?pos.qty.mul(0):pct===100?pos.qty:pos.qty.mul(pct).div(100).div(lot).floor().mul(lot)
   const left=pos.qty.minus(sold),side=pos.signed.lt(0)?'sell':'buy'
   ensure(op!=='reduce'||left.mul(price).gte(s.minimum),'剩余不足最小金额，请选择全部平仓')
   ensure(op!=='reduce'||sold.mul(price).gte(s.minimum),'减仓金额过小')
   const pnl=pos.qty.gt(0)?price.sub(pos.cost.div(pos.qty)).mul(sold).mul(side==='buy'?1:-1).toFixed(6):'0'
   const exit:Exit={op,pct,qty:pos.qty.toFixed(),side}
   const arm:Arm={arm:p?.kind??op,strategy:x.draft,version:x.rev,symbol:g.symbol}
   const hash=digest({g,arm,p,exit,price:s.price})
   this.reviews.clear()
   this.reviews.set(hash,{grant:g,intent:arm,program:p,exit,deadline:s.at+10000})
   return {options,hash,platform:g.platform,environment:g.environment,symbol:g.symbol,price:s.price,quoteUntil:s.at+10000,
    target:g.strategy,held:exit.qty,left:left.toFixed(),pnl,quantity:sold.toFixed(),summary:op==='pause'?'暂停策略':op==='close'?'全部平仓':'减仓 '+pct+'%',
    note:(p?'触发时按本策略当时持仓计算，最多 '+p.count+' 次。':'')+(op==='reduce'?'减仓后暂停加仓，按剩余数量恢复保护。':'')+'预计盈亏未扣费。'}
  }
  shape(x,'executionPlatform market draft rev symbol action amount leverage stop takeProfit orderType price schedule stopPct takePct')
  const spot=x.market==='spot'
  ensure((spot?x.action==='buy'&&x.leverage===1:(!x.market||x.market==='perp')&&['open_long','open_short'].includes(x.action))&&['market','limit'].includes(x.orderType),'请检查单笔委托市场、方向和杠杆')
  const p=x.schedule
  const arm:Arm={arm:p?.kind??'',strategy:x.draft,version:x.rev,symbol:x.symbol}
  if(p?.kind==='trailing'){
   const channel=this.link!.channel
   const rows=this.db.active().filter(g=>g.kind==='single'&&g.symbol===x.symbol&&g.market===x.market&&g.platform===this.platform&&g.environment===this.environment&&g.account===channel.account&&!this.db.getGrant(g.strategy).stopped)
   ensure(rows.length===1&&rows[0].stop,'移动止损需先有一笔未结束的模拟单')
   const g=rows[0],pos=this.app.owned(g)
   ensure(pos.qty.gt(0)&&!this.app.scheduler.read(g.strategy)&&!this.db.rows(g.strategy).some(o=>o.intent.purpose==='open'&&!['filled','cancelled','expired'].includes(o.response.state)),'请先核对原持仓')
   const s=await channel.api.snapshot(g)
   const hash=digest({g,arm,p})
   const note='移动止损 · '+(p.activation?'激活价 '+p.activation:'立即跟随')+' · 回撤 '+(p.distance??p.trail+'%')+' · 本机跟踪，只收紧，不增加持仓'
   this.reviews.clear()
   this.reviews.set(hash,{grant:g,intent:arm,program:p,note,deadline:s.at+10000})
   return {hash,platform:this.platform,environment:this.environment,symbol:g.symbol,summary:note,quantity:pos.qty.toFixed(),cost:pos.cost.toFixed(),quoteUntil:s.at+10000,stopLevel:g.stop,price:s.price,stop:g.stop,
    loss:pos.qty.mul(number(s.price).sub(g.stop!).abs()).toFixed(),maximum:'失联时不会移动止损，原有保护按确认位置执行。'}
  }
  const capital=number(p?.total??x.amount),side=x.action==='open_short'?'sell':'buy'
  const g:Grant={strategy:x.draft,version:x.rev,hash:'0'.repeat(64),kind:p?.kind??'single',market:spot?'spot':'perp',platform:this.platform,environment:this.environment,
   account:this.link!.channel.account,symbol:x.symbol,side,capital:capital.toFixed(),single:(p?number(p.cap):capital).times(x.leverage).toFixed(),
   leverage:x.leverage,stop:x.stop||undefined,takeProfit:x.takeProfit,orderType:x.orderType,tif:x.orderType==='limit'?'GTC':'IOC',
   deviation:x.orderType==='limit'?'0.1':'0.01',expires:p?.until??Date.now()+86400000,purpose:['open','reduce','protect','cancel']}
  const s=await this.link!.channel.api.snapshot(g)
  const ref=number(x.orderType==='limit'?x.price:s.price)
  const level=(pct:number,direction:number)=>{
   const fraction=number(String(pct)).div(100)
   ensure(fraction.lt(1),'保护比例错误')
   return ref.mul(fraction.mul(direction).add(1)).toDP(16).toFixed()
  }
  if(!g.stop&&x.stopPct!=null)g.stop=level(x.stopPct,side==='buy'?-1:1)
  if(!g.takeProfit&&x.takePct!=null)g.takeProfit=level(x.takePct,side==='buy'?1:-1)
  ensure(spot||g.stop,'合约必须有止损')
  if(!g.stop&&g.takeProfit){
   ensure(spot&&!p,'无止损的止盈限价仅用于单笔现货')
   g.takeProfit=quantize(g.takeProfit,s.tick,true)
  }
  if(g.stop)Object.assign(g,reviewLevels(side,s.tick,g.stop,g.takeProfit))
  if(p&&(p.kind==='dca'||p.kind==='grid')){
   ensure(!spot||g.stop&&side==='buy'&&!p.upperGuard,'现货策略需设置买入方向和止损')
   if(p.kind==='grid'){
    const {lines,q}=lattice(p.low!,p.high!,p.count,p.total,g.leverage,s.step,s.tick,p.geo)
    ensure(lines.every((n,i)=>!i||n.sub(lines[i-1]).gt(n.add(lines[i-1]).times('0.001'))),'格间收益不足以覆盖费用')
    ensure(q.times(lines[0]).gte(s.minimum),'网格单笔金额不足')
    ensure(side==='buy'?lines[0].gt(g.stop!):lines.at(-1)!.lt(g.stop!),'止损须在网格范围之外')
   }else{
    const orders=addLines(s.price,p.count-1,p.step!,p.size,g.leverage,side,s.step,s.tick)
    ensure(orders.every(r=>r.qty.mul(r.price).gte(s.minimum)),'补仓金额低于平台下限')
    ensure(orders.every(r=>side==='buy'?r.price.gt(g.stop!):r.price.lt(g.stop!)),'止损位于补仓区间内，请修改止损')
   }
   if(!spot)g.wholeStop=true
   delete p.local;delete p.resting
   if(spot||g.environment==='live'||p.upperGuard&&g.platform!=='binance'){p.local=true;g.local=true}
   else p.resting=true
   // Source and order policy are bound to this exact reviewed program in the local ledger.
   delete g.orderType;delete g.tif
   if(p.kind==='grid'){
    const {lines,q}=lattice(p.low!,p.high!,p.count,p.total,g.leverage,s.step,s.tick,p.geo)
    const anchor=lines.reduce((best,x,i)=>x.sub(s.price).abs().lt(lines[best].sub(s.price).abs())?i:best,0)
    if(p.upperGuard){
     ensure((g.local||g.platform==='binance')&&g.side==='buy','该平台无法预挂双侧整仓止损，请使用单向网格或本机模拟盘')
     g.upperGuard=quantize(p.upperGuard,s.tick,false)
     ensure(number(g.upperGuard).gt(p.high!)&&number(s.price).lt(g.upperGuard)&&number(s.price).gt(g.stop!),'行情或止损超出中性网格保护范围')
     p.upperGuard=g.upperGuard
    }
    const seed=p.upperGuard?0:side==='buy'?p.count-anchor:anchor
    if(!p.upperGuard)ensure(seed>0,'无法先挂整仓保护，请等行情回到网格区间再开通')
    const initial=q.mul(seed).mul(s.price).mul('1.005')
    ensure(initial.lte(number(g.capital).mul(g.leverage)),'底仓会超出本金，请调整网格')
    g.single=initial.gt(g.single)?initial.toFixed():g.single
   }
  }
  validateGrant(g,Date.now())
  this.app.preflight(g,s.volume)
  const price=x.orderType==='limit'?quantize(number(x.price).toFixed(),s.tick,side==='sell'):
   quantize(number(s.price).mul(side==='buy'?'1.005':'.995').toFixed(),s.tick,side==='buy')
  const qty=g.upperGuard&&p?lattice(p.low!,p.high!,p.count,p.total,g.leverage,s.step,s.tick,p.geo).q.toFixed():number(p?.kind==='grid'?number(p.cap).mul(x.leverage).toFixed():g.single).div(number(price).mul(s.step)).floor().mul(s.step).toFixed()
  const cost=number(qty).mul(price)
  ensure(cost.gte(s.minimum),'金额太小，请提高委托额')
  ensure(number(s.available,true).gte(cost.div(x.leverage)),'余额不足，请减小委托额')
  const dir=side==='buy'?1:-1
  ensure((!g.stop||number(price).sub(g.stop).mul(dir).gt(0))&&(!g.takeProfit||number(g.takeProfit).sub(price).mul(dir).gt(0)),'止损或止盈方向错误')
  const intent:Intent={strategy:g.strategy,version:x.rev,symbol:x.symbol,side,qty,price,level:0,round:0,attempt:0,purpose:'open',orderType:g.orderType,tif:g.tif}
  g.hash=draftDigest(g)
  const hash=digest(p?{g,arm,p}:{g,intent})
  this.reviews.clear()
  const label=p?({grid:g.upperGuard?'中性网格 · 会双向开仓，按净持仓开仓或减仓 · 下止损 '+g.stop+' · 上止损 '+g.upperGuard:'单向网格',dca:'补仓',twap:'分批',recurring:'定投',rule:'自定义开仓',trailing:'移动止损'})[p.kind]:''
  const note=p?label+' · 本金上限 '+p.total+' · 每次最多 '+p.cap+' · '+(p.kind==='grid'?p.count+(g.local?(g.upperGuard?' 格，初始空仓，双向开仓、双向止损':' 格')+'，单笔最高 '+g.single:g.upperGuard?' 格，初始空仓，上下两侧限价挂单':' 格，起始仓位后各档限价挂单，含底仓单次最高 '+g.single):'最多 '+p.count+' 笔')+
   (p.rounds?' · 最多 '+p.rounds+' 轮，止盈后按新价格开始，止损即结束 · 全部轮次本金损失上限 '+number(p.total).mul(p.rounds).toFixed()+'（另计滑点及费用）':'')+
   (p.targetNet?' · 扣手续费和资金费后净盈利达到 '+p.targetNet+' 即平仓结束':'')+
   (p.kind==='twap'?'，本机均分，每 '+p.interval!/60000+' 分钟一笔':'')+
   ' · 截止 '+new Date(g.expires).toLocaleString()+(g.local?' · 由本机按价格触发，睡眠时不执行':p.resting?' · 平台限价，止损按触发时整个仓位执行。睡眠时会成交，补挂和撤余单须等唤醒':' · 仅在软件运行时触发，睡眠时不执行')+(x.stopPct?' · 按确认时行情设固定止损 '+x.stopPct+'%':''):''
  this.reviews.set(hash,{grant:g,intent:p?arm:intent,...(p?{program:p,note}:{}),deadline:s.at+10000})
  const loss=g.stop?number(price).sub(g.stop).abs().times(qty):capital
  const limits=this.db.get<number[]>('limits/crypto')!
  const unit=this.platform==='hyperliquid'?' USDC':' USDT'
  const local=spot&&this.platform==='hyperliquid'
  return {hash,note,localTrigger:!!g.local,platform:g.platform,environment:g.environment,symbol:g.symbol,quantity:qty,price,
   capital:cost.div(x.leverage).toFixed(),reference:s.price,tolerance:x.orderType==='limit'?10:1,quoteUntil:s.at+10000,stopLevel:g.stop,remaining:this.app.demoBudget(cost.div(x.leverage).toFixed(),this.environment)?.remaining??null,
   stop:!g.stop?'没有止损，最多损失全部本金':(local?'本机监控，退出软件、休眠或断网时没有保护，触发价 ':spot?'现货最新成交价触发 ':'平台标记价触发 ')+g.stop,
   loss:(p?'首笔参考 ':'')+loss.toFixed()+unit+'（不含滑点及费用）',cost:cost.toFixed()+unit,summary:g.upperGuard?'中性网格会双向开仓，按净持仓判断开仓和减仓。多仓止损 '+g.stop+'，空仓止损 '+g.upperGuard:spot?'现货买入 '+qty+'，保护数量按实际到账扣费后计算':(side==='buy'?'开多':'开空')+' '+qty+'，'+x.leverage+' 倍逐仓',
   takeProfit:g.takeProfit,warning:cost.gt(limits[0])||x.leverage>limits[3]?'按你的实盘限额会被拒绝':'',maximum:spot?'极端情况下可能损失全部买入本金和费用':'极端情况下可能损失全部逐仓本金和费用'}
 }
}
