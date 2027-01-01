import {expect,it,vi} from 'vitest'
import {Scheduler} from '../../src/trade/scheduler.js'
import {compile,advance} from '../../src/strategy/program.js'
import {Ledger} from '../../src/trade/ledger.js'
import {TradeBroker} from '../../src/trade/broker.js'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {connect} from 'node:net'
import {Futu,orderPhase} from '../../src/trade/adapters/futu.js'
import {day} from '../../src/trade/types.js'
import {createPrivateKey} from 'node:crypto'
import {pack} from '../../src/data/opend.js'
import {OrderStream,negotiateOpenD,localDemoOpenD} from '../../src/trade/adapters/opend-orders.js'

it('status 7.2, expiry and market dates',()=>{
 for(const n of [0,1,2]){
  expect(orderPhase(n,10000,0)).toBe('pending')
  expect(orderPhase(n,10001,0)).toBe('unknown')
 }
 for(const n of [12,13]){
  expect(orderPhase(n,20000,0)).toBe('pending')
  expect(orderPhase(n,20000,1)).toBe('partial')
 }
 for(const [s,v] of Object.entries({3:'rejected',4:'unknown',5:'pending',10:'partial',11:'filled',14:'cancelled',15:'cancelled',21:'rejected',22:'expired',23:'expired',24:'unknown',111:'unknown'}))
  expect(orderPhase(Number(s),0,0)).toBe(v)
 const at=Date.parse('2026-12-31T22:00:00Z')
 expect(day(at,'HK')).toBe('2027-01-01');expect(day(at,'US')).toBe('2026-12-31')
})
it.each([false,true])('OpenD TCP: loopback demo %s, 2202, 2201, individual 2205, partial confirmation, baseline and rejection',async clear=>{
 const child=fork(new URL('../../../../scripts/opend-demo.mjs',import.meta.url),clear?['--loopback-sim']:[],{env:{},execArgv:[],silent:true})
 let client:OrderStream|undefined
 try{
  const [{port,fixture}]=await once(child,'message')
  if(!clear){
  const plain=connect(port,'127.0.0.1')
  const hello=pack(1001,1,{clientVer:151,clientID:'MoneyAgent',packetEncAlgo:-1,recvNotify:false})
  let returned=false
  plain.on('data',()=>{returned=true})
  plain.write(hello)
  await once(plain,'close')
  expect(returned).toBe(false)
  }
  const stream=client=clear?await localDemoOpenD(port,AbortSignal.timeout(3000)):await negotiateOpenD(port,createPrivateKey({key:Buffer.from(fixture),type:'pkcs1',format:'der'}),AbortSignal.timeout(3000))
  const originals=new Map()
  let now=Date.now(),price='100'
  const db=new Ledger(':memory:')
  const status=async()=>{const done=once(child,'message');child.send('status');return (await done)[0]}
  const api=new Futu({target:(id:string)=>originals.get(id)??db.find(id),time:()=>now,
   position:async()=>String((await status()).inventory-8),
   snapshot:async g=>({platform:g.platform,market:g.market,environment:g.environment,symbol:g.symbol,account:g.account,
    price,tick:'0.01',step:'1',minimum:'1',at:now,rulesAt:now,serverTime:now,authorized:true,tradable:true,available:String((await status()).cash)})},{live:false,localStream:clear?stream:undefined,encrypted:!clear,plainRefused:true,unlocked:false,
   account:'123',market:'US',lot:1,instrument:'equity',regular:()=>true,packet:()=>stream.packet(),rpc:stream.rpc.bind(stream)})
  const grant:any={platform:'futu',market:'US',symbol:'US.AAPL',environment:'demo',strategy:'tcp'}
  const signal=AbortSignal.timeout(4500)
  async function send(qty:number,price:number,side='buy',target?:string){
   const id='ma'+String(originals.size+1).padStart(28,'0')
   const order:any={id,stamp:Date.now(),intent:{purpose:target?'cancel':side==='buy'?'open':'reduce',qty:String(qty),price:String(price),side,strategy:'tcp',target}}
   order.response=await api.place(grant,order,signal)
   originals.set(id,order);return order
  }
  await expect(stream.rpc(2205,{header:{trdEnv:0,trdMarket:2},modifyOrderOp:2,forAll:true},signal)).rejects.toThrow()
  const far=await send(1,90)
  expect(far.response.state).toBe('pending')
  expect((await send(1,90,'buy',far.id)).response.state).toBe('cancelled')
  const partial=await send(7,100)
  expect(partial.response).toMatchObject({state:'partial',filled:'2'})
  await send(7,100,'buy',partial.id)
  expect(await api.lookup(grant,partial)).toMatchObject({state:'cancelled',filled:'2'})
  expect((await send(100,100)).response.state).toBe('rejected')
  expect((await send(2,100,'sell')).response).toMatchObject({state:'filled',filled:'2'})
  const stats=once(child,'message');child.send('status')
  expect((await stats)[0]).toEqual({inventory:8,cash:5000,count:3})
  const notes:string[]=[]
  const broker=new TradeBroker(db,{time:()=>now,active:()=>true,enabled:()=>true,venue:()=>api,wait:async n=>{now+=n},notify:(_id,message)=>notes.push(message)},false)
  const g={...grant,version:1,account:'a'.repeat(32),hash:'c'.repeat(64),side:'buy',leverage:1,capital:'300',single:'300',expires:now+60000,deviation:'0.02',
   purpose:['open','protect','cancel','reduce'],stop:'97',kind:'single',orderType:'limit',tif:'GTC'}
  broker.confirm(g)
  const m={strategy:'tcp',symbol:g.symbol,version:1,purpose:'open',side:'buy',price:'100',qty:'1',level:0,round:0,attempt:0,orderType:'limit',tif:'GTC'} as const
  expect((await broker.submit(m)).state).toBe('filled')
  expect(db.get('local/tcp')).toBe(true)
  await broker.manage('tcp','changeStop','98')
  price='97.9';now+=2100
  await broker.reconcile('tcp')
  expect((await status()).inventory).toBe(9)
  now+=2100
  await broker.reconcile('tcp')
  expect((await status()).inventory).toBe(8)
  expect(broker.position(g).qty.isZero()).toBe(true)
  expect(db.rows('tcp').map(r=>r.intent.purpose)).toEqual(['open','reduce'])
  expect(notes.some(n=>n.includes('本机止损成交'))).toBe(true)
  // Only the injected clock advances. No real OpenD process is used.
  price='100'
  now=+new Date(2026,11,15,9,0)
  const clock=vi.spyOn(Date,'now').mockImplementation(()=>now)
  try{
   const id='regular'
   const recurring={...g,strategy:id,kind:'recurring',capital:'300',single:'150',expires:now+5*86400000}
   broker.confirm(recurring)
   const make=()=>new Scheduler(db,broker,()=>api,()=>true,(_id,message)=>notes.push(message))
   const work=make()
   const program=compile('recurring',{amount:150,every:'day',time:'10:30',times:2},now)
   work.attach(recurring,program,'模拟定投')
   expect(await work.next()).toBeNull()
   const buy=async(s:Scheduler)=>{
    const t=await s.next()
    expect(t?.tick.id).toBe(id)
    const m=advance(t!.tick)
    expect(m.order).toMatchObject({orderType:'limit',tif:'GTC',qty:'1'})
    const initial=await status()
    await expect(s.send(t!.ref,{...m,order:{...m.order!,orderType:'market',tif:'IOC'}})).rejects.toThrow(/意图和授权不符/)
    expect(await status()).toEqual(initial)
    const checked=await s.next()
    await s.send(checked!.ref,advance(checked!.tick))
    expect(db.get('local/'+id)).toBe(true)
    expect(await s.next()).toBeNull()
   }
   now=work.read(id)!.c.next
   await buy(work)
   await work.manage(id,'pause')
   now=work.read(id)!.c.next
   const resumed=make()
   expect(await resumed.next()).toBeNull()
   await resumed.manage(id,'continue')
   await buy(resumed)
   expect(resumed.read(id)!.c.finished).toBe(true)
   expect((await status()).inventory).toBe(10)
   await broker.manage(id,'close')
   expect((await status()).inventory).toBe(8)
   expect(broker.position(recurring).qty.isZero()).toBe(true)
  }finally{clock.mockRestore()}
  db.close()
 }finally{client?.close();child.kill()}
})

