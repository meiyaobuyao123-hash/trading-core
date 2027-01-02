// The supervisor owns stdin. Secrets arrive only from the native helper on a separate FIFO.
import {fstatSync,writeSync,existsSync} from 'node:fs'
import {Socket} from 'node:net'
import {OpenDDesktop} from '../packages/core/src/trade/opend-desktop.js'
import {dirname} from 'node:path'
import {Funds} from '../packages/core/src/data/fund.js'
import {FundDesktop} from '../packages/core/src/trade/fund-desktop.js'
import {fundLock} from './fund-lock.js'
import {stateFile} from './providers.js'
import {credential} from './provider-native.js'
import {Session} from '../packages/core/src/trade/session.js'
import {Diagnostics,context,codes} from '../packages/core/src/trade/diagnostics.js'
import {Ledger} from '../packages/core/src/trade/ledger.js'
import {shape,LIVE_REVIEWED} from '../packages/core/src/trade/types.js'
import {address} from '../packages/core/src/trade/adapters/hyperliquid.js'
import {DesktopTrading} from '../packages/core/src/trade/desktop.js'
import {direct,type Wire} from '../packages/core/src/trade/adapters/transport.js'
import {ensure} from '../packages/core/src/market/metrics.js'

declare const LIVE_TRADING:boolean
declare const LOCAL_BINANCE_FIXTURE:string
declare const ISOLATED_MAINNET_MOCK:boolean
process.umask(0o077)
if(process.execArgv.length||process.argv.length!==3||!fstatSync(0).isFIFO()||!fstatSync(1).isFIFO())process.exit(64)
const emit=(x:unknown)=>process.stdout.write(JSON.stringify(x)+'\n')
const fifo=(n:number)=>{try{return fstatSync(n).isFIFO()}catch{return false}}
const demo=LIVE_TRADING&&fifo(14)&&fifo(15)
const vault=demo?new Socket({fd:14,readable:true,writable:false}):undefined
const db=new Ledger(process.argv[2])
const allowLive=LIVE_TRADING&&(LIVE_REVIEWED||typeof LOCAL_BINANCE_FIXTURE!=='undefined'&&typeof ISOLATED_MAINNET_MOCK!=='undefined'&&ISOLATED_MAINNET_MOCK)
const app=new Session(db,allowLive,(ref,message)=>{
 const real=db.active().some(g=>g.environment==='live'&&(ref===g.strategy||ref===g.account||ref==='license'))
 emit({event:'notice',ref,message:(real?'实盘，使用真实资金 · ':'')+message})
},demo)
let wire:Wire=direct
if(typeof LOCAL_BINANCE_FIXTURE!=='undefined'){
 const base=LOCAL_BINANCE_FIXTURE
 ensure(/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/.test(base))
 wire=(r,s)=>{
  const u=new URL(r.url)
  ensure(['https://fapi.binance.com','https://api.binance.com','https://api.hyperliquid.xyz'].includes(u.origin)||u.origin==='https://demo-fapi.binance.com'||u.origin==='https://demo-api.binance.com'||u.origin==='https://www.okx.com'||u.origin==='https://api.hyperliquid-testnet.xyz')
  return direct({...r,url:base+u.pathname+u.search},s)
 }
}
const diagnostics=new Diagnostics(db)
wire=diagnostics.observe(wire)
const stock=demo?new OpenDDesktop(app,db):undefined
const dataRoot=dirname(dirname(process.argv[2]))
let prefs:ReturnType<typeof stateFile>|undefined
const funds=demo&&allowLive&&typeof LOCAL_BINANCE_FIXTURE==='undefined'?new FundDesktop(db,()=>app.valid('fund'),work=>fundLock(dataRoot,async()=>{
 ensure(process.argv[1]==='/Applications/MoneyAgent.app/Contents/Resources/runtime/trading/pinned/trade-broker.mjs','请在安装的客户端操作')
 const flags=prefs??=stateFile(dataRoot,'external-holdings')
 const device=flags.get('device')
 ensure(flags.get('fund')&&typeof device==='string','请先在连接页扫码')
 const provider=new Funds((op,value)=>credential('fund',op,value),device)
 return provider.withWork(work)
}),wire):undefined
const connections=new Map<string,DesktopTrading>()
for(const platform of ['binance','okx','hyperliquid'] as const)for(const env of ['demo','live'] as const)
 connections.set(platform+'/'+env,new DesktopTrading(app,db,wire,platform,env))
