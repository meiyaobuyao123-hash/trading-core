import {encode} from '@msgpack/msgpack'
import {keccak_256 as hash} from '@noble/hashes/sha3.js'
import {secp256k1} from '@noble/curves/secp256k1.js'
import D from 'decimal.js'
import {ensure} from '../../market/metrics.js'
import {type Grant,type Order,type Receipt,number,initial,resting} from '../types.js'
import {AccountUnavailable,BoundVenue,route,receipt,type Context,type Wire} from './transport.js'
const endpoints=['POST /info','POST /exchange']
const types=['order','cancel','cancelByCloid','updateLeverage','trailingStop','twapOrder','twapCancel']
const infoTypes=['orderStatus','userRole','extraAgents','userFees','userFunding','clearinghouseState','spotClearinghouseState','openOrders','userFillsByTime','metaAndAssetCtxs','spotMetaAndAssetCtxs','l2Book']
const utf=(s:string)=>Buffer.from(s)
const hex=(b:Uint8Array)=>'0x'+Buffer.from(b).toString('hex')
const word=(v:number,len=32)=>{const buf=Buffer.alloc(len);buf.writeBigUInt64BE(BigInt(v),len-8);return buf}
const concat=(...xs:Uint8Array[])=>Buffer.concat(xs)
const domain=hash(concat(hash(utf('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)')),hash(utf('Exchange')),hash(utf('1')),word(1337),word(0)))
export function actionHash(action:object,nonce:number,expires?:number){
 return hash(concat(encode(action),word(nonce,8),Buffer.of(0),expires===undefined?Buffer.alloc(0):concat(Buffer.of(0),word(expires,8))))
}
export function agentDigest(id:Uint8Array,live:boolean){
 return hash(concat(Buffer.of(25,1),domain,hash(concat(hash(utf('Agent(string source,bytes32 connectionId)')),hash(utf(live?'a':'b')),id))))
}
export function address(key:Uint8Array){return hex(hash(secp256k1.getPublicKey(key,false).slice(1)).slice(12))}
export function validPrice(price:string,szDecimals:number,spot=false){
 const p=number(price)
 return Number.isInteger(szDecimals)&&szDecimals>=0&&szDecimals<=(spot?8:6)&&
   (p.isInteger()||p.sd()<=5&&p.dp()<=(spot?8:6)-szDecimals)
}
export class Hyperliquid extends BoundVenue{
 private asset:number
 private authorized=false
 private until=0
 constructor(ctx:Context,private owner:string,private key:Uint8Array,private live:boolean,private pair:{asset:number;symbol:string;szDecimals:number},wire?:Wire){
  super(ctx,wire)
  ensure(/^0x[a-fA-F0-9]{40}$/.test(owner)&&address(key)!==owner.toLowerCase(),'不能使用主钱包')
  this.asset=pair.asset;ensure(Number.isSafeInteger(this.asset)&&this.asset>=0)
 }
 private async call(path:string,data:object,signal=AbortSignal.timeout(9000)){
  const url=route(this.live?'https://api.hyperliquid.xyz':'https://api.hyperliquid-testnet.xyz',path,'POST',endpoints)
  const r=await this.wire({url,headers:{'Content-Type':'application/json'},method:'POST',body:JSON.stringify(data)},signal)
  if(r.status===401||r.status===403)throw new AccountUnavailable()
  ensure(r.status===200,'平台请求失败')
  return r.body
 }
 fundingRows(startTime:number,endTime:number){return this.info('userFunding',{startTime,endTime})}
 private info(type:string,args={}){
  ensure(infoTypes.includes(type))
  return this.call('/info',{type,...args,user:this.owner})
 }
 async verify(){
  const agent=address(this.key)
  const role=await this.call('/info',{type:'userRole',user:agent})
  ensure(role?.role==='agent'&&role.data?.user?.toLowerCase()===this.owner.toLowerCase(),'钱包没有获得该账户的授权')
  const agents=await this.info('extraAgents')
  const until=agents.find((a:any)=>a.address?.toLowerCase()===agent)?.validUntil
  ensure(Number.isSafeInteger(until)&&until>this.ctx.time(),'钱包授权已过期')
  const account=await this.info('clearinghouseState'),fees=await this.info('userFees')
  number(account?.withdrawable,true);number(fees?.userCrossRate,true)
  this.until=until;this.authorized=true
  return until
 }
 async snapshot(g:Grant){
  const v=await super.snapshot(g)
  return {...v,authorized:v.authorized&&this.authorized,expires:this.until}
 }
 private bound(g:Grant){
  ensure(g.platform==='hyperliquid'&&g.symbol===this.pair.symbol&&(g.market==='spot')===(this.asset>=10000)&&this.live===(g.environment==='live'),'市场不匹配')
 }
 private async exchange(action:{type:string;[k:string]:unknown},nonce:number,signal:AbortSignal){
  ensure(this.authorized&&this.ctx.time()<this.until&&types.includes(action.type),'未授权动作')
  const expiresAfter=nonce+15000
  const sig=secp256k1.sign(agentDigest(actionHash(action,nonce,expiresAfter),this.live),this.key,{prehash:false,format:'recovered'})
  const signature={r:hex(sig.subarray(1,33)),s:hex(sig.subarray(33)),v:27+sig[0]}
  return this.call('/exchange',{action,nonce,signature,expiresAfter},signal)
 }
 async cancelRef(g:Grant,cloid:string,nonce:number){
  this.bound(g)
  ensure(/^0x[0-9a-f]{32}$/.test(cloid))
  const r=await this.exchange({type:'cancelByCloid',cancels:[{asset:this.asset,cloid}]},nonce,AbortSignal.timeout(4500))
  ensure(r.status==='ok'&&r.response?.data?.statuses?.[0]==='success','孤单撤销未确认')
 }
 async leverage(g:Grant,nonce:number){
  this.bound(g);ensure(g.market==='perp'&&[1,2,3].includes(g.leverage))
  const r=await this.exchange({type:'updateLeverage',asset:this.asset,isCross:false,leverage:g.leverage},nonce,AbortSignal.timeout(5000))
  ensure(r.status==='ok','逐仓设置未确认')
 }
 async place(g:Grant,row:Order,signal:AbortSignal):Promise<Receipt>{
  this.bound(g)
  const i=row.intent,spot=g.market==='spot'
  if(i.purpose==='open'&&['grid','dca'].includes(g.kind)&&g.market==='perp')ensure(g.wholeStop,'旧网格或补仓请核对并重新创建')
  if(i.purpose==='cancel'){
   const target=this.target(g,row)
   const r=await this.exchange({type:'cancelByCloid',cancels:[{asset:this.asset,cloid:target.cloid}]},row.nonce,signal)
   ensure(r.status==='ok'&&r.response?.data?.statuses?.[0]==='success','撤单结果不明')
   return initial('cancelled')
  }
  const sl=i.purpose==='protect'
  ensure(!sl||!spot,'现货止损由本机监控')
  ensure(validPrice(i.price,this.pair.szDecimals,spot)&&number(i.qty).dp()<=this.pair.szDecimals,'精度错误')
  // Trigger and execution bound are distinct. Round inward to respect the maximum slippage.
  const trigger=number(i.price)
  const rounding=i.side==='buy'?D.ROUND_FLOOR:D.ROUND_CEIL
  const bound=trigger.mul(i.side==='buy'?'1.10':'0.90')
  const worst=bound.toDP(Math.max(0,Math.min(6-this.pair.szDecimals,4-bound.e)),rounding)
  const price=sl?worst.toFixed():trigger.toFixed()
  ensure(validPrice(price,this.pair.szDecimals,spot),'止损价格精度错误')
  const order={a:this.asset,b:i.side==='buy',p:price,s:sl&&g.wholeStop?'0':number(i.qty).toFixed(),r:!spot&&i.purpose!=='open',
   t:sl?{trigger:{isMarket:true,triggerPx:number(i.price).toFixed(),tpsl:'sl'}}:{limit:{tif:resting(g,i)?'Gtc':'Ioc'}},c:row.cloid}
  const r=await this.exchange({type:'order',orders:[order],grouping:sl&&g.wholeStop?'positionTpsl':'na'},row.nonce,signal)
  const state=r.response?.data?.statuses?.[0]
  if(i.orderType==='limit'&&i.tif==='IOC'&&/^Order could not immediately match against any resting orders(?:[. ]|$)/.test(String(state?.error??(r.status==='err'?r.response:''))))return initial('cancelled')
  if(r.status==='err'||state?.error)return initial('rejected')
  ensure(r.status==='ok')
  if(sl&&g.wholeStop&&state?.resting){
   const check=await this.lookup(g,row)
   ensure(check?.external===String(state.resting.oid),'未确认仓位级止损')
   return check
  }
  if(state?.resting)return receipt('pending',state.resting.oid,'0','0')
  if(state?.filled){
   const actual=await this.lookup(g,row)
   ensure(actual&&actual.external===String(state.filled.oid)&&new D(actual.filled).gte(state.filled.totalSz),'成交明细待核实')
   return actual
  }
  const confirmed=await this.lookup(g,row)
  ensure(confirmed,'委托未确认')
  return confirmed
 }
 async lookup(g:Grant,row:Order):Promise<Receipt|null>{
  this.bound(g)
  const r=await this.info('orderStatus',{oid:row.intent.purpose==='cancel'?this.target(g,row).cloid:row.cloid})
  if(r.status==='unknownOid')return null
  const order=r.order?.order
  ensure(r.status==='order'&&order?.oid!=null,'无法识别回执')
  const status=r.order.status
  if(g.wholeStop&&row.intent.purpose==='protect'&&status==='open')ensure(order.isPositionTpsl===true&&order.isTrigger===true&&order.side===(row.intent.side==='buy'?'B':'A')&&number(String(order.triggerPx)).eq(row.intent.price),'未确认仓位级止损')
  if(row.intent.purpose==='cancel')return initial(status==='canceled'?'cancelled':'unknown')
  // A resting order whose remaining size still equals its original size has
  // no executions to price. Never infer this for a terminal or partially filled order.
  if(status==='open' && order.origSz!=null && order.sz!=null &&
     number(String(order.origSz),true).eq(number(String(order.sz),true)) &&
     number(row.response.filled,true).isZero())return receipt('pending',order.oid,'0','0')
  const fills=(await this.info('userFillsByTime',{startTime:Math.max(0,row.stamp-5000)})).filter((f:any)=>String(f.oid)===String(order.oid))
  let qty=new D(0),cost=new D(0),fee=new D(0),deducted=new D(0)
  const units=new Set<string>(),seen=new Set<string>()
  for(const f of fills){
   if(f.tid!=null){if(seen.has(String(f.tid)))continue;seen.add(String(f.tid))}
   const px=number(f.px),size=number(f.sz),n=number(f.fee,true),unit=String(f.feeToken||'USDC')
   qty=qty.add(size);cost=cost.add(size.mul(px));units.add(unit)
   if(g.market==='spot'&&(unit===g.symbol||unit==='U'+g.symbol)){
    if(row.intent.side==='buy')deducted=deducted.plus(n)
    fee=fee.add(n.mul(px))
   }else if(unit==='USDC')fee=fee.add(n)
   else{
    ensure(this.ctx.feeRate,'手续费需要换算')
    fee=fee.plus(n.mul(number(await this.ctx.feeRate(unit))))
   }
  }
  const phase=status==='iocCancelRejected'&&row.intent.orderType==='limit'&&row.intent.tif==='IOC'&&qty.isZero()?'cancelled':status==='filled'?'filled':status==='canceled'&&row.intent.tif==='IOC'&&qty.gt(0)?'expired':/canceled$/i.test(status)?'cancelled':/rejected$/i.test(status)?'rejected':['open','triggered'].includes(status)?qty.gt(0)?'partial':'pending':'unknown'
  return {...receipt(phase,order.oid,qty.toFixed(),qty.isZero()?'0':cost.div(qty).toDP(18).toFixed(),fee.toFixed()),
   ...(status==='liquidatedCanceled'?{liquidated:true}:{}),...(units.size?{feeCurrency:[...units].join('_')}:{}),...(deducted.gt(0)?{baseFee:deducted.toFixed()}:{})}
 }
 destroy(){this.key.fill(0);this.authorized=false}
}