it('OpenD encrypted reconnect checks the original remark before deciding whether an order exists',async()=>{
 const child=fork(new URL('../../../../scripts/opend-demo.mjs',import.meta.url),[],{env:{},execArgv:[],silent:true})
 let stream:OrderStream|undefined
 try{
  const [{port,fixture}]=await once(child,'message')
  const identity=createPrivateKey({key:Buffer.from(fixture),type:'pkcs1',format:'der'})
  const reconnect=async()=>{
   stream?.close()
   const tcp=stream=await negotiateOpenD(port,identity,AbortSignal.timeout(2000))
   return new Futu({time:Date.now} as any,{live:false,encrypted:true,plainRefused:true,unlocked:false,account:'123',market:'US',lot:1,instrument:'equity',regular:()=>true,packet:()=>tcp.packet(),rpc:tcp.rpc.bind(tcp)})
  }
  const snapshot=async(drop?:string)=>{const done=once(child,'message');child.send({drop});return (await done)[0]}
  const g:any={platform:'futu',market:'US',symbol:'US.AAPL',environment:'demo',strategy:'tcp'}
  let link=await reconnect()
  for(const drop of ['before','after']){
   const baseline=await snapshot(drop)
   const row:any={id:'ma'+(drop==='after'?'2':'1').repeat(28),stamp:Date.now(),intent:{purpose:'open',side:'buy',qty:'1',price:'100',strategy:'tcp'}}
   await expect(link.place(g,row,AbortSignal.timeout(2000))).rejects.toThrow()
   link=await reconnect()
   const recovered=await link.lookup(g,row)
   if(drop==='before')expect(recovered).toBeNull()
   else expect(recovered).toMatchObject({state:'filled',filled:'1',avg:'100'})
   expect(await link.lookup(g,row)).toEqual(recovered)
   const delta=drop==='after'?1:0
   expect(await snapshot()).toEqual({count:baseline.count+delta,inventory:baseline.inventory+delta,cash:baseline.cash-100*delta})
  }
 }finally{stream?.close();child.kill()}
})
