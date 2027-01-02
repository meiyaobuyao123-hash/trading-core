import D from 'decimal.js'
import {ensure} from '../../market/metrics.js'
import {quantize,receipt,type Context} from './transport.js'
import {initial,number,type Grant,type Order,type Venue,type Receipt} from '../types.js'
export function stockPreview(p:{price:string;qty?:number;budget?:string;lot:number;tick:string;ask?:string;stop?:string;target?:string;mark?:string;side?:'buy'|'sell'}){
 ensure(Number.isSafeInteger(p.lot)&&p.lot>0)
 const price=number(quantize(p.ask?number(p.ask).mul('1.005').toFixed():p.price,p.tick,p.side==='sell'))
 const minimum=price.mul(p.lot)
 const qty=p.budget?number(p.budget).div(minimum).floor().mul(p.lot).toNumber():p.qty
 ensure(qty&&qty>=p.lot&&Number.isSafeInteger(qty)&&qty%p.lot===0,'不足一手或股数错误')
 const cost=price.mul(qty)
 return {price:price.toFixed(),qty,minimum:minimum.toFixed(2),cost:cost.toFixed(2),
  loss:p.stop?price.sub(number(p.stop).mul('0.995')).mul(qty).toFixed(2):undefined,
  profit:p.target?number(p.target).sub(price).mul(qty).toFixed(2):undefined,
  distance:p.mark?price.div(number(p.mark)).sub(1).mul(100).toFixed(2):undefined}
}
// Trd_Common.OrderStatus. Never infer a fill from a successful RPC.
export function orderPhase(status:number,age:number,filled:number):Receipt['state']{
 if(!Number.isSafeInteger(status))return 'unknown'
 if([0,1,2].includes(status))return age>=0&&age<=10000?'pending':'unknown'
 if([12,13].includes(status))return filled>0?'partial':'pending'
 const phases:Record<number,Receipt['state']>={3:'rejected',5:'pending',10:'partial',11:'filled',14:'cancelled',15:'cancelled',21:'rejected',22:'expired',23:'expired'}
 return phases[status]??'unknown'
}
import {verifiedLocalDemo,type OrderStream} from './opend-orders.js'
export type OpenD={
 localStream?:OrderStream;
 encrypted:boolean;plainRefused:boolean;unlocked:boolean;live:boolean;account:string;market:'HK'|'US';lot:number;
 instrument:'equity'|'etf';regular():boolean;preOpen?():boolean;packet():{connID:string;serialNo:number}
 rpc(code:2202|2205|2201,request:object,signal:AbortSignal):Promise<{retType:number;s2c?:any;errCode?:number;retMsg?:string}>
}
export class FillReversed extends Error{}
export class Futu implements Venue{
 private header
 constructor(private ctx:Context,private d:OpenD){
  if(d.localStream){
   ensure(!d.encrypted&&verifiedLocalDemo(d.localStream)&&(!d.live||d.localStream.allows(1,d.account,d.market==='HK'?1:2)),'请确认 OpenD 只在本机监听、连接未加密，且选定账户有相应市场权限')
   const stream=d.localStream
   this.d={...d,packet:()=>stream.packet(),rpc:stream.rpc.bind(stream)}
  }else ensure(d.encrypted&&(!d.live||d.plainRefused),'未能确认加密连接')
  ensure(['equity','etf'].includes(d.instrument)&&/^\d+$/.test(d.account)&&Number.isSafeInteger(d.lot)&&d.lot>0)
  this.header={trdEnv:d.live?1:0,accID:d.account,trdMarket:d.market==='HK'?1:2}
 }
 private check(g:Grant){
  ensure(g.platform==='futu'&&g.market===this.d.market&&g.environment===(this.d.live?'live':'demo')&&g.symbol.startsWith(this.d.market+'.'),'账户与市场不符')
  ensure(this.d.localStream?verifiedLocalDemo(this.d.localStream)&&(!this.d.live||this.d.localStream.allows(1,this.d.account,this.d.market==='HK'?1:2)):this.d.encrypted&&(!this.d.live||this.d.plainRefused),'加密连接异常')
 }
 async snapshot(g:Grant){
  this.check(g)
  const p=await this.ctx.snapshot(g)
  return {...p,tradable:p.tradable&&this.d.regular(),authorized:p.authorized&&(!this.d.live||!!this.d.localStream||this.d.unlocked)}
 }
 position(g:Grant){this.check(g);return this.ctx.position(g)}
 async lookup(g:Grant,row:Order):Promise<Receipt|null>{
  this.check(g)
  const r=await this.d.rpc(2201,{header:this.header,refreshCache:true},AbortSignal.timeout(8000))
  ensure(r.retType===0&&Array.isArray(r.s2c?.orderList),'订单核对失败')
  const list=r.s2c.orderList.filter((x:any)=>x.remark===(row.intent.target||row.id))
  if(!list.length)return null
  ensure(list.length===1,'订单备注重复')
  const x=list[0]
  ensure(x.code===g.symbol.split('.')[1]&&/^\d+$/.test(String(x.orderID)),'委托不匹配')
  const qty=x.fillQty??0
  const phase=orderPhase(x.orderStatus,this.ctx.time()-row.stamp,qty)
  if(x.orderStatus===24)throw new FillReversed('成交已被取消，请立即核对实际持仓')
  if(row.intent.purpose==='cancel')return initial(phase==='cancelled'||phase==='expired'?'cancelled':phase==='pending'||phase==='partial'?'pending':'unknown')
  if(phase==='unknown')return null
  ensure(number(String(qty),true).lte(row.intent.qty)&&(!qty||number(String(x.fillAvgPrice)).gt(0)), '成交数量或均价不符')
  return receipt(phase,String(x.orderID),String(qty),String(x.fillAvgPrice??0))
 }
 async place(g:Grant,row:Order,signal:AbortSignal):Promise<Receipt>{
  this.check(g)
  const i=row.intent
  if(this.d.live&&!this.d.localStream&&!this.d.unlocked)return {...initial('rejected'),reason:'auth' as const}
  const base={packetID:this.d.packet(),header:this.header}
  if(i.purpose==='cancel'){
   const t=this.ctx.target(i.target!)
   ensure(t.id===i.target&&t.intent.strategy===g.strategy&&t.response.external&&/^\d+$/.test(t.response.external))
   const r=await this.d.rpc(2205,{...base,orderID:t.response.external,modifyOrderOp:2,forAll:false},signal)
   ensure(r.retType===0,'请在平台确认委托状态')
  }else{
   ensure((this.d.regular()||i.purpose==='protect'&&this.d.live&&this.d.preOpen?.())&&number(i.qty).mod(this.d.lot).eq(0),'非盘中或数量不符合整手要求')
   const sl=i.purpose==='protect'
   ensure(!sl||this.d.live,'模拟账户使用本机保护')
   const submit=(timeInForce:number,retry=false)=>this.d.rpc(2202,{...base,...(retry?{packetID:this.d.packet()}:{}),trdSide:i.side==='buy'?1:2,code:g.symbol.split('.')[1],qty:+i.qty,
    orderType:sl?10:1,price:+i.price,...(sl?{auxPrice:+i.price}:{}),timeInForce,
    adjustPrice:true,adjustSideAndLimit:i.side==='buy'?-0.01:0.01,remark:row.id,fillOutsideRTH:false},signal)
   let r=await submit(sl?1:0)
   // Retry with DAY only after an explicit unsupported TIF. No retry on timeout or lock.
   if(sl&&r.retType!==0&&/((GTC|撤单前有效|有效期).{0,20}(不支持|not supported)|不支持.{0,10}撤单前有效)/i.test(String(r.retMsg))){
    r=await submit(0,true)
   }
   if(r.retType!==0)return {...initial('rejected'),reason:this.d.live?'auth':'rule'}
  }
  return await this.lookup(g,row)??initial('unknown')
 }
}
