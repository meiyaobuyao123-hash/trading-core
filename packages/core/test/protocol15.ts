// Local-only stateful protocol doubles. No fallback to fetch or to an account.
import {randomBytes} from 'node:crypto'
import assert from 'node:assert/strict'
import {Hyperliquid,address} from '../src/trade/adapters/hyperliquid.js'
import {Binance} from '../src/trade/adapters/binance.js'
import {Okx} from '../src/trade/adapters/okx.js'
import {Futu} from '../src/trade/adapters/futu.js'
import {Fund} from '../src/trade/adapters/fund.js'
import type {Context,Wire} from '../src/trade/adapters/transport.js'
import type {Platform,Venue} from '../src/trade/types.js'
import {fixture} from './sim15.js'

// All specimen sizes are whole units. Each service owns its external state,
// including the time before a received order has been reported to the caller.
type Phase='filled'|'partial'|'pending'|'cancelled'|'rejected'
type RecordAtVenue={id:string;no:number;qty:number;fill:number;price:number;kind:'buy'|'exit'|'stop';phase:Phase;at:number}
const reply=(body:unknown,status=200)=>({status,headers:new Headers(),body})
type Harness=ReturnType<typeof fixture>
class Book{
 constructor(readonly f:Harness){}
 next=100
 position=0
 items=new Map<string,RecordAtVenue>()
 delayed=false
 unsupported=0
 sends=0
 newOrder(id:string,qty:number,price:number,kind:RecordAtVenue['kind']){
  this.sends++
  if(this.f.state.miss)throw Error('before acceptance')
  assert(id&&qty>0&&price>0&&!this.items.has(id))
  const stop=kind==='stop'
  const phase:Phase=stop?(this.f.state.reject>0?'rejected':'pending'):this.f.state.partial?'partial':'filled'
  if(phase==='rejected')this.f.state.reject--
  const fill=stop?0:phase==='partial'?qty/2:qty
  this.position+=kind==='buy'?fill:-fill
  const rec={id,no:++this.next,qty,price,kind,fill,phase,at:this.f.host.time()}
  this.items.set(id,rec)
  if(this.f.state.hang&&kind==='buy')throw Error('reply lost')
  return rec
 }
 cancel(id:string){
  const rec=this.items.get(id)
  assert(rec&&['pending','partial'].includes(rec.phase))
  rec.phase='cancelled'
  return rec
 }
 get(id:string){
  const rec=this.items.get(id)
  return rec&&this.delayed&&rec.phase==='partial'?{...rec,fill:0,phase:'pending' as const}:rec
 }
 get all(){return [...this.items.values()]}
 bad():never{this.unsupported++;throw Error('unexpected mock operation')}
}
const mockHL=(book:Book,owner:string,agent:string):Wire=>async r=>{
 const b=JSON.parse(r.body!)
 const u=new URL(r.url)
 assert.equal(u.origin,'https://api.hyperliquid.xyz')
 if(u.pathname==='/info'){
  switch(b.type){
   case 'userRole':return reply({role:'agent',data:{user:owner}})
   case 'extraAgents':return reply([{address:agent,validUntil:book.f.host.time()+12*86400000}])
   case 'clearinghouseState':return reply({withdrawable:'1000'})
   case 'userFees':return reply({userCrossRate:'0.0004'})
   case 'orderStatus':{
    const a=book.get(b.oid)
    return reply(a?{status:'order',order:{order:{oid:a.no,cloid:a.id},status:a.phase==='cancelled'?'canceled':a.phase==='partial'||a.phase==='pending'?'open':a.phase}}:{status:'unknownOid'})
   }
   case 'userFillsByTime':return reply(book.all.filter(a=>book.get(a.id)?.fill).map(a=>({oid:a.no,sz:String(a.fill),px:String(a.price),fee:'0'})))
   default:return book.bad()
  }
 }
 if(u.pathname!=='/exchange'||!b.signature)return book.bad()
 if(book.f.state.limit&&b.action.orders?.[0]?.b)return reply({status:'err',response:'Too many requests'},429)
 if(b.action.type==='updateLeverage'){assert.equal(b.action.isCross,false);return reply({status:'ok'})}
 const ack=(value:unknown)=>reply({status:'ok',response:{data:{statuses:[value]}}})
 if(b.action.type==='cancelByCloid'){
  book.cancel(b.action.cancels[0].cloid)
  return ack('success')
 }
 const o=b.action.orders[0]
 if(o.t.trigger)assert(o.r&&!o.b&&o.t.trigger.tpsl==='sl')
 const a=book.newOrder(o.c,+o.s,+o.p,o.t.trigger?'stop':o.b?'buy':'exit')
 return ack(a.phase==='rejected'?{error:'Invalid trigger price'}:a.fill?{filled:{oid:a.no,totalSz:String(a.fill),avgPx:o.p}}:{resting:{oid:a.no}})
}
const mockBinance=(book:Book):Wire=>async r=>{
 const url=new URL(r.url),path=url.pathname,q=Object.fromEntries(url.searchParams)
 assert(q.signature&&q.timestamp)
 if(path==='/sapi/v1/account/apiRestrictions')return reply({enableReading:true,enableSpotAndMarginTrading:true,enableFutures:true,enableWithdrawals:false,enableInternalTransfer:false,permitsUniversalTransfer:false,enableMargin:false})
 if(path==='/fapi/v1/positionSide/dual')return reply({dualSidePosition:false})
 if(path==='/fapi/v1/multiAssetsMargin')return reply({multiAssetsMargin:false})
 if(['/fapi/v1/openOrders','/fapi/v1/openAlgoOrders','/fapi/v3/positionRisk'].includes(path))return reply([])
 if(path==='/fapi/v1/marginType'){assert.equal(q.marginType,'ISOLATED');return reply({code:200})}
 if(path==='/fapi/v1/leverage')return reply({symbol:q.symbol,leverage:+q.leverage})
 if(path==='/fapi/v1/userTrades'){
  const a=book.all.find(v=>v.no===+q.orderId)
  return reply(a?[{orderId:a.no,id:a.no,qty:String(a.fill),price:String(a.price),commissionAsset:'USDT',commission:'0.0001'}]:[])
 }
 if(path==='/api/v3/order/test')return reply({})
 if(!['/fapi/v1/order','/fapi/v1/algoOrder'].includes(path))return book.bad()
 const algo=path.endsWith('/algoOrder')
 if(algo&&r.method!=='POST'){
  assert.equal(q.symbol,undefined)
  assert.match(q.clientAlgoId,/^ma[0-9a-f]{28}$/)
  assert.equal(book.get(q.clientAlgoId)?.kind,'stop')
 }else assert.equal(q.symbol,'ETHUSDT')
 const id=q.clientAlgoId||q.newClientOrderId||q.origClientOrderId
 if(book.f.state.limit&&q.side==='BUY')return reply({code:-1003,msg:'Too many requests'},429)
 const rec=r.method==='GET'?book.get(id):r.method==='DELETE'?book.cancel(id):
   book.newOrder(id,+q.quantity,+(q.price||q.triggerPrice||10),algo?'stop':q.side==='BUY'?'buy':'exit')
 if(!rec)return reply({code:-2013,msg:'Order does not exist.'},400)
 const status={pending:'NEW',partial:'PARTIALLY_FILLED',filled:'FILLED',cancelled:'CANCELED',rejected:'REJECTED'}[rec.phase]
 const result=reply(algo?{algoId:rec.no,algoStatus:status}:{orderId:rec.no,status,avgPrice:String(rec.fill?rec.price:0),executedQty:String(rec.fill)})
 if(book.f.state.limit)result.headers.set('x-mbx-used-weight-1m','600')
 return result
}
const mockOkx=(book:Book):Wire=>async r=>{
 const url=new URL(r.url),path=url.pathname
 const ok=(data:unknown)=>reply({code:'0',data:[data]})
 if(path==='/api/v5/account/set-leverage')return ok({mgnMode:'isolated',lever:'1'})
 if(path==='/api/v5/account/config')return ok({perm:'read_only,trade',acctLv:'2',posMode:'net_mode'})
 if(path==='/api/v5/account/balance')return ok({totalEq:'1000'})
 if(path==='/api/v5/account/trade-fee')return ok({taker:'-0.0005'})
 if(!path.startsWith('/api/v5/trade/'))return book.bad()
 const b=r.body?JSON.parse(r.body):Object.fromEntries(url.searchParams)
 if(!path.includes('cancel'))assert.equal(b.instId,'ETH-USDT-SWAP')
 const id=b.algoClOrdId||b.clOrdId
 if(r.method==='GET'){
  const a=book.get(id)
  if(!a)return reply({code:'51603',data:[]})
  const state={pending:'live',partial:'partially_filled',cancelled:'canceled',filled:'filled',rejected:'order_failed'}[a.phase]
  return ok({state,...(a.kind==='stop'?{algoId:String(a.no)}:{ordId:String(a.no)}),accFillSz:String(a.fill*10),avgPx:a.fill?String(a.price):''})
 }
 if(path.endsWith('cancel-order')){book.cancel(id);return ok({sCode:'0'})}
 if(path.endsWith('cancel-algos')){
  const t=book.all.find(x=>String(x.no)===b[0].algoId);assert(t)
  book.cancel(t.id);return ok({sCode:'0'})
 }
 if(book.f.state.limit&&b.side==='buy')return reply({code:'50011',data:[]},429)
 const stop=b.ordType==='conditional'
 if(stop)assert(b.reduceOnly&&b.slOrdPx==='-1')
 const a=book.newOrder(id,+b.sz/10,+(b.px||b.slTriggerPx),stop?'stop':b.side==='buy'?'buy':'exit')
 return ok({sCode:a.phase==='rejected'?'51000':'0',...(stop?{algoId:String(a.no)}:{ordId:String(a.no)})})
}
function mockOpenD(book:Book):ConstructorParameters<typeof Futu>[1]{
 let serialNo=0
 return {encrypted:true,plainRefused:true,unlocked:true,live:true,account:'123',market:'US',lot:1,
  instrument:'equity',regular:()=>true,packet:()=>({connID:'11',serialNo:++serialNo}),
  async rpc(code,args){
   const b=args as Record<string,any>
   assert.equal(b.header.accID,'123')
   if(code===2201)return {retType:0,s2c:{orderList:book.all.map(item=>{
    const a=book.get(item.id)!
    return {remark:a.id,code:'A',orderID:a.no,fillQty:a.fill,fillAvgPrice:a.fill?a.price:0,
     orderStatus:{pending:5,partial:10,filled:11,cancelled:14,rejected:21}[a.phase]}
   })}}
   assert.equal(b.packetID.serialNo,serialNo)
   if(code===2205){
    const a=book.all.find(x=>String(x.no)===b.orderID)
    assert(a);book.cancel(a.id)
    return {retType:0}
   }
   if(code!==2202)return book.bad()
   assert.equal(b.code,'A')
   if(book.f.state.limit&&b.trdSide===1)return {retType:-1,retMsg:'request limited'}
   const a=book.newOrder(b.remark,b.qty,b.price,b.orderType===10?'stop':b.trdSide===1?'buy':'exit')
   return a.phase==='rejected'?{retType:-1,errCode:1}:{retType:0,s2c:{orderID:a.no}}
  }}
}
const mockFund=(book:Book):Wire=>async r=>{
 const path=new URL(r.url).pathname
 const data=(x:object)=>reply({code:0,data:x})
 const b=JSON.parse(r.body||'{}')
 if(path==='/openapi/record/trade')return data({agreementRecordId:'fixture'})
 if(path==='/openapi/ai/buy'){
  if(book.f.state.limit)return reply({},429)
  assert.equal(b.extAttr.AgreementRecord,'fixture')
  assert.equal(b.money,'20')
  assert.equal(b.fundCode,'000001')
  if(book.f.state.miss)throw Error('before acceptance')
  const no=++book.next,id='fund-'+no
  const a:RecordAtVenue={id,no,price:10,qty:2,fill:0,kind:'buy',phase:'pending',at:book.f.host.time()}
  book.items.set(id,a);book.sends++
  if(book.f.state.hang)throw Error('reply lost')
  return data({appSheetSerialNo:String(a.no)})
 }
 if(path==='/openapi/order/v2/ai/detail'){
  const a=book.all.find(x=>String(x.no)===b.appSheetSerialNo)
  if(!a)return reply({code:1},404)
  return data({appSheetSerialNo:String(a.no),transactionAccountId:'123',fundCode:'000001',confirmFlag:a.phase==='cancelled'?'1':'0',cancelFlag:a.phase==='cancelled'?'1':'0'})
 }
 return book.bad()
}

