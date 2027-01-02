import {createHash,createCipheriv,createDecipheriv} from 'node:crypto'
import {connect,type Socket} from 'node:net'
import {constants,privateDecrypt,publicEncrypt,createPublicKey,type KeyObject} from 'node:crypto'

// Deliberately no host override or automatic fallback. This entry only accepts
// simulated headers before account binding. Never send an unlock request.
export const localDemoOpenD=(port:number,signal:AbortSignal)=>handshake(port,null,signal)
export const negotiateOpenD=(port:number,identity:KeyObject,signal:AbortSignal)=>handshake(port,identity,signal)
const local=new WeakSet<OrderStream>()
export function verifiedLocalDemo(socket:unknown){return socket instanceof OrderStream&&local.has(socket)}
async function handshake(port:number,identity:KeyObject|null,signal:AbortSignal):Promise<OrderStream>{
 ensure(!signal.aborted&&Number.isInteger(port)&&port>=1024&&port<65536&&(identity===null||identity.type==='private'&&identity.asymmetricKeyType==='rsa'&&identity.asymmetricKeyDetails?.modulusLength===1024),'OpenD 连接参数不符')
 const packet=pb.lookupType('InitConnect.Request')
 const raw=Buffer.from(packet.encode(packet.fromObject({c2s:{clientVer:151,clientID:'MoneyAgent',recvNotify:false,packetEncAlgo:identity?2:-1,pushProtoFmt:0}})).finish())
 const head=Buffer.alloc(44)
 head.write('FT');head.writeUInt32LE(1001,2);head.writeUInt32LE(1,8)
 createHash('sha1').update(raw).digest().copy(head,16)
 const chunks:Buffer[]=[]
 if(identity){
 const pub=createPublicKey(identity)
 for(let pos=0;pos<raw.length;pos+=100)chunks.push(publicEncrypt({key:pub,padding:constants.RSA_PKCS1_PADDING},raw.subarray(pos,pos+100)))
 }else chunks.push(raw)
 const body=Buffer.concat(chunks)
 head.writeUInt32LE(body.length,12)
 const socket=connect(port,'127.0.0.1')
 return new Promise((resolve,reject)=>{
  const abort=()=>{clear();socket.destroy();reject(Error('OpenD 握手未通过'))}
  const timer=setTimeout(abort,6000)
  let response:Buffer=Buffer.alloc(0)
  function clear(){
   clearTimeout(timer)
   signal.removeEventListener('abort',abort)
   socket.off('error',abort).off('close',abort).off('data',part)
  }
  function part(bytes:Buffer){
   try{
    response=Buffer.concat([response,bytes])
    if(response.length<44)return
    const n=response.readUInt32LE(12)
    ensure(response.subarray(0,12).equals(head.subarray(0,12))&&n>0&&n<=32768&&(!identity||n%128===0)&&response.length<=n+44)
    if(response.length<n+44)return
    const slices:Buffer[]=[]
    try{
     if(!identity)slices.push(response.subarray(44))
     else for(let p=44;p<n+44;p+=128)slices.push(privateDecrypt({key:identity,padding:constants.RSA_PKCS1_PADDING},response.subarray(p,p+128)))
     const data=Buffer.concat(slices)
     try{
      ensure(response.subarray(16,36).equals(createHash('sha1').update(data).digest()))
      const type=pb.lookupType('InitConnect.Response')
      const {s2c:r,retType}=type.toObject(type.decode(data),{longs:String})
      ensure(retType===0&&r?.keepAliveInterval>0&&/^[1-9][0-9]*$/.test(r.connID)&&(!identity||r.connAESKey&&r.aesCBCiv))
      const stream=new OrderStream(socket,r.connID,Buffer.from(identity?r.connAESKey:''),Buffer.from(identity?r.aesCBCiv:''))
      if(!identity)local.add(stream)
      stream.heartbeat(r.keepAliveInterval)
      clear();resolve(stream)
     }finally{data.fill(0)}
    }finally{for(const b of slices)b.fill(0)}
   }catch{abort()}
  }
  signal.addEventListener('abort',abort,{once:true})
  socket.on('error',abort).on('close',abort).on('data',part)
  socket.write(Buffer.concat([head,body]))
 })
}
import pb from '../../../../../.build/readonly/order.cjs'
import {ensure} from '../../market/metrics.js'

import quoteCodec from '../../../../../.build/readonly/codec.cjs'
const rpc={1004:'KeepAlive',2001:'Trd_GetAccList',2101:'Trd_GetFunds',2102:'Trd_GetPositionList',3203:'Qot_GetSecuritySnapshot',3223:'Qot_GetMarketState',2201:'Trd_GetOrderList',2202:'Trd_PlaceOrder',2205:'Trd_ModifyOrder'} as const
type Op=keyof typeof rpc
type Reply={retType:number;s2c?:any;errCode?:number;retMsg?:string}
type Pending={op:Op;fail:(err:Error)=>void;done:(r:Reply)=>void}
const max=8*1024*1024

