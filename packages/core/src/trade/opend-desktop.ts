import {compile,type Program} from '../strategy/program.js'
import {createHash,randomUUID} from 'node:crypto'
import {ensure} from '../market/metrics.js'
import {localDemoOpenD, type OrderStream} from './adapters/opend-orders.js'
import {Futu,stockPreview} from './adapters/futu.js'
import {quantize} from './adapters/transport.js'
import {number,shape,type Grant,type Intent,type Venue,type Rules} from './types.js'
import {draftDigest,Session,type Channel} from './session.js'
import type {TrialPort} from './activation.js'
import type {Ledger} from './ledger.js'
type Picked={port:number,ref:string,environment:'demo'|'live',market:'HK'|'US'}

const checkCode=(x:string,m:string)=>ensure(typeof x==='string'&&(m==='US'?/^[A-Z][A-Z0-9]{0,10}$/:/^\d{5}$/).test(x),'请填写本市场股票代码')
const identity=(p:Picked)=>({platform:'futu' as const,environment:p.environment,account:createHash('sha256').update('opend/'+p.ref).digest('hex').slice(0,32)})
const signal=()=>AbortSignal.timeout(7000)
async function open(port:number){
 ensure(Number.isSafeInteger(port)&&port>=1024&&port<65536,'端口不对')
 try{return await localDemoOpenD(port,signal())}catch{throw Error(port===11111?'没有找到 OpenD，请先打开':'端口不对')}
}
class StockLink{
 private stream?:OrderStream
 private connecting?:Promise<OrderStream>
 private ended=false

