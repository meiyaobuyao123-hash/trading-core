import {createHmac,createPrivateKey,sign} from 'node:crypto'
import Decimal from 'decimal.js'
import {ensure} from '../../market/metrics.js'
import {initial,number,type Grant,type Order,type Receipt} from '../types.js'
import {BoundVenue,route,quantize,receipt,type Context,type Wire,type Request} from './transport.js'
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
type Config={live:boolean;api:string;secret:Buffer;pair:string;grid:string;orderTypes:string[];maxWeight:number;maxOrders:number}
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
 private async request(method:Request['method'],path:string,params:Params,signal=AbortSignal.timeout(8000),priority=false){
  const now=this.ctx.time()
  ensure(this.blockUntil<=now&&(priority||this.slowUntil<=now),'平台限流')
  const futures=path.startsWith('/fapi/')
  const origin=this.c.live?(futures?'https://fapi.binance.com':'https://api.binance.com'):(futures?'https://demo-fapi.binance.com':'https://demo-api.binance.com')
  const url=route(origin,path,method,access)
  const query=new URLSearchParams({...params,recvWindow:'5000',timestamp:String(now)}).toString()
  const r=await this.wire({method,url:url+'?'+query+'&signature='+encodeURIComponent(signBinance(query,this.c)),headers:{'X-MBX-APIKEY':this.c.api}},signal)
  if(r.status===418){this.blockUntil=Infinity;throw Error('账户请求已暂停，请核对平台状态')}
  if(r.status===429){
   const delay=Number(r.headers.get('retry-after')||60)
   this.blockUntil=now+1000*(Number.isFinite(delay)?Math.max(delay,1):60)
   throw Error('平台限流')
  }
  for(const [k,v] of r.headers.entries()){
   if((k.startsWith('x-mbx-used-weight')&&+v>=this.c.maxWeight*0.6)||(k.startsWith('x-mbx-order-count')&&+v>=this.c.maxOrders*0.6))this.slowUntil=now+60000
  }
  if(r.status===400&&r.body?.code===-2013&&method==='GET'&&['/api/v3/order','/fapi/v1/order','/fapi/v1/algoOrder'].includes(path))return null
  if(r.status===400&&path==='/fapi/v1/marginType'&&r.body?.code===-4046)return {}
  ensure(r.status===200&&r.body&&!(r.body.code<0),'结果待查询')
  return r.body
 }
 async verify(sample:{quantity:string;price:string}){
  this.ready=false
  if(this.c.live)checkBinance(await this.request('GET','/sapi/v1/account/apiRestrictions',{}))
  const position=await this.request('GET','/fapi/v1/positionSide/dual',{})
  const margin=await this.request('GET','/fapi/v1/multiAssetsMargin',{})
  ensure(position.dualSidePosition===false&&margin.multiAssetsMargin===false,'请先改为单向持仓和单币种保证金')
  number(sample.quantity);number(sample.price)
  await this.request('POST','/api/v3/order/test',{symbol:this.c.pair,quantity:sample.quantity,price:sample.price,type:'LIMIT',side:'BUY',timeInForce:'GTC'})
  this.ready=true
 }
 private check(g:Grant){
  ensure(this.ready&&g.platform==='binance'&&(g.symbol===this.c.pair||g.symbol+'USDT'===this.c.pair)&&this.c.live===(g.environment==='live'),'账户未验证')
 }
 async snapshot(g:Grant){
  this.check(g)
  const rules=await super.snapshot(g)
  ensure(rules.volume&&number(rules.volume).gte(10000000),'成交量不足')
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
  await this.request('POST','/fapi/v1/leverage',{symbol,leverage:String(g.leverage)})
 }
 private parse(x:any,algo:boolean):Receipt{
  const state=algo?x.algoStatus:x.status,id=algo?x.algoId:x.orderId
  if(algo&&state==='FINISHED')throw Error('等待核对实际成交')
  if(algo&&state==='NEW')return receipt('pending',id,'0','0')
  const qty=number(x.executedQty??'0',true)
  const avg=qty.gt(0)?(x.avgPrice??number(x.cummulativeQuoteQty).div(qty).toDP(18).toFixed()):'0'
  const map={NEW:'pending',PARTIALLY_FILLED:'partial',FILLED:'filled',CANCELED:'cancelled',EXPIRED:'expired',REJECTED:'rejected'} as const
  ensure(Object.hasOwn(map,state),'订单状态不明')
  return receipt(map[state as keyof typeof map],id,qty.toFixed(),avg)
 }
 async lookup(g:Grant,row:Order){
  this.check(g)
  const target=row.intent.purpose==='cancel'?this.target(g,row):row
  const algo=g.market==='perp'&&target.intent.purpose==='protect'
  const params:Params={symbol:this.c.pair,[algo?'clientAlgoId':'origClientOrderId']:target.id}
  const x=await this.request('GET',g.market==='spot'?'/api/v3/order':algo?'/fapi/v1/algoOrder':'/fapi/v1/order',params,undefined,true)
  if(!x)return null
  const out=this.parse(x,algo)
  return target===row?out:initial(out.state==='cancelled'?'cancelled':'unknown')
 }
 async place(g:Grant,row:Order,signal:AbortSignal){
  this.check(g)
  const i=row.intent,perp=g.market==='perp',symbol=this.c.pair,base=perp?'/fapi/v1/order':'/api/v3/order'
  if(i.purpose==='cancel'){
   const t=this.target(g,row),algo=perp&&t.intent.purpose==='protect'
   const r=await this.request('DELETE',algo?'/fapi/v1/algoOrder':base,{symbol,[algo?'clientAlgoId':'origClientOrderId']:t.id},signal,true)
   ensure(r.status==='CANCELED'||r.algoStatus==='CANCELED'||algo&&String(r.code)==='200','撤单未确认')
   return initial('cancelled')
  }
  const args:Params={symbol,side:i.side.toUpperCase(),quantity:i.qty}
  if(perp&&i.purpose!=='open')args.reduceOnly='true'
  if(i.purpose==='protect'&&perp){
   const x=await this.request('POST','/fapi/v1/algoOrder',{...args,clientAlgoId:row.id,algoType:'CONDITIONAL',type:'STOP_MARKET',workingType:'MARK_PRICE',triggerPrice:i.price},signal,true)
   return this.parse(x,true)
  }
  args.newClientOrderId=row.id
  if(i.purpose==='protect'){
   args.stopPrice=i.price
   if(this.c.orderTypes.includes('STOP_LOSS'))args.type='STOP_LOSS'
   else{
    ensure(this.c.orderTypes.includes('STOP_LOSS_LIMIT'),'平台不支持现货保护')
    args.type='STOP_LOSS_LIMIT';args.timeInForce='GTC'
    args.price=quantize(number(i.price).mul('0.98').toFixed(),this.c.grid)
   }
  }else if(i.purpose==='reduce')args.type='MARKET'
  else Object.assign(args,{type:'LIMIT',timeInForce:g.kind==='grid'?'GTC':'IOC',price:i.price})
  const r=await this.request('POST',base,{...args,newOrderRespType:'RESULT'},signal,i.purpose!=='open')
  return this.parse(r,false)
 }
 destroy(){this.c.secret.fill(0);this.c.api='';this.ready=false}
}