export async function withPlatform(platform:Platform, f:Harness){
 const book=new Book(f)
 f.rules.volume='10000000'
 const ctx:Context={
  time:f.host.time, snapshot:f.api.snapshot, position:async()=>String(book.position),
  target:id=>f.broker.db.find(id)!
 }
 let venue:Venue & {destroy?():void}
 switch(platform){
  case 'hyperliquid':{
   const owner='0x'+'b'.repeat(40),bytes=randomBytes(32)
   const a=new Hyperliquid(ctx,owner,bytes,true,{asset:1,symbol:'ETH',szDecimals:3},mockHL(book,owner,address(bytes)))
   await a.verify();venue=a;break
  }
  case 'binance':{
   const a=new Binance(ctx,{live:true,api:'dummy',secret:randomBytes(32),pair:'ETHUSDT',maxWeight:1000,maxOrders:100,grid:'0.01',orderTypes:['STOP_LOSS']},mockBinance(book))
   await a.verify({quantity:'2',price:'10'});venue=a;break
  }
  case 'okx':{
   const a=new Okx(ctx,{live:true,api:'dummy',pass:'fixture',secret:randomBytes(32),symbol:'ETH-USDT-SWAP',ctVal:'0.1',min:'1',lot:'1',lastUse:0,ipBound:true},mockOkx(book))
   await a.verify();venue=a;break
  }
  case 'futu':venue=new Futu(ctx,mockOpenD(book));break
  case 'fund':venue=new Fund(ctx,randomBytes(12),{
   code:'000001',verified:true,account:'123',product:'0101',risk:1,rating:2,available:'2',
   minimum:'1',fee:'0.1',expected:'T+1',kind:'subscribe',mode:'0',amount:'20',hash:f.grant.hash,
   canRedeem:true,expires:f.grant.expires,agreements:['合同','风险揭示','资料概要'].map(title=>({title,agreementUrl:'https://example.org/'}))
  },mockFund(book));break
 }
 f.host.venue=()=>venue
 return {book,venue}
}
