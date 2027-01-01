import Decimal from 'decimal.js'
import {createHmac} from 'node:crypto'
import {ensure} from '../../market/metrics.js'
import {initial,resting,number,type Grant,type Order,type Receipt} from '../types.js'
import {AccountUnavailable,BoundVenue,route,receipt,type Context,type Wire} from './transport.js'
const allowed=[
 ...['public/time','public/instruments','account/config','account/bills','account/balance','account/positions','account/trade-fee','account/leverage-info','trade/order','trade/orders-pending','trade/orders-history','trade/fills','trade/order-algo','trade/orders-algo-pending','trade/orders-algo-history'].map(x=>'GET /api/v5/'+x),
 ...['account/set-leverage','trade/order','trade/cancel-order','trade/order-algo','trade/cancel-algos'].map(x=>'POST /api/v5/'+x)
]
type Config={symbol:string;live:boolean;api:string;pass:string;secret:Buffer;ctVal:string;lot:string;min:string;ipBound:boolean;lastUse:number}
export function contracts(qty:string,c:Pick<Config,'ctVal'|'lot'|'min'>){
 const n=number(qty).div(number(c.ctVal))
 ensure(n.gte(number(c.min))&&n.mod(number(c.lot)).isZero(),'不符合合约张数')
 return n.toFixed()
}
export class Okx extends BoundVenue{
 private ready=false
 constructor(ctx:Context,private c:Config,wire?:Wire){
  super(ctx,wire);ensure(/^[A-Z0-9]{1,22}-USDT(-SWAP)?$/.test(c.symbol))
 }
 cancelBoundOrder(instId:string,id:string){
  ensure(instId===this.c.symbol&&/^ma[a-f0-9]{28}$/.test(id),'委托与市场不符')
  return this.request('POST','/api/v5/trade/cancel-order',{instId,clOrdId:id})
 }
 executedOrder(instId:string,ordId:string){return this.request('GET','/api/v5/trade/order',{instId,ordId})}
 async request(method:'GET'|'POST',path:string,obj:any,signal=AbortSignal.timeout(8000),expires?:number,many=false){
  const base=route('https://www.okx.com',path,method,allowed)
  const now=this.ctx.time(),ts=new Date(now).toISOString()
  const qs=method==='GET'&&Object.keys(obj).length?'?'+new URLSearchParams(obj).toString():''
  const body=method==='GET'?undefined:JSON.stringify(obj)
  const headers:Record<string,string>={
   'Content-Type':'application/json','OK-ACCESS-TIMESTAMP':ts,'OK-ACCESS-KEY':this.c.api,'OK-ACCESS-PASSPHRASE':this.c.pass,
   'OK-ACCESS-SIGN':createHmac('sha256',this.c.secret).update(ts+method+path+qs+(body??'')).digest('base64')}
  if(!this.c.live)headers['x-simulated-trading']='1'
  if(expires)headers.expTime=String(expires)
  const r=await this.wire({method,url:base+qs,headers,body},signal)
  if(r.status===401||['50101','50105','50110','50113','50114','50119'].includes(r.body?.code))throw new AccountUnavailable()
  ensure(r.status===200,'平台响应待核对')
  if(many){ensure(r.body.code==='0'&&Array.isArray(r.body.data));return r.body.data}
  if(method==='POST'&&r.body.code==='1'&&r.body.data?.length===1&&/^\d+$/.test(r.body.data[0].sCode)&&r.body.data[0].sCode!=='0')return {refused:true}
  if(method==='GET'&&r.body.code==='51603'&&path.startsWith('/api/v5/trade/order'))return null
  ensure(r.body.code==='0'&&Array.isArray(r.body.data)&&r.body.data.length>0,'平台未确认')
  this.c.lastUse=now
  if(r.body.data.some((x:any)=>x.sCode!==undefined&&x.sCode!=='0'))return {refused:true}
  if(method==='POST'&&path.includes('/trade/'))ensure(r.body.data.every((x:any)=>x.sCode==='0'),'缺少逐笔回执')
  return r.body.data[0]
 }
 reminder(){return !this.c.ipBound&&this.ctx.time()-this.c.lastUse>=10*86400000}
 async verify(){
  this.ready=false
  const x=await this.request('GET','/api/v5/account/config',{})
  const perm=String(x?.perm).split(',').map(p=>p.trim())
  ensure(perm.includes('trade')&&perm.includes('read_only')&&perm.every(p=>['trade','read_only'].includes(p)),'只允许读取和交易权限')
  ensure(['1','2'].includes(x.acctLv)&&x.posMode==='net_mode'&&(x.acctLv==='2'||!this.c.symbol.endsWith('-SWAP')),'需要现货或合约模式和买卖持仓')
  const balance=await this.request('GET','/api/v5/account/balance',{})
  number(balance.totalEq,true)
  const rate=await this.request('GET','/api/v5/account/trade-fee',{instType:this.c.symbol.endsWith('-SWAP')?'SWAP':'SPOT',instId:this.c.symbol})
  ensure(typeof rate.taker==='string'&&rate.taker!==''&&Number.isFinite(+rate.taker),'费率异常')
  this.ready=true
 }
 private check(g:Grant){
  ensure(this.ready&&g.platform==='okx'&&g.symbol===this.c.symbol.split('-')[0]&&(g.environment==='live')===this.c.live&&this.c.symbol.endsWith('-SWAP')===(g.market==='perp'),'合约信息不符')
 }
 async snapshot(g:Grant){
  this.check(g)
  const s=await super.snapshot(g);if(g.environment==='live')ensure(s.volume&&number(s.volume).gte(1e7),'成交量不足');return s
 }
 async isolate(g:Grant){
  this.check(g);ensure(g.market==='perp'&&[1,2,3].includes(g.leverage))
  const x=await this.request('POST','/api/v5/account/set-leverage',{instId:this.c.symbol,lever:String(g.leverage),mgnMode:'isolated'})
  ensure(x.mgnMode==='isolated'&&x.lever===String(g.leverage),'逐仓杠杆未确认')
 }
 async lookup(g:Grant,row:Order):Promise<Receipt|null>{
  this.check(g)
  const target=row.intent.purpose==='cancel'?this.target(g,row):row
  const sl=target.intent.purpose==='protect'
  const data=await this.request('GET',sl?'/api/v5/trade/order-algo':'/api/v5/trade/order',{instId:this.c.symbol,[sl?'algoClOrdId':'clOrdId']:target.id})
  if(data===null)return null
  const map={live:'pending',partially_filled:'partial',filled:'filled',canceled:'cancelled',order_failed:'rejected'} as const
  let actual=data,childId:string|undefined
  if(sl&&data.state==='effective'){
   const ids=Array.isArray(data.ordIdList)&&data.ordIdList.length?data.ordIdList:[data.ordId]
   ensure(ids.length===1&&/^[1-9][0-9]*$/.test(String(ids[0])),'必须核对实际委托')
   childId=String(ids[0])
   actual=await this.request('GET','/api/v5/trade/order',{instId:this.c.symbol,ordId:childId})
   ensure(actual&&String(actual.ordId)===childId,'实际委托编号不匹配')
  }
  if(sl&&g.wholeStop&&data.state==='live')ensure(data.closeFraction==='1'&&data.side===target.intent.side&&number(String(data.slTriggerPx)).eq(target.intent.price),'未确认跟随仓位止损')
  if(sl&&data.state==='live')return row===target?receipt('pending',data.algoId,'0','0'):initial('unknown')
  ensure(Object.hasOwn(map,actual.state),'等待核实实际成交')
  if(row!==target)return initial(actual.state==='canceled'?'cancelled':'unknown')
  const qty=number(actual.accFillSz||'0',true).mul(g.market==='perp'?this.c.ctVal:1)
  const currency=actual.feeCcy
  const raw=number(String(actual.fee||'0').replace(/^-/,'')||'0',true)
  const base=g.market==='spot'&&currency===g.symbol
  let fee=raw
  if(raw.gt(0)&&base)fee=fee.mul(number(actual.avgPx))
  else if(raw.gt(0)&&currency!=='USDT'){
   ensure(currency&&this.ctx.feeRate,'手续费币种不明')
   fee=fee.mul(number(await this.ctx.feeRate(currency)))
  }
  const state=actual.state==='canceled'&&target.intent.tif==='IOC'&&qty.gt(0)?'expired':map[actual.state as keyof typeof map]
  return {...receipt(state,sl?data.algoId:actual.ordId,qty.toFixed(),actual.avgPx||'0',fee.toFixed()),
    ...(childId?{childId}:{}),...(currency?{feeCurrency:currency}:{}),...(base&&target.intent.side==='buy'?{baseFee:raw.toFixed()}:{} )}
 }
 async place(g:Grant,row:Order,signal:AbortSignal):Promise<Receipt>{
  this.check(g)
  const i=row.intent,perp=g.market==='perp',instId=this.c.symbol,expires=row.stamp+15000
  if(i.purpose==='open'&&['grid','dca'].includes(g.kind)&&g.market==='perp')ensure(g.wholeStop,'旧网格或补仓请核对并重新创建')
  if(i.purpose==='cancel'){
   const t=this.target(g,row),sl=t.intent.purpose==='protect'
   if(sl)ensure(t.response.external,'等待平台编号')
   const x=await this.request('POST',sl?'/api/v5/trade/cancel-algos':'/api/v5/trade/cancel-order',sl?[{instId,algoId:t.response.external}]:{instId,clOrdId:t.id},signal,expires)
   if(x.refused)return initial('rejected')
   const result=await this.lookup(g,row)
   return result??initial('unknown')
  }
  const base={instId,tdMode:perp?'isolated':'cash',side:i.side,sz:perp?contracts(i.qty,this.c):i.qty,...(perp&&i.purpose!=='open'?{reduceOnly:true}:{})}
  const sl=i.purpose==='protect'
  const args=sl?{...(g.wholeStop?{instId,tdMode:'isolated',side:i.side,posSide:'net',reduceOnly:true,closeFraction:'1'}:base),algoClOrdId:row.id,...(g.takeProfit?{ordType:'oco',tpTriggerPx:g.takeProfit,tpTriggerPxType:perp?'mark':'last',tpOrdPx:'-1'}:{ordType:'conditional'}),slTriggerPx:i.price,slTriggerPxType:perp?'mark':'last',slOrdPx:'-1'}:
   {...base,clOrdId:row.id,ordType:resting(g,i)?'limit':'ioc',px:i.price}
  const ack=await this.request('POST',sl?'/api/v5/trade/order-algo':'/api/v5/trade/order',args,signal,expires)
  if(ack.refused)return initial('rejected')
  ensure(sl?ack.algoId:ack.ordId,'缺少委托编号')
  return await this.lookup(g,row)??initial('unknown')
 }
 destroy(){this.c.api='';this.c.pass='';this.c.secret.fill(0);this.ready=false}
}
