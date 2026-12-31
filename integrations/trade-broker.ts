// The private stdin is created by the desktop host. No listener, shell or URL input.
import {fstatSync} from 'node:fs'
import {Session} from '../packages/core/src/trade/session.js'
import {Ledger} from '../packages/core/src/trade/ledger.js'
import {shape} from '../packages/core/src/trade/types.js'

declare const LIVE_TRADING:boolean
process.umask(0o077)
if(process.execArgv.length||process.argv.length!==3||!fstatSync(0).isFIFO()||!fstatSync(1).isFIFO())process.exit(64)
const emit=(x:unknown)=>process.stdout.write(JSON.stringify(x)+'\n')
const app=new Session(new Ledger(process.argv[2]),LIVE_TRADING,(ref,message)=>emit({event:'notice',ref,message}))
// This frame follows opening and locking the private ledger. No request,
// order or account data is needed to tell the host it may begin querying.
emit({event:'ready',protocol:1})
const timer=setInterval(()=>void app.poll().catch(()=>emit({event:'unavailable'})),1000)
async function dispatch(line:string){
 let seq=0
 try{
  const x=JSON.parse(line)
  shape(x,'seq op value')
  if(!Number.isSafeInteger(x.seq)||x.seq<1)throw Error()
  seq=x.seq
  const data=x.op==='intent'?await app.intent(x.value):await app.control({op:x.op,value:x.value})
  emit({seq,data})
 }catch(e){
  emit({seq,error:e instanceof Error&&/^[\u4e00-\u9fff，。、]{2,40}$/.test(e.message)?e.message:'交易请求已拒绝'})
 }
}
let buffer=''
process.stdin.setEncoding('utf8')
try{
 for await(const chunk of process.stdin){
  buffer+=chunk
  let end
  while((end=buffer.indexOf('\n'))>=0){
   if(end>16384)throw Error()
   await dispatch(buffer.slice(0,end));buffer=buffer.slice(end+1)
  }
  if(buffer.length>16384)throw Error()
 }
}catch{process.exitCode=65}
finally{clearInterval(timer);app.close()}