 private header?:ReturnType<OrderStream['select']>
 readonly channel:Channel
 constructor(readonly p:Picked,private db:Ledger){
  const api:Venue={snapshot:g=>this.snapshot(g),position:async g=>String((await this.inspect(g)).qty),
   lookup:async(g,r)=> (await this.api(g)).lookup(g,r),
   place:async(g,r,s)=> (await this.api(g)).place(g,r,s)}
  this.channel={...identity(p),api,destroy:()=>{this.ended=true;this.stream?.close()}}
 }
 async connect(){
  ensure(!this.ended)
  if(this.stream?.connected)return this.stream
  if(!this.connecting)this.connecting=(async()=>{
   const d=await open(this.p.port)
   try{
    const list=await d.list()
    ensure(!this.ended&&list.some(a=>a.ref===this.p.ref&&a.market===this.p.market&&a.environment===this.p.environment),'账户已变化，请核对')
    this.header=d.select(this.p.ref,this.p.environment)
    this.stream=d;return d
   }catch(e){d.close();throw e}
  })().finally(()=>{this.connecting=undefined})
  return this.connecting
 }
 async quote(code:string){
  checkCode(code,this.p.market)
  const q=await (await this.connect()).inspect(code)
  ensure([3,4].includes(q.type)&&q.price>0&&q.qty>=0&&q.canSell>=0,'只支持正股和基金，不能做空')
  return q
 }
 private inspect(g:Grant){
  ensure(g.account===this.channel.account&&g.platform==='futu'&&g.environment===this.p.environment&&g.market===this.p.market&&g.symbol.startsWith(this.p.market+'.'))
  return this.quote(g.symbol.slice(3))
 }
 private async snapshot(g:Grant):Promise<Rules>{
  const q=await this.inspect(g),t=Date.now()
  return {...identity(this.p),market:g.market,symbol:g.symbol,price:String(q.price),at:Math.floor(q.at),serverTime:Math.floor(q.at),rulesAt:t,tradable:q.regular,preOpen:q.preOpen,
   tick:String(q.step),step:String(q.lot),minimum:'0',available:String(q.cash),authorized:true}
 }
 private async api(g:Grant){
  const q=await this.inspect(g),s=this.stream!,header=this.header!
  return new Futu({time:Date.now,target:i=>this.db.find(i)!,snapshot:a=>this.snapshot(a),position:async a=>String((await this.inspect(a)).qty)},
   {localStream:s,encrypted:false,plainRefused:false,live:header.trdEnv===1,unlocked:false,account:header.accID,market:this.p.market,
    preOpen:()=>q.preOpen,lot:q.lot,instrument:q.type===3?'equity':'etf',regular:()=>q.regular,packet:()=>s.packet(),rpc:s.rpc.bind(s)})
 }
 trial(code:string):TrialPort{
  const env=this.p.environment,market=this.p.market
  let price=0,qty=0
  return {account:this.channel,check:async()=>{await this.connect()},
   quote:async()=>{
    const q=await this.quote(code)
    ensure(q.regular,'开盘后继续')
    ensure(q.bid>0&&q.at<=Date.now()&&q.at>=Date.now()-10000,'报价过期')
    price=+quantize(number(String(q.bid)).mul('0.8').toFixed(),String(q.step),false)
    ensure(price>0&&price<q.bid)
    qty=q.lot
    const spend=number(String(price)).mul(qty).toFixed()
    return {symbol:market+'.'+code,currency:market==='US'?'USD':'HKD',at:Math.floor(q.at),validUntil:Math.floor(q.at)+10000,balance:String(q.cash),spend,maxLoss:spend}
   },
   run:async(step,ref,q)=>{
    const d=await this.connect(),header=this.header!,remark='mat'+ref.replaceAll('-','').slice(0,24)
    const id='stock-trial/'+this.channel.account
    const inspect=async()=>{
     const r=await d.rpc(2201,{header,refreshCache:true},signal())
     ensure(r.retType===0&&Array.isArray(r.s2c?.orderList),'试单状态待核对')
     const matches=r.s2c.orderList.filter((x:any)=>x.remark===remark)
     ensure(matches.length===1&&matches[0].code===code&&/^\d+$/.test(matches[0].orderID),'试单状态待核对')
     return matches[0]
    }
    if(step==='post'){
     ensure(!this.db.get(id)&&q.validUntil>Date.now()&&q.symbol===market+'.'+code,'请先核对上次试单')
     const now=Date.now(),key='trial-rate/'+this.channel.account
     const times=(this.db.get<number[]>(key)??[]).filter(t=>now-t<30000)
     ensure(times.length<5,'请稍后试单')
     this.db.set(key,[...times,now]);this.db.set(id,{remark,code})
     const r=await d.rpc(2202,{header,packetID:d.packet(),trdSide:1,orderType:1,code,qty,price,remark,timeInForce:0,adjustPrice:false,fillOutsideRTH:false},signal())
     if(r.retType!==0){
      this.db.set(id,null)
      throw Error(env==='live'?'请在 OpenD 中解锁交易，然后点重试':'平台拒绝试单')
     }
    }
    const found=await inspect()
    const cancel=async()=>{const r=await d.rpc(2205,{header,packetID:d.packet(),orderID:found.orderID,modifyOrderOp:2,forAll:false},signal());ensure(r.retType===0,'请在平台核对试单')}
    if(step==='cancel')await cancel()
    else if(found.orderStatus===10)await cancel()
    const done=step==='cancel'||step==='cancelled'
    const row=done?await inspect():found
    ensure(!row.fillQty&&(done?row.orderStatus===15:row.orderStatus===5),'请在平台核对试单')
    if(step==='cancelled')this.db.set(id,null)
    return {step,id:row.orderID,state:done?'cancelled':'resting',qty:'0'}
   }}
 }
}
class MarketDesk{
 private pending?:{picked:Picked;code:string;limits:number[];nonce:string;spend:string;until:number}
 private preview?:{grant:Grant;intent?:Intent;until:number;program?:Program;exit?:number;quantity?:string;nonce:string;draft?:string}
 private link?:StockLink
 private busy=false
 constructor(private session:Session,private db:Ledger,private slot:string){
  const p=this.db.get<Picked>(this.slot)
  if(p){
   const l=new StockLink(p,db)
   this.session.restore(l.channel);this.link=l
  }
 }
 async action(x:any){
  ensure(!this.busy,'正在处理，请稍候')
  this.busy=true
  try{return await this.run(x)}finally{this.busy=false}
 }
 private async run(x:any){
  const l=this.link
  if(x.step==='state')return l?{connected:true,market:l.p.market,environment:l.p.environment}:{connected:false}
  if(x.step==='disable'&&l){
   ensure(!this.db.active().some(g=>g.account===l.channel.account),'请先处理持仓和挂单')
   await this.session.control({op:'disable',value:identity(l.p)})
   this.db.set(this.slot,null);this.link=undefined;this.preview=undefined
   return {connected:false}
  }
  ensure(this.session.valid('futu'),'授权未生效')
  if(!l){
   if(x.step==='list'){
    const d=await open(x.port)
    try{return {accounts:await d.list()}}finally{d.close()}
   }
   if(x.step==='select'){
    shape(x,'step port ref environment market code limits')
    const {port,ref,environment,market,limits,code}=x
    ensure(['demo','live'].includes(environment)&&['US','HK'].includes(market)&&/^[a-f0-9]{24}$/.test(ref))
    const p={port,ref,environment,market}
    const link=new StockLink(p,this.db)
    try{
     const q=await link.trial(code).quote(),nonce=randomUUID()
     ensure(Array.isArray(limits)&&limits.length===5&&number(q.spend).lte(limits[0]),'一手试单超过限额')
     this.pending={picked:p,code,limits,nonce,spend:q.spend,until:q.validUntil}
     return {trial:q,nonce}
    }finally{link.channel.destroy()}
   }
   const a=this.pending
   ensure(x.step==='trial'&&a&&a.nonce===x.nonce&&x.approved===true&&a.until>Date.now(),'请重新确认试单')
   this.pending=undefined
   const link=new StockLink(a.picked,this.db),c=identity(a.picked)
   const k='futu/'+c.environment+'/'+c.account
   try{
    this.db.limits(a.picked.market,a.limits)
    this.db.set('stop/'+k,false)
    this.db.set('trial/'+k,{phase:'start',ref:randomUUID()})
    const port=link.trial(a.code),quote=port.quote
    port.quote=async()=>{const q=await quote();ensure(q.spend===a.spend,'试单报价变化，请重新确认');return q}
    const flow=this.session.begin(link.channel,port)
    const result=await flow.prepare()
    ensure(result.done,result.message||'开通失败')
    this.session.attach(c)
    this.db.set(this.slot,a.picked);this.link=link
    return {connected:true,market:a.picked.market,environment:c.environment}
   }catch(e){this.session.cancelTrial(link.channel);throw e}
  }
  if(x.step==='preview'){
   shape(x,'step code qty stop price schedule amount stopPct closePct draft')
   const draft=x.draft
   if(draft!=null)ensure(typeof draft==='string'&&/^[a-zA-Z0-9-]{1,64}\/[1-9]\d{0,8}$/.test(draft)&&!this.db.get('stock-draft/'+draft),'这份草稿已经使用或不再有效')
   const q=await l.quote(x.code)
   if(x.schedule)ensure(x.schedule.symbol===l.p.market+'.'+x.code&&x.schedule.market===(l.p.market==='HK'?'hk_stock':'us_stock'),'请核对策略市场')
   ensure(q.regular&&q.at>=Date.now()-10000&&q.at<=Date.now(),'开盘后继续')
   const symbol=l.p.market+'.'+x.code
   const p=x.schedule?.kind==='recurring'||x.schedule?.kind==='trailing'?compile(x.schedule.kind,x.schedule,Date.now()):undefined
   ensure(!x.schedule||p,'请核对股票策略')
   if(p?.kind==='trailing'||x.closePct!=null){
    const rows=this.db.active().filter(g=>g.platform==='futu'&&g.account===l.channel.account&&g.symbol===symbol)
    ensure(rows.length===1,'请到富途操作原有资产，只能管理本软件的持仓')
    const grant=rows[0],qty=this.session.owned(grant).qty
    ensure(qty.gt(0)&&qty.eq(q.qty)&&!this.db.getGrant(grant.strategy).stopped,'请核对当前持仓')
    ensure(!p||(!this.session.scheduler.read(grant.strategy)&&!x.closePct&&!!grant.stop),'请核对原策略和止损')
    ensure(p||q.canSell>=qty.toNumber(),'已有委托占用可卖股数，请先核对')
    const ratio=p?100:Number(x.closePct)
    ensure(ratio>0&&ratio<=100,'请填写减仓百分比')
    const sell=qty.times(ratio).div(100).div(q.lot).floor().times(q.lot)
    ensure(sell.gt(0),'减仓数量不足一手')
    const nonce=randomUUID()
    this.preview={draft,grant,quantity:qty.toFixed(),until:Math.floor(q.at)+10000,program:p,exit:p?undefined:ratio,nonce}
    return {symbol,environment:l.p.environment,nonce,qty:sell.toNumber(),price:q.bid,cost:sell.mul(q.bid).toFixed(2),stop:grant.stop,
      label:p?'移动止损 · 回撤 '+(p.distance??p.trail+'%'):'卖出 '+sell.toFixed()+' 股，剩余 '+qty.minus(sell).toFixed()+' 股',target:grant.strategy}
   }
   ensure(q.qty===0,'已有持仓，请先核对')
   if(x.stopPct!=null){
    ensure(!x.stop&&Number.isFinite(x.stopPct)&&x.stopPct>0&&x.stopPct<100,'请核对保护比例')
    x.stop=quantize(number(x.price||String(q.ask)).times(1-x.stopPct/100).toFixed(),String(q.step),false)
   }
   ensure(x.stop,'请先补充股票止损')
   if(p)x.amount=p.size
   const order=stockPreview({price:x.price||String(q.ask),qty:x.qty,budget:x.amount,lot:q.lot,tick:String(q.step),stop:x.stop})
   ensure(number(order.price).gt(number(x.stop))&&number(order.cost).lte(String(q.cash)),'止损方向错误或资金不足')
   const g:Grant={...identity(l.p),market:l.p.market,symbol:l.p.market+'.'+x.code,strategy:randomUUID(),version:1,hash:'',kind:p?.kind??'single',side:'buy',deviation:'0.01',
    stop:x.stop,leverage:1,orderType:'limit',tif:'GTC',purpose:['open','cancel','protect','reduce'],capital:p?.total??order.cost,single:p?.cap??order.cost,expires:p?.until??Date.now()+86400000}
   g.hash=draftDigest(g)
   const intent:Intent={strategy:g.strategy,symbol:g.symbol,version:1,side:g.side,price:order.price,qty:String(order.qty),level:0,round:0,attempt:0,purpose:'open',orderType:'limit',tif:'GTC'}
   this.preview={draft,grant:g,intent,until:Math.floor(q.at)+10000,program:p,nonce:g.hash}
   return {...order,...(p?{label:'定投 '+p.count+' 次，每次 '+p.size+'，不足一手跳过，最多投入 '+p.total}:{}),stop:g.stop,nonce:g.hash,symbol:g.symbol,environment:g.environment}
  }
  const r=this.preview
  ensure(x.step==='buy'&&x.approved===true&&r&&r.nonce===x.nonce&&r.until>Date.now(),'请重新确认')
  this.preview=undefined
  await this.session.verifyFor(r.grant)
  const id=r.grant.strategy
  if(r.draft){
   ensure(!this.db.get('stock-draft/'+r.draft),'请先核对已有委托')
   this.db.set('stock-draft/'+r.draft,id)
  }
  if(r.quantity){
   ensure(this.session.owned(r.grant).qty.eq(r.quantity)&&this.db.getGrant(id).g.hash===r.grant.hash,'原持仓已变化')
   if(r.exit){
    await this.session.control({op:'manage',value:{strategy:id,op:r.exit===100?'close':'reduce',...(r.exit===100?{}:{value:r.exit+'|'+r.quantity+'|'+r.grant.version})}})
    return {result:{state:this.session.owned(r.grant).qty.lt(r.quantity)?'filled':'pending'}}
   }
  }
  const plan=r.program
  if(plan){
   this.db.transaction(()=>{
    if(!r.quantity)this.session.register(r.grant)
    this.session.scheduler.attach(r.grant,plan,r.quantity?'富途移动止损':'富途整手定投')
   })
   return {result:{state:'scheduled'}}
  }
  this.session.register(r.grant)
  try{return {result:await this.session.intent(r.intent!)}}catch(e){
   if(!this.db.rows(r.grant.strategy).length)this.db.end(r.grant.strategy,Date.now())
   throw e
  }
 }
}

