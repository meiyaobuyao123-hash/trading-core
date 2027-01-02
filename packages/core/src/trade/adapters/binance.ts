import {createHmac,createPrivateKey,sign} from 'node:crypto'
import Decimal from 'decimal.js'
import {ensure} from '../../market/metrics.js'
import {initial,resting,number,type Grant,type Order,type Receipt} from '../types.js'
import {AccountUnavailable,BoundVenue,route,quantize,receipt,type Context,type Wire,type Request} from './transport.js'
// An explicit order rejection is different from a missing acknowledgement.
class VenueRejection extends Error {}
const access=[
 'GET /sapi/v1/account/apiRestrictions',
 ...['account','account/commission','myTrades','order','openOrders','exchangeInfo','time','orderList'].map(k=>'GET /api/v3/'+k),
 ...['commissionRate','positionSide/dual','multiAssetsMargin','order','openOrders','algoOrder','openAlgoOrders','time','exchangeInfo','userTrades','income','leverageBracket'].map(k=>'GET /fapi/v1/'+k),
 'GET /fapi/v3/account','GET /fapi/v3/positionRisk',
 'POST /api/v3/order','POST /api/v3/order/test','DELETE /api/v3/order','POST /api/v3/orderList/oco','DELETE /api/v3/orderList',
 'POST /fapi/v1/order','POST /fapi/v1/order/test','DELETE /fapi/v1/order','POST /fapi/v1/algoOrder','DELETE /fapi/v1/algoOrder',
 'POST /fapi/v1/marginType','POST /fapi/v1/leverage'
]
type Params=Record<string,string>
type Config={oco?:boolean;windows?:Record<string,number>;live:boolean;api:string;secret:Buffer;pair:string;grid:string;orderTypes:string[];maxWeight:number;maxOrders:number}
export function signBinance(data:string,c:Pick<Config,'secret'|'live'>){
 if(!c.live)return createHmac('sha256',c.secret).update(data).digest('hex')
 ensure(c.secret.length===32,'签名材料无效')
 const der=Buffer.concat([Buffer.from('302e020100300506032b657004220420','hex'),c.secret])
 try{return sign(null,Buffer.from(data),createPrivateKey({key:der,format:'der',type:'pkcs8'})).toString('base64')}
 finally{der.fill(0)}
}
export function checkBinance(x:any){
 ensure(x?.enableReading===true&&x.enableSpotAndMarginTrading===true&&x.enableFutures===true&&
  x.enableWithdrawals===false&&x.enableInternalTransfer===false&&x.permitsUniversalTransfer===false&&x.enableMargin===false,'请检查交易和资金权限')
}
export class Binance extends BoundVenue{
 private ready=false
 private blockUntil=0
 private slowUntil=0
 constructor(ctx:Context,private c:Config,wire?:Wire){
  super(ctx,wire)
  ensure(/^[A-Z0-9]{2,22}USDT$/.test(c.pair)&&c.maxWeight>0&&c.maxOrders>0)
 }
 executedOrder(symbol:string,orderId:string){return this.request('GET','/fapi/v1/order',{symbol,orderId},undefined,true)}
 async request(method:Request['method'],path:string,params:Params,signal=AbortSignal.timeout(8000),priority=false){
  const now=this.ctx.time()
  ensure(this.blockUntil<=now&&(priority||this.slowUntil<=now),'平台限流')
  const futures=path.startsWith('/fapi/')
  const origin=this.c.live?(futures?'https://fapi.binance.com':'https://api.binance.com'):(futures?'https://demo-fapi.binance.com':'https://demo-api.binance.com')
  const url=route(origin,path,method,access)
  const query=new URLSearchParams({...params,recvWindow:'5000',timestamp:String(now)}).toString()
  const r=await this.wire({method,url:url+'?'+query+'&signature='+encodeURIComponent(signBinance(query,this.c)),headers:{'X-MBX-APIKEY':this.c.api}},signal)
  if((r.status===401||r.status===400)&&[-2014,-2015,-1022].includes(r.body?.code))throw new AccountUnavailable('请检查凭证、权限和地址限制')
  if(r.status===418){this.blockUntil=Infinity;throw Error('账户请求已暂停，请核对平台状态')}
  if(r.status===429){
   const delay=Number(r.headers.get('retry-after')||60)
   this.blockUntil=now+1000*(Number.isFinite(delay)?Math.max(delay,1):60)
   throw Error('平台限流')
  }
  for(const [k,v] of r.headers.entries()){
   const match=/^x-mbx-(used-weight|order-count)-(\d+)([smhd])$/.exec(k.toLowerCase())
   if(!match)continue
   const window=match[2]+match[3],cap=this.c.windows?.[match[1]+'-'+window]??
    (match[1]==='used-weight'&&window==='1m'?this.c.maxWeight:match[1]==='order-count'&&window==='10s'?this.c.maxOrders:undefined)
   if(cap&&+v>=cap*0.5){
    const width=+match[2]*({s:1000,m:60000,h:3600000,d:86400000}[match[3]]!)
    this.slowUntil=Math.max(this.slowUntil,now+width-now%width)
   }
  }
  if(r.status===400&&r.body?.code===-2013&&method==='GET'&&['/api/v3/order','/fapi/v1/order','/fapi/v1/algoOrder','/api/v3/orderList'].includes(path))return null
  if(r.status===400&&path==='/fapi/v1/marginType'&&r.body?.code===-4046)return {}
  if(r.status===400&&method==='POST'&&['/fapi/v1/order','/fapi/v1/algoOrder','/api/v3/order','/api/v3/orderList/oco'].includes(path)&&
    ([-1111,-2019,-2021].includes(r.body?.code)||r.body?.code===-2010&&path.startsWith('/api/v3/')))throw new VenueRejection('平台拒绝委托')
  ensure(r.status===200&&r.body&&!(r.body.code<0),'结果待查询')
  return r.body
 }
 async cancelByReference(id:string){
   ensure(/^ma[a-f0-9]{28}$/.test(id))
   const list=await this.request('GET','/fapi/v1/openAlgoOrders',{symbol:this.c.pair},undefined,true)
   if(list.some((a:any)=>a.clientAlgoId===id))await this.request('DELETE','/fapi/v1/algoOrder',{clientAlgoId:id},undefined,true)
   else await this.request('DELETE','/fapi/v1/order',{symbol:this.c.pair,origClientOrderId:id},undefined,true)
 }
 async verifySpot(sample:{quantity:string;price:string}){
  this.ready=false
  if(this.c.live)checkBinance(await this.request('GET','/sapi/v1/account/apiRestrictions',{}))
  const a=await this.request('GET','/api/v3/account',{})
  ensure(a.canTrade===true&&a.accountType==='SPOT','请检查现货模拟账户')
  await this.request('POST','/api/v3/order/test',{...sample,symbol:this.c.pair,side:'BUY',type:'LIMIT',timeInForce:'GTC'})
  this.ready=true
 }
 async verify(sample:{quantity:string;price:string},perpOnly=false){
  this.ready=false
  if(this.c.live)checkBinance(await this.request('GET','/sapi/v1/account/apiRestrictions',{}))
  const position=await this.request('GET','/fapi/v1/positionSide/dual',{})
  const margin=await this.request('GET','/fapi/v1/multiAssetsMargin',{})
  ensure(position.dualSidePosition===false&&margin.multiAssetsMargin===false,'请先改为单向持仓和单币种保证金')
  number(sample.quantity);number(sample.price)
  await this.request('POST',perpOnly?'/fapi/v1/order/test':'/api/v3/order/test',{symbol:this.c.pair,quantity:sample.quantity,price:sample.price,type:'LIMIT',side:'BUY',timeInForce:'GTC'})
  this.ready=true
 }
 private check(g:Grant){
  ensure(this.ready&&g.platform==='binance'&&(g.symbol===this.c.pair||g.symbol+'USDT'===this.c.pair)&&this.c.live===(g.environment==='live'),'账户未验证')
 }
 async snapshot(g:Grant){
  this.check(g)
  if(g.market==='spot'&&g.stop&&g.takeProfit)ensure(this.c.oco&&this.c.orderTypes.includes('LIMIT_MAKER'),'此交易对不支持止盈止损组合')
  const rules=await super.snapshot(g)
  if(g.environment==='live')ensure(rules.volume&&number(rules.volume).gte(10000000),'成交量不足')
  return rules
 }
 async isolate(g:Grant){
  this.check(g)
  const symbol=this.c.pair
  ensure(g.market==='perp'&&[1,2,3].includes(g.leverage))
  for(const path of ['/fapi/v1/openOrders','/fapi/v1/openAlgoOrders','/fapi/v3/positionRisk']){
   const list=await this.request('GET',path,{symbol})
   ensure(Array.isArray(list)&&(path.includes('Risk')?list.every(x=>new Decimal(x.positionAmt).isZero()):list.length===0),'已有持仓或挂单')
  }
  await this.request('POST','/fapi/v1/marginType',{symbol,marginType:'ISOLATED'})
  const applied=await this.request('POST','/fapi/v1/leverage',{symbol,leverage:String(g.leverage)})
  ensure(applied.symbol===symbol&&Number(applied.leverage)===g.leverage,'杠杆未确认')
 }
 private async withFills(g:Grant,r:Receipt,id:string,signal?:AbortSignal){
  if(!number(r.filled,true).gt(0))return r
  const rows=await this.request('GET',g.market==='spot'?'/api/v3/myTrades':'/fapi/v1/userTrades',{symbol:this.c.pair,orderId:id},signal,true)
  ensure(Array.isArray(rows),'未取得成交明细')
  let fee=new Decimal(0),baseFee=new Decimal(0),filled=new Decimal(0)
  const seen=new Set<string>(),ccys=new Set<string>()
  for(const t of rows){
   if(String(t.orderId)!==id)continue
   ensure(t.id!=null,'成交编号不明')
   if(seen.has(String(t.id)))continue
   seen.add(String(t.id))
   const n=number(t.commission,true)
   filled=filled.add(number(t.qty))
   if(!n.gt(0))continue
   const unit=String(t.commissionAsset)
   ccys.add(unit)
   if(unit==='USDT')fee=fee.plus(n)
   else if(unit===g.symbol&&g.market==='spot'){
    baseFee=baseFee.plus(n);fee=fee.plus(n.mul(number(t.price)))
   }else{
    ensure(this.ctx.feeRate,'手续费需要同平台换算')
    fee=fee.plus(n.mul(number(await this.ctx.feeRate(unit))))
   }
  }
  ensure(filled.eq(r.filled),'成交明细尚未到齐')
  return {...r,fee:fee.toFixed(),...(baseFee.gt(0)?{baseFee:baseFee.toFixed()}:{}),...(ccys.size?{feeCurrency:[...ccys].join('_')}:{} )}
 }
 private async decode(g:Grant,x:any,algo:boolean,signal?:AbortSignal):Promise<Receipt>{
  if(algo&&x.algoStatus==='FINISHED'){
   const id=String(x.actualOrderId)
   ensure(/^[1-9][0-9]*$/.test(id)&&x.algoId!=null,'缺少实际订单号')
   const child=await this.request('GET','/fapi/v1/order',{symbol:this.c.pair,orderId:id},signal,true)
   ensure(String(child.orderId)===id,'成交编号不一致')
   const r=await this.withFills(g,this.parse(child,false),id,signal)
   return {...r,external:String(x.algoId),childId:id}
  }
  const r=this.parse(x,algo)
  return this.withFills(g,r,String(r.external),signal)
 }
 private parse(x:any,algo:boolean):Receipt{
  const state=algo?x.algoStatus:x.status,id=algo?x.algoId:x.orderId
  if(algo&&['NEW','TRIGGERING','TRIGGERED'].includes(state))return receipt('pending',id,'0','0')
  const qty=number(x.executedQty??'0',true)
  const avg=qty.gt(0)?(x.avgPrice??number(x.cummulativeQuoteQty).div(qty).toDP(18).toFixed()):'0'
  const map={NEW:'pending',PARTIALLY_FILLED:'partial',FILLED:'filled',CANCELED:'cancelled',EXPIRED:'expired',REJECTED:'rejected'} as const
  ensure(Object.hasOwn(map,state),'订单状态不明')
  return receipt(map[state as keyof typeof map],id,qty.toFixed(),avg)
 }
 private async oco(g:Grant,id:string,signal?:AbortSignal):Promise<Receipt|null>{
  const list=await this.request('GET','/api/v3/orderList',{origClientOrderId:id},signal,true)
  if(!list)return null
  ensure(list.listClientOrderId===id&&list.symbol===this.c.pair&&list.contingencyType==='OCO'&&list.orders?.length===2,'组合单待确认')
  const legs=await Promise.all([id+'a',id+'b'].map(async child=>{
   const x=await this.request('GET','/api/v3/order',{symbol:this.c.pair,origClientOrderId:child},signal,true)
   ensure(x&&x.clientOrderId===child&&x.orderListId===list.orderListId&&x.side==='SELL'&&list.orders.some((v:any)=>v.orderId===x.orderId&&v.clientOrderId===child),'组合子单不匹配')
   return this.decode(g,x,false,signal)
  }))
  const done=legs.filter(v=>number(v.filled,true).gt(0))
  ensure(done.length<=1,'组合单需要核对')
  if(done.length){
   const leg=done[0]
   return {...leg,external:String(list.orderListId),childId:leg.external}
  }
  if(legs.every(v=>['cancelled','expired','rejected'].includes(v.state)))return receipt('cancelled',list.orderListId,'0','0')
  ensure(legs[1].state==='pending','组合止损状态待核对')
  return receipt('pending',list.orderListId,'0','0')
 }
 async lookup(g:Grant,row:Order){
  this.check(g)
  const target=row.intent.purpose==='cancel'?this.target(g,row):row
  if(g.market==='spot'&&g.takeProfit&&target.intent.purpose==='protect'){
   const res=await this.oco(g,target.id)
   return target===row?res:initial(res?.state==='cancelled'?'cancelled':'unknown')
  }
  const algo=g.market==='perp'&&target.intent.purpose==='protect'
  const params:Params=algo?{clientAlgoId:target.id}:{symbol:this.c.pair,origClientOrderId:target.id}
  const x=await this.request('GET',g.market==='spot'?'/api/v3/order':algo?'/fapi/v1/algoOrder':'/fapi/v1/order',params,undefined,true)
  if(!x)return null
  if(algo&&g.wholeStop&&x.algoStatus==='NEW')ensure(x.closePosition===true&&x.side===target.intent.side.toUpperCase()&&number(String(x.triggerPrice)).eq(target.intent.price),'未确认平台整仓保护')
  const out=await this.decode(g,x,algo)
  return target===row?out:initial(out.state==='cancelled'?'cancelled':'unknown')
 }
 async place(g:Grant,row:Order,signal:AbortSignal){
  try{return await this.deliver(g,row,signal)}
  catch(e){if(e instanceof VenueRejection)return initial('rejected');throw e}
 }
 private async deliver(g:Grant,row:Order,signal:AbortSignal){
  this.check(g)
  const i=row.intent,perp=g.market==='perp',symbol=this.c.pair,base=perp?'/fapi/v1/order':'/api/v3/order'
  if(i.purpose==='open'&&['grid','dca'].includes(g.kind)&&g.market==='perp')ensure(g.wholeStop,'旧网格或补仓请核对并重新创建')
  if(i.purpose==='cancel'){
   const t=this.target(g,row),algo=perp&&t.intent.purpose==='protect'
   if(!perp&&g.takeProfit&&t.intent.purpose==='protect'){
    const r=await this.request('DELETE','/api/v3/orderList',{symbol,listClientOrderId:t.id},signal,true)
    ensure(r.listOrderStatus==='ALL_DONE','组合撤单未确认')
    return initial('cancelled')
   }
   const r=await this.request('DELETE',algo?'/fapi/v1/algoOrder':base,algo?{clientAlgoId:t.id}:{symbol,origClientOrderId:t.id},signal,true)
   ensure(r.status==='CANCELED'||r.algoStatus==='CANCELED'||algo&&String(r.code)==='200','撤单未确认')
   return initial('cancelled')
  }
  const args:Params={symbol,side:i.side.toUpperCase(),quantity:i.qty}
  if(perp&&i.purpose!=='open')args.reduceOnly='true'
  if(i.purpose==='protect'&&perp){
   const x=await this.request('POST','/fapi/v1/algoOrder',{...(g.wholeStop?{symbol,side:args.side,closePosition:'true'}:args),clientAlgoId:row.id,algoType:'CONDITIONAL',type:'STOP_MARKET',workingType:'MARK_PRICE',triggerPrice:i.price},signal,true)
   if(g.wholeStop&&x.algoStatus==='NEW')ensure(x.closePosition===true&&x.side===i.side.toUpperCase()&&number(String(x.triggerPrice)).eq(i.price),'未确认平台整仓保护')
   return this.parse(x,true)
  }
  args.newClientOrderId=row.id
  if(i.purpose==='protect'){
   if(g.takeProfit){
    const limit=!this.c.orderTypes.includes('STOP_LOSS')
    const legs:Params={symbol,side:'SELL',quantity:i.qty,listClientOrderId:row.id,aboveType:'LIMIT_MAKER',abovePrice:g.takeProfit,
     aboveClientOrderId:row.id+'a',belowClientOrderId:row.id+'b',belowType:limit?'STOP_LOSS_LIMIT':'STOP_LOSS',belowStopPrice:i.price}
    if(limit){legs.belowPrice=quantize(number(i.price).mul('0.98').toFixed(),this.c.grid);legs.belowTimeInForce='GTC'}
    await this.request('POST','/api/v3/orderList/oco',legs,signal,true)
    const list=await this.oco(g,row.id,signal)
    ensure(list,'组合单需核对')
    return list
   }
   args.stopPrice=i.price
   if(this.c.orderTypes.includes('STOP_LOSS'))args.type='STOP_LOSS'
   else{
    ensure(this.c.orderTypes.includes('STOP_LOSS_LIMIT'),'平台不支持现货保护')
    args.type='STOP_LOSS_LIMIT';args.timeInForce='GTC'
    args.price=quantize(number(i.price).mul('0.98').toFixed(),this.c.grid)
   }
  }else if(i.purpose==='reduce'&&!resting(g,i))args.type='MARKET'
  else Object.assign(args,{type:'LIMIT',timeInForce:resting(g,i)?'GTC':'IOC',price:i.price})
  const r=await this.request('POST',base,{...args,newOrderRespType:'RESULT'},signal,i.purpose!=='open')
  return this.decode(g,r,false,signal)
 }
 destroy(){this.c.secret.fill(0);this.c.api='';this.ready=false}
}
