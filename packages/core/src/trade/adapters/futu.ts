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
type OpenD={
 encrypted:boolean;plainRefused:boolean;unlocked:boolean;live:boolean;account:string;market:'HK'|'US';lot:number;
 instrument:'equity'|'etf';regular():boolean;packet():{connID:string;serialNo:number}
 rpc(code:2202|2205|2201,request:object,signal:AbortSignal):Promise<{retType:number;s2c?:any;errCode?:number}>
}
export class Futu implements Venue{
 private header
 constructor(private ctx:Context,private d:OpenD){
  ensure(d.encrypted&&(!d.live||d.plainRefused),'未能确认加密连接')
  ensure(['equity','etf'].includes(d.instrument)&&/^\d+$/.test(d.account)&&Number.isSafeInteger(d.lot)&&d.lot>0)
  this.header={trdEnv:d.live?1:0,accID:d.account,trdMarket:d.market==='HK'?1:2}
 }
 private check(g:Grant){
  ensure(g.platform==='futu'&&g.market===this.d.market&&g.environment===(this.d.live?'live':'demo')&&g.symbol.startsWith(this.d.market+'.'),'账户与市场不符')
  ensure(this.d.encrypted&&(!this.d.live||this.d.plainRefused),'加密连接异常')
 }
 async snapshot(g:Grant){
  this.check(g)
  const p=await this.ctx.snapshot(g)
  return {...p,tradable:p.tradable&&this.d.regular(),authorized:p.authorized&&(!this.d.live||this.d.unlocked)}
 }
 position(g:Grant){this.check(g);return this.ctx.position(g)}
 async lookup(g:Grant,row:Order):Promise<Receipt|null>{
  this.check(g)
  const r=await this.d.rpc(2201,{header:this.header,refreshCache:true},AbortSignal.timeout(8000))
  ensure(r.retType===0&&Array.isArray(r.s2c?.orderList),'订单核对失败')
  const list=r.s2c.orderList.filter((x:any)=>x.remark===(row.intent.target||row.id))
  if(!list.length)return null
  ensure(list.length===1,'订单备注重复')
  const x=list[0],map:Record<number,Receipt['state']>={3:'rejected',5:'pending',10:'partial',11:'filled',14:'cancelled',15:'cancelled',21:'rejected'}
  ensure(x.code===g.symbol.split('.')[1]&&map[x.orderStatus],'委托状态待核对')
  if(row.intent.purpose==='cancel')return initial(map[x.orderStatus]==='cancelled'?'cancelled':'unknown')
  return receipt(map[x.orderStatus],String(x.orderID),String(x.fillQty??0),String(x.fillAvgPrice??0))
 }
 async place(g:Grant,row:Order,signal:AbortSignal){
  this.check(g)
  const i=row.intent
  if(this.d.live&&!this.d.unlocked)return {...initial('rejected'),reason:'auth' as const}
  const base={packetID:this.d.packet(),header:this.header}
  if(i.purpose==='cancel'){
   const t=this.ctx.target(i.target!)
   ensure(t.id===i.target&&t.intent.strategy===g.strategy&&t.response.external&&/^\d+$/.test(t.response.external))
   const r=await this.d.rpc(2205,{...base,orderID:t.response.external,modifyOrderOp:2},signal)
   ensure(r.retType===0,'请在平台确认委托状态')
  }else{
   ensure(this.d.regular()&&number(i.qty).mod(this.d.lot).eq(0),'非盘中或数量不符合整手要求')
   const sl=i.purpose==='protect'
   ensure(!sl||this.d.live,'模拟账户使用本机保护')
   const r=await this.d.rpc(2202,{...base,trdSide:i.side==='buy'?1:2,code:g.symbol.split('.')[1],qty:+i.qty,
    orderType:sl?10:1,price:+i.price,...(sl?{auxPrice:+i.price}:{}),timeInForce:sl?1:0,
    adjustPrice:true,adjustSideAndLimit:i.side==='buy'?-0.01:0.01,remark:row.id,fillOutsideRTH:false},signal)
   if(r.retType!==0)return initial('rejected')
  }
  return await this.lookup(g,row)??initial('unknown')
 }
}