// Independent activation, limits and pending confirmations for each market.
// Keep the legacy slot exactly where it was for existing installations.
export class OpenDDesktop{
 private desks:Record<'US'|'HK',MarketDesk>
 private selected:'US'|'HK'
 constructor(session:Session,db:Ledger){
  const previous=db.get<Picked>('stock-bound')?.market
  this.selected=previous??db.get<'US'|'HK'>('stock-original-market')??'US'
  if(previous&&!db.get('stock-original-market'))db.set('stock-original-market',previous)
  this.desks={US:new MarketDesk(session,db,this.selected==='US'?'stock-bound':'stock-US'),
              HK:new MarketDesk(session,db,this.selected==='HK'?'stock-bound':'stock-HK')}
 }
 async action(input:any){
  if(input.step==='state'){
   const states=await Promise.all([this.desks.US.action({step:'state'}),this.desks.HK.action({step:'state'})]) as any[]
   const markets=states.filter(s=>s.connected)
   return {...(input.market?states[input.market==='HK'?1:0]:markets[0]??states[0]),markets}
  }
  const {market=this.selected,...x}=input
  ensure(market==='US'||market==='HK','请核对股票市场')
  if(input.step==='select')this.selected=market
  return this.desks[market as 'US'|'HK'].action(input.step==='select'?input:x)
 }
}