// Explicit modes. No downgrade if negotiation fails. Only IPv4 loopback.
export class OrderStream{
 private next=1
 private jobs=new Map<number,Pending>()
 private input:Buffer=Buffer.alloc(0)
 private closed=false
 private pulse?:NodeJS.Timeout
 private bound?:{trdEnv:number;accID:string;trdMarket:number}
 private accounts=new Map<string,{trdEnv:number;accID:string;trdMarket:number}>()
 private misses=0
 get connected(){return !this.closed}
 heartbeat(seconds:number){
  ensure(Number.isInteger(seconds)&&seconds>0&&!this.pulse)
  const ms=Math.min(seconds*750,30000)
  this.pulse=setInterval(()=>{
   if(this.misses>=2){this.close();return}
   this.misses++
   this.rpc(1004,{time:Math.floor(Date.now()/1000)},AbortSignal.timeout(ms)).then(x=>{
    if(x.retType===0&&x.s2c?.time)this.misses=0
   }).catch(()=>{if(this.misses>=2)this.close()})
  },ms);this.pulse.unref()
 }
 allows(env:number,id:string,market:number){
  const h=this.bound
  return local.has(this)&&!this.closed&&!!h&&h.trdEnv===env&&h.accID===id&&h.trdMarket===market
 }
 async list(){
  ensure(!this.bound,'请先停用原账户')
  const r=await this.rpc(2001,{userID:'0',needGeneralSecAccount:true},AbortSignal.timeout(6000))
  ensure(r.retType===0&&Array.isArray(r.s2c?.accList),'OpenD 还没有登录')
  this.accounts.clear()
  for(const a of r.s2c.accList){
   if(![0,1].includes(a.trdEnv)||!/^\d{1,20}$/.test(a.accID))continue
   for(const m of a.trdMarketAuthList??[])if([1,2].includes(m)){
    const ref=createHash('sha256').update(a.trdEnv+'/'+a.accID+'/'+m).digest('hex').slice(0,24)
    this.accounts.set(ref,{trdEnv:a.trdEnv,accID:a.accID,trdMarket:m})
   }
  }
  ensure(this.accounts.size,'OpenD 还没有登录')
  return [...this.accounts].map(([ref,v])=>({ref,environment:v.trdEnv===0?'demo':'live',market:v.trdMarket===1?'HK':'US',suffix:v.accID.slice(-4)}))
 }
 select(ref:string,env:'demo'|'live'){
  const v=this.accounts.get(ref);ensure(v&&!this.bound&&v.trdEnv===(env==='demo'?0:1),'账户选择或环境不符')
  this.bound=v;return {...v}
 }
 async inspect(code:string){
  const header=this.bound
  ensure(header&&/^(?:[0-9]{5}|[A-Z][A-Z0-9.]{0,11})$/.test(code))
  const securityList=[{code,market:header.trdMarket===1?1:11}]
  const s=AbortSignal.timeout(7000)
  const [balance,positions,quote,state]=await Promise.all([this.rpc(2101,{header,refreshCache:false,currency:header.trdMarket},s),this.rpc(2102,{header,refreshCache:false},s),this.rpc(3203,{securityList},s),this.rpc(3223,{securityList},s)])
  ensure([balance,positions,quote,state].every(r=>r.retType===0),'OpenD 未返回完整账户与行情')
  const q=quote.s2c?.snapshotList?.[0]?.basic,m=state.s2c?.marketInfoList?.[0]
  ensure([q,m].every(x=>x?.security?.code===code&&x.security.market===securityList[0].market))
  const regular=[3,5].includes(m.marketState)&&!q.isSuspend
  const pos=positions.s2c?.positionList?.filter((x:any)=>x.code===code)
  ensure(Array.isArray(pos)&&pos.length<=1&&Number.isFinite(balance.s2c?.funds?.cash)&&q.priceSpread>0&&q.lotSize>0&&Number.isInteger(q.lotSize))
  return {regular,preOpen:!q.isSuspend&&([1,2].includes(m.marketState)||header.trdMarket===2&&m.marketState===8),lot:q.lotSize,step:q.priceSpread,at:Number(q.updateTimestamp)*1000,bid:q.bidPrice,ask:q.askPrice,price:q.curPrice,type:q.type,cash:balance.s2c.funds.cash,qty:pos[0]?.qty??0,canSell:pos[0]?.canSellQty??0}
 }
 constructor(private peer:Socket,private conn:string,private key:Buffer,private iv:Buffer){
  ensure(peer.remoteAddress==='127.0.0.1'&&/^\d+$/.test(conn)&&key.length===iv.length&&[0,16].includes(key.length))
  peer.on('data',bytes=>{try{this.consume(Buffer.from(bytes))}catch{this.close()}})
  peer.on('error',()=>this.close()).on('close',()=>this.close())
 }
 close(){
  if(this.closed)return
  clearInterval(this.pulse);this.closed=true;this.peer.destroy()
  this.key.fill(0);this.iv.fill(0);this.input.fill(0)
  for(const task of this.jobs.values())task.fail(Error('OpenD 连接中断，请核对委托'))
  this.jobs.clear()
 }
 packet(){ensure(!this.closed&&this.next<0xffffffff);return {connID:this.conn,serialNo:++this.next}}
 private consume(bytes:Buffer){
  this.input=Buffer.concat([this.input,bytes])
  while(this.input.length>=44){
   const buf=this.input,size=buf.readUInt32LE(12),seq=buf.readUInt32LE(8)
   ensure(size>0&&size<=max&&(local.has(this)||size%16===0)&&buf.readUInt16LE(6)===0&&buf.toString('ascii',0,2)==='FT')
   const job=this.jobs.get(seq)
   ensure(job&&job.op===buf.readUInt32LE(2),'响应不匹配')
   if(buf.length<size+44)return
   const raw=local.has(this)?buf.subarray(44,44+size):this.convert(buf.subarray(44,44+size),false)
   ensure(createHash('sha1').update(raw).digest().equals(buf.subarray(16,36)))
   const type=(job.op>=3200?quoteCodec:pb).lookupType(rpc[job.op]+'.Response')
   const data=type.toObject(type.decode(raw),{longs:String,arrays:true})
   this.input=buf.subarray(44+size)
   job.done(data)
  }
 }
 private convert(bytes:Buffer,send:boolean){
  const cipher=send?createCipheriv('aes-128-cbc',this.key,this.iv):createDecipheriv('aes-128-cbc',this.key,this.iv)
  return Buffer.concat([cipher.update(bytes),cipher.final()])
 }
 async rpc(op:Op,request:any,signal:AbortSignal):Promise<Reply>{
  ensure(!signal.aborted&&!this.closed&&Object.hasOwn(rpc,op)&&this.jobs.size<12)
  const h=request.header
  if([2101,2102,2201,2202,2205].includes(op)){
   ensure([1,2].includes(h?.trdMarket))
   if(this.bound)ensure(h.trdEnv===this.bound.trdEnv&&h.accID===this.bound.accID&&h.trdMarket===this.bound.trdMarket)
   else ensure(h.trdEnv===0)
  }
  if(op===2205)ensure(request.forAll===false&&request.modifyOrderOp===2&&/^[1-9]\d*$/.test(request.orderID))
  if(op===2202)ensure(((request.orderType===1&&request.timeInForce===0)||(h.trdEnv===1&&request.orderType===10&&[0,1].includes(request.timeInForce)&&request.trdSide===2&&request.auxPrice>0))&&request.fillOutsideRTH===false&&
   [1,2].includes(request.trdSide)&&Number.isSafeInteger(request.qty)&&request.qty>0&&Number.isFinite(request.price)&&request.price>0)
  const packet=op===2202||op===2205?request.packetID:this.packet()
  ensure(packet?.connID===this.conn&&packet.serialNo===this.next&&!this.jobs.has(this.next))
  const type=(op>=3200?quoteCodec:pb).lookupType(rpc[op]+'.Request')
  const r=type.fromObject({c2s:request})
  ensure(!type.verify(r))
  const raw=Buffer.from(type.encode(r).finish())
  const body=local.has(this)?raw:this.convert(raw,true)
  const head=Buffer.alloc(44),seq=packet.serialNo
  head.write('FT');head.writeUInt32LE(op,2);head.writeUInt32LE(seq,8);head.writeUInt32LE(body.length,12)
  createHash('sha1').update(raw).digest().copy(head,16)
  return new Promise((resolve,reject)=>{
   const abort=()=>{if(op===1004){clean();reject(Error('心跳超时'))}else this.close()}
   const timer=setTimeout(abort,8000)
   const clean=()=>{this.jobs.delete(seq);clearTimeout(timer);signal.removeEventListener('abort',abort)}
   this.jobs.set(seq,{op,done:r=>{clean();resolve(r)},fail:e=>{clean();reject(e)}})
   signal.addEventListener('abort',abort,{once:true})
   this.peer.write(Buffer.concat([head,body]))
  })
 }
}
