import {createHash,createCipheriv,createDecipheriv} from 'node:crypto'
import {connect,type Socket} from 'node:net'
import {constants,privateDecrypt,publicEncrypt,createPublicKey,type KeyObject} from 'node:crypto'

// Deliberately no host override or automatic fallback. This entry only accepts
// simulated account headers, and does not send or request an unlock password.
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

const rpc={2201:'Trd_GetOrderList',2202:'Trd_PlaceOrder',2205:'Trd_ModifyOrder'} as const
type Op=keyof typeof rpc
type Reply={retType:number;s2c?:any;errCode?:number}
type Pending={op:Op;fail:(err:Error)=>void;done:(r:Reply)=>void}
const max=8*1024*1024

// Explicit modes. No downgrade if negotiation fails. Only IPv4 loopback.
export class OrderStream{
 private next=1
 private jobs=new Map<number,Pending>()
 private input:Buffer=Buffer.alloc(0)
 private closed=false
 constructor(private peer:Socket,private conn:string,private key:Buffer,private iv:Buffer){
  ensure(peer.remoteAddress==='127.0.0.1'&&/^\d+$/.test(conn)&&key.length===iv.length&&[0,16].includes(key.length))
  peer.on('data',bytes=>{try{this.consume(Buffer.from(bytes))}catch{this.close()}})
  peer.on('error',()=>this.close()).on('close',()=>this.close())
 }
 close(){
  if(this.closed)return
  this.closed=true;this.peer.destroy()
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
   const type=pb.lookupType(rpc[job.op]+'.Response')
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
  // No real-account writer is exposed by this transport.
  ensure(request.header?.trdEnv===0&&[1,2].includes(request.header?.trdMarket))
  if(op===2205)ensure(request.forAll===false&&request.modifyOrderOp===2&&/^[1-9]\d*$/.test(request.orderID))
  if(op===2202)ensure(request.orderType===1&&request.timeInForce===0&&request.fillOutsideRTH===false&&
   [1,2].includes(request.trdSide)&&Number.isSafeInteger(request.qty)&&request.qty>0&&Number.isFinite(request.price)&&request.price>0)
  const packet=op===2201?this.packet():request.packetID
  ensure(packet?.connID===this.conn&&packet.serialNo===this.next&&!this.jobs.has(this.next))
  const type=pb.lookupType(rpc[op]+'.Request')
  const r=type.fromObject({c2s:request})
  ensure(!type.verify(r))
  const raw=Buffer.from(type.encode(r).finish())
  const body=local.has(this)?raw:this.convert(raw,true)
  const head=Buffer.alloc(44),seq=packet.serialNo
  head.write('FT');head.writeUInt32LE(op,2);head.writeUInt32LE(seq,8);head.writeUInt32LE(body.length,12)
  createHash('sha1').update(raw).digest().copy(head,16)
  return new Promise((resolve,reject)=>{
   const abort=()=>this.close()
   const timer=setTimeout(abort,8000)
   const clean=()=>{this.jobs.delete(seq);clearTimeout(timer);signal.removeEventListener('abort',abort)}
   this.jobs.set(seq,{op,done:r=>{clean();resolve(r)},fail:e=>{clean();reject(e)}})
   signal.addEventListener('abort',abort,{once:true})
   this.peer.write(Buffer.concat([head,body]))
  })
 }
}