let exchange=false
async function receive(desktop:DesktopTrading,restore:boolean,rotate=false){
 ensure(vault&&!exchange,'正在处理凭证')
 exchange=true
 try{
  const data=await new Promise<Buffer>((resolve,reject)=>{
   const parts:Buffer[]=[]
   let total=0
   const clear=()=>{clearTimeout(timer);vault.off('data',part);vault.pause();for(const b of parts)b.fill(0)}
   const timer=setTimeout(()=>{clear();reject(Error())},120000)
   function part(b:Buffer){
    total+=b.length;parts.push(b)
    if(total>16384){clear();reject(Error());return}
    if(b.includes(10)){const v=Buffer.concat(parts);clear();resolve(v)}
   }
   vault.on('data',part);vault.resume()
  })
  try{
   const value=JSON.parse(data.toString())
   if(rotate&&value?.cancelRenewal===true&&Object.keys(value).length===1)return {cancelled:true}
   if(!restore&&desktop.platform==='hyperliquid'){
    const bytes=Buffer.from(value.seed,'base64')
    try{ensure(bytes.length===32);const publicId=address(bytes);ensure(writeSync(15,publicId)===42)}
    finally{bytes.fill(0)}
   }
   const result=await (rotate?desktop.renew(value):desktop.credentials(value,restore))
   if(!restore)writeSync(15,Buffer.of(1))
   return result
  }catch(e){
   if(!restore)writeSync(15,Buffer.of(0))
   throw e
  }finally{data.fill(0)}
 }finally{exchange=false}
}
emit({event:'ready',protocol:1})
// Solely the private supervisor protocol may enter this barrier.
let freezing=false
const pausedForUpdate=()=>freezing||existsSync(dirname(process.argv[2])+'/install-pending')
for(const connection of connections.values())connection.restoringUpdate=pausedForUpdate
async function verifyIdle(){
 for(let i=0;i<50&&(exchange||pending.size>1);i++)await new Promise(done=>setTimeout(done,100))
 ensure(!exchange&&pending.size<=1,'交易操作进行中，请稍后更新')
 await tick

 ensure(!(db.get<{pending:boolean}[]>('fund/events')??[]).some(x=>x.pending),'请先核对未完成的基金订单')
 for(const c of connections.values())ensure(!c.state()||c.state()?.phase==='ready','请先处理尚未完成的开通或停用')
 ensure(!db.db.prepare("SELECT 1 FROM prefs WHERE id LIKE 'trial/%' AND json_extract(body,'$.phase') NOT IN ('done','start') LIMIT 1").get(),'请先核对试单结果')
 return app.freezeForUpdate()
}
let last=0
let tick:Promise<void>|undefined
const timer=setInterval(()=>{
 if(tick||pausedForUpdate())return
 void funds?.poll().catch(()=>{})
 tick=(db.get('update/trades')?app.resumeAfterUpdate():app.poll()).then(()=>{},()=>{if(Date.now()-last>30000){last=Date.now();emit({event:'unavailable'})}}).finally(()=>{tick=undefined})
},1000)
function dispatch(line:string){return context.run({},()=>dispatchOne(line))}
async function dispatchOne(line:string){
 let seq=0
 try{
  const x=JSON.parse(line)
  shape(x,'seq op value')
  ensure(Number.isSafeInteger(x.seq)&&x.seq>0)
  seq=x.seq
  let data
  if(x.op==='updateFreeze'){
   freezing=true
   try{data=await verifyIdle()}catch(e){freezing=false;throw e}
  }else if(x.op==='updateResume'){try{data=await app.resumeAfterUpdate()}finally{freezing=false}}
  else if(x.op==='sleepStatus'){
   const running=db.active()
   data={hold:running.some(g=>!!g.local||g.kind!=='single'||!!db.get('local/'+g.strategy)),
    exposed:running.some(g=>g.environment==='live'),fills:running.filter(g=>g.environment==='live').flatMap(g=>db.rows(g.strategy)
     .filter(o=>Number(o.response.filled)>0).map(o=>({symbol:g.symbol,id:o.id,qty:o.response.filled}))).slice(-50)}
  }
  else if(pausedForUpdate()&&!['status','orders','ticket'].includes(x.op)&&
     !(x.op==='desktop'&&['binding','load','rotation'].includes(x.value?.op)))throw Error('正在核对更新，请稍候')
  else if(x.op==='draftMarkets'){
   const summary=stock?await stock.action({step:'state'}) as {markets:{market:string}[]}:undefined
   data={fund:!!funds&&!!db.get('fund/caps'),futu:summary?.markets.map(m=>m.market)??[]}
  }
  else if(x.op==='fund'&&funds)data=await funds.action(x.value)
  else if(x.op==='stock'&&stock)data=await stock.action(x.value)
  else if(['status','orders','ticket','wake','programNext','programSend'].includes(x.op))data=await app.control({op:x.op,value:x.value})
  else{
   ensure(demo&&x.op==='desktop')
   const {op,body,platform='binance',environment='demo'}=x.value
   ensure(platform==='binance'||platform==='okx'||platform==='hyperliquid')
   ensure(environment==='demo'||environment==='live'&&allowLive)
   const desktop=connections.get(platform+'/'+environment)
   ensure(desktop)
   if(op==='diagnostics')data=diagnostics.page(body?.before)
   else if(op==='load'||op==='authorize'||op==='renew')data=await receive(desktop,op==='load',op==='renew')
   else{
    data=await desktop.action(op,body)
    if(op==='disable')writeSync(15,Buffer.of(2))
   }
  }
  emit({seq,data})
 }catch(e){
  const reason=context.getStore()?.reason
  if(e instanceof Error&&['请在 OpenD 中解锁交易，然后点重试','没有找到 OpenD，请先打开','OpenD 还没有登录','OpenD 连接中断，请核对委托'].includes(e.message))return void emit({seq,error:e.message})
  if(e instanceof Error&&/^(?:总投入|单笔|杠杆|策略数|当日亏损) [0-9.]+，上限 [0-9.]+，请去修改限额$|^紧急：(binance|hyperliquid|okx) ETH 买入 [0-9.]+，试单收尾未确认，请再次处理或到平台核对$/.test(e.message))return void emit({seq,error:e.message})
  emit({seq,error:reason?codes[reason]:e instanceof Error&&/^[\u4e00-\u9fff，。、：]{2,48}$/.test(e.message)?e.message:'交易请求已拒绝'})}
}
let buffer=''
const pending=new Set<Promise<void>>()
process.stdin.setEncoding('utf8')
try{
 for await(const chunk of process.stdin){
  buffer+=chunk
  let end
  while((end=buffer.indexOf('\n'))>=0){
   ensure(end<=16384&&pending.size<128)
   const job=dispatch(buffer.slice(0,end));buffer=buffer.slice(end+1)
   pending.add(job);void job.finally(()=>pending.delete(job))
  }
  ensure(buffer.length<=16384)
 }
}catch{process.exitCode=65}
finally{
 clearInterval(timer)
 await Promise.allSettled([...pending,tick])
 await app.drain()
 vault?.destroy()
 app.close()
}
