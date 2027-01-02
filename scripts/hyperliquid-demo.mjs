// Local Hyperliquid testnet protocol fixture. No remote client.
import {createServer} from 'node:http'
import {randomBytes} from 'node:crypto'
import {createInterface} from 'node:readline'
import {encode} from '@msgpack/msgpack'
import {keccak_256} from '@noble/hashes/sha3.js'
import {secp256k1} from '@noble/curves/secp256k1.js'
import D from 'decimal.js'
const fixture={owner:'0x'+randomBytes(20).toString('hex'),seed:randomBytes(32).toString('base64')}
const digest=(...chunks)=>Buffer.from(keccak_256(Buffer.concat(chunks.map(v=>typeof v==='string'?Buffer.from(v):v))))
const alt={owner:fixture.owner,seed:randomBytes(32).toString('base64')}
const alternate='0x'+digest(secp256k1.getPublicKey(Buffer.from(alt.seed,'base64'),false).subarray(1)).subarray(-20).toString('hex')
let replaced=false
const u=(n,len=32)=>Buffer.from(BigInt(n).toString(16).padStart(len*2,'0'),'hex')
const domain=digest(digest('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)'),digest('Exchange'),digest('1'),u(1337),u(0))
function signer({signature:s,action,nonce,expiresAfter}){
 const link=digest(encode(action),u(nonce,8),Buffer.alloc(2),u(expiresAfter,8))
 const msg=digest(Buffer.of(25,1),domain,digest(digest('Agent(string source,bytes32 connectionId)'),digest(mainnet?'a':'b'),link))
 const compact=Buffer.from(s.r.slice(2)+s.s.slice(2),'hex')
 const pub=secp256k1.Signature.fromBytes(compact).addRecoveryBit(s.v-27).recoverPublicKey(msg)
 return '0x'+digest(pub.toBytes(false).slice(1)).subarray(-20).toString('hex')
}
const events=[],fills=[],book=new Map()
const token='@151',perp='ETH',asset=10151
let retired='',wallet='',offset=0,skew=0,seq=3000,nonce=0,stale=false,fault='',pressure=false,spotPrice=2500,perpPrice=2500
let eth=new D('2.5'),pos=new D(0),cash=new D(8000)
const now=()=>Date.now()+offset
const live=()=>[...book.values()].filter(x=>x.status==='open')
const stops=()=>live().filter(x=>x.order.isTrigger)
function fill(x,px,part=false){
 const o=x.order,spot=o.coin===token,buy=o.side==='B'
 const qty=part?new D(o.origSz).div(2).toDP(spot?5:4,D.ROUND_DOWN):new D(o.origSz)
 const cost=qty.mul(px),base=spot&&buy,fee=(base?qty:cost).mul('0.001')
 if(spot){eth=eth.add(buy?qty.sub(fee):qty.neg());cash=cash.add(buy?cost.neg():cost.sub(fee))}
 else{pos=pos.add(buy?qty:qty.neg());cash=cash.sub(fee)}
 fills.push({oid:o.oid,coin:o.coin,tid:++seq,time:now(),side:o.side,px:String(px),sz:qty.toFixed(),fee:fee.toFixed(),feeToken:base?'UETH':'USDC'})
 o.sz=new D(o.origSz).minus(qty).toFixed()
 x.status=part?(o.tif==='Ioc'?'canceled':'open'):'filled'
 return {filled:{totalSz:qty.toFixed(),avgPx:String(px),oid:o.oid}}
}
import {windowBudget} from './mock-rate.mjs'
const charge=windowBudget()
const mainnet=process.argv.includes('--simulate-production')
const server=createServer(async(req,res)=>{
 const send=(obj,code=200)=>{res.writeHead(code,{'Content-Type':'application/json',...(code===429?{'Retry-After':'1'}:{})});res.end(JSON.stringify(obj))}
 const result=(type,item)=>send({status:'ok',response:{type,data:{statuses:[item]}}})
 try{
  let raw=''
  for await(const chunk of req)raw+=chunk
  const q=JSON.parse(raw),a=q.action,o=a?.orders?.[0],path=req.url,ts=now()
  const weight=path==='/exchange'?1:q.type==='userRole'?60:['l2Book','allMids','clearinghouseState','spotClearinghouseState','orderStatus','exchangeStatus'].includes(q.type)?2:20
  if(!charge('ip',weight+(q.type==='userFillsByTime'?Math.ceil(fills.length/20):0),1200)){events.push({method:'POST',path,type:q.type??'exchange',rate:429,when:ts});return send({},429)}
  if(req.method!=='POST')return send({},400)
  const type=o?(o.t.trigger?'trigger':'limit'):a?.type??q.type
  events.push({path,method:req.method,when:ts,reduce:o?.r,type,spot:o?.a===asset})
  if(fault==='dropProtect'&&type==='trigger'||fault==='dropClose'&&type==='limit'&&o.r&&o.t.limit.tif==='Ioc'||
   fault==='dropCancel'&&type==='cancelByCloid'){
   fault='';return req.socket.destroy()
  }
  if(fault==='offline')return req.socket.destroy()
  if(fault==='auth'&&q.user)return send({},401)
  if(fault==='rate'){fault='';return send({},429)}
  if(path==='/info'){
   if(q.type==='userRole'){
    if(retired&&q.user===retired)return send({role:'missing'})
    if(!wallet)wallet=q.user
    if(q.user!==wallet&&(!replaced||q.user!==alternate))return send({role:'missing'})
    return send({role:'agent',data:{user:fixture.owner}})
   }
   if(q.type==='l2Book')return send({coin:q.coin,time:ts+skew,levels:[[{px:String(q.coin===token?spotPrice:perpPrice)}],[{px:String(q.coin===token?spotPrice:perpPrice)}]]})
   if(q.type==='metaAndAssetCtxs')return send([{universe:[{name:'ETH',szDecimals:4,maxLeverage:25}]},[{markPx:String(perpPrice),dayNtlVlm:'55000000'}]])
   if(q.type==='spotMetaAndAssetCtxs')return send([{tokens:[{name:'USDC',index:0,szDecimals:2},{name:'UETH',index:221,szDecimals:5}],
    universe:[{index:151,name:token,tokens:[221,0]}]},[{coin:token,markPx:String(spotPrice),dayNtlVlm:'34000000'}]])
   if(q.user!==fixture.owner)return send({},401)
   if(q.type==='extraAgents')return send([wallet,...(replaced?[alternate]:[])].map(address=>({address,validUntil:ts+864000000})))
   if(q.type==='userFees')return send({userCrossRate:'0.001'})
   const usd=fault==='low'?'0':cash.toFixed()
   if(q.type==='clearinghouseState')return send({withdrawable:usd,assetPositions:pos.eq(0)?[]:[{position:{coin:perp,szi:pos.toFixed(),leverage:{type:'isolated',value:1}}}]})
   if(q.type==='spotClearinghouseState')return send({balances:[{coin:'USDC',total:usd,hold:'0'},{coin:'UETH',total:eth.toFixed(),hold:'0'}]})
   if(q.type==='orderStatus'){
    const x=book.get(q.oid)
    if(!x)return send({status:'unknownOid'})
    if(stale&&x.status==='open'&&x.order.sz!==x.order.origSz){stale=false;return send({status:'order',order:{...x,order:{...x.order,sz:x.order.origSz}}})}
    return send({status:'order',order:x})
   }
   if(q.type==='userAbstraction')return send('disabled')
   if(q.type==='frontendOpenOrders')return send(live().map(x=>x.order))
   if(q.type==='userFunding')return send([])
   if(q.type==='userFills'||q.type==='userFillsByTime')return send([...fills].reverse())
   return send({},400)
  }
  if(path!=='/exchange'||!wallet||signer(q)!==wallet&&(!replaced||signer(q)!==alternate)||q.nonce<=nonce||q.expiresAfter!==q.nonce+15000||q.expiresAfter<=ts)return send({status:'err',response:'Invalid signature or nonce'})
  nonce=q.nonce
  if(type==='updateLeverage'&&a.asset===0&&!a.isCross)return send({status:'ok',response:{type:'default'}})
  if(type==='cancelByCloid'){
   const x=book.get(a.cancels[0].cloid)
   if(x?.status!=='open')return result('cancel',{error:'not open'})
   x.status='canceled';return result('cancel','success')
  }
  if(a.type!=='order'||a.orders.length!==1||![0,asset].includes(o.a)||book.has(o.c))return send({},400)
  const spot=o.a===asset,px=spot?spotPrice:perpPrice
  if(a.grouping==='positionTpsl'&&(!o.t.trigger?.isMarket||o.s!=='0'||!o.r||pos.isZero()))return result('order',{error:'Invalid position stop'})
  if(a.grouping!=='positionTpsl'&&!(+o.s>0))return result('order',{error:'Invalid size'})
  if(o.t.trigger&&(spot||!o.r||fault==='noStop'))return result('order',{error:'Invalid trigger'})
  if(fault==='rejectTick'||(pressure&&!o.r&&o.b)){fault='';return result('order',{error:'Invalid price'})}
  if(spot&&!o.b&&eth.lt(o.s))return result('order',{error:'Insufficient spot balance'})
  if(fault==='miss'){fault='';return req.socket.destroy()}
  const x={status:'open',statusTimestamp:ts,order:{coin:spot?token:perp,oid:++seq,cloid:o.c,origSz:o.s,sz:o.s,limitPx:o.p,
   isPositionTpsl:a.grouping==='positionTpsl',isTrigger:!!o.t.trigger,triggerPx:o.t.trigger?.triggerPx,tif:o.t.limit?.tif,side:o.b?'B':'A',timestamp:ts}}
  book.set(o.c,x)
  let state={resting:{oid:x.order.oid}}
  if(!o.t.trigger&&(o.b?+o.p>=px:+o.p<=px))state=fill(x,px,fault==='partial')
  // Official behaviour: an IOC order that cannot match is refused, it never rests.
  else if(o.t.limit?.tif==='Ioc'){x.status='iocCancelRejected';return result('order',{error:'Order could not immediately match against any resting orders. asset='+o.a})}
  if(fault==='partial')fault=''
  if(fault==='lost'){fault='';return req.socket.destroy()}
  if(fault==='crash'||fault==='crashAfterBuy'&&pos.gt(0)){fault='';return}
  return result('order',state)
 }catch{return send({},400)}
})
const answer=x=>process.stdout.write(JSON.stringify(x)+'\n')
server.listen(0,'127.0.0.1',()=>answer({port:server.address().port}))
createInterface({input:process.stdin}).on('line',l=>{
 const p=JSON.parse(l)
 if(p.op==='replacement'){replaced=true;return answer(alt)}
 if(p.op==='fixture')return answer(fixture)
 // The demo user authorizes a fresh API wallet only after disabling the prior one.
 if(p.op==='rotateTestWallet'){
  if(!wallet||live().length||!pos.eq(0))return answer({rotated:false})
  retired=wallet;wallet=''
  return answer({rotated:true})
 }
 if(p.op==='walletRotated')return answer({changed:!!retired&&!!wallet&&retired!==wallet})
 if(p.op==='quote')perpPrice=p.px
 if(p.op==='sleepThree'||p.op==='crossThree'){
   const side=p.side==='sell'?'sell':'buy',dir=side==='buy'?1:-1
   for(const x of live().filter(x=>!x.order.isTrigger&&x.order.coin===perp&&x.order.side===side[0].toUpperCase()).sort((a,b)=>dir*(b.order.limitPx-a.order.limitPx)).slice(0,3))fill(x,x.order.limitPx)
   if(p.op==='sleepThree')p.op='trigger'
 }
 if(p.op==='fillTarget'){
  for(const r of live())if(r.order.coin===perp&&!r.order.isTrigger&&r.order.side==='A'&&+r.order.limitPx>perpPrice&&Number(pos)>=+r.order.sz){perpPrice=+r.order.limitPx;fill(r,String(perpPrice))}
 }
 if(p.op==='crossGrid'){
  perpPrice=2480
  for(const r of live())if(r.order.coin===perp&&!r.order.isTrigger&&r.order.side==='B'&&+r.order.limitPx===perpPrice)fill(r,String(perpPrice))
 }
 if(p.op==='advance')offset=p.ms
 if(p.op==='clock')skew=p.ms
 if(p.op==='stale')stale=true
 if(p.op==='fault')fault=p.kind
 if(p.op==='pressure')pressure=p.enabled
 if(p.op==='dropStop')for(const x of stops())x.status='canceled'
 if(['manualFlat','liquidate','halve'].includes(p.op)&&!pos.eq(0)){
  const long=pos.gt(0)
  fill({order:{coin:perp,oid:++seq,origSz:pos.abs().div(p.op==='halve'?2:1).toFixed(),side:long?'A':'B'}},perpPrice)
  const f=fills.at(-1)
  f.dir=long?'Close Long':'Close Short'
  if(p.op==='liquidate')f.liquidation={markPx:String(perpPrice),method:'market'}
 }
 if(p.op==='manualCancel')for(const x of live())if(!x.order.isTrigger)x.status='canceled'
 if(p.op==='trigger')for(const x of stops()){
  const buy=x.order.side==='B'
  if(x.order.isPositionTpsl){
   if(buy?!pos.lt(0):!pos.gt(0))continue
   x.order.origSz=pos.abs().toFixed()
  }
  const price=new D(p.px??new D(x.order.triggerPx).add(buy?'0.1':'-0.1'))
  if(buy?price.gte(x.order.triggerPx)&&price.lte(x.order.limitPx):price.lte(x.order.triggerPx)&&price.gte(x.order.limitPx))fill(x,price.toFixed())
 }
 if(p.op==='price')spotPrice=p.px
 const count=coin=>fills.filter(x=>x.coin===coin).length
 answer({events,positions:{ETHUSDT:+pos},open:live().filter(x=>!x.order.isTrigger&&x.order.coin===perp).length,protected:stops().map(x=>x.order.isPositionTpsl?'whole':x.order.origSz),trades:count(perp),
 spot:{active:live().filter(x=>x.order.coin===token).length,coin:eth.toFixed(),locked:'0',protections:[],count:count(token)}})
}).on('close',()=>{server.closeAllConnections();server.close()})
