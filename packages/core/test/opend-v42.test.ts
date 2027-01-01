import {test,expect} from 'vitest'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {localDemoOpenD} from '../src/trade/adapters/opend-orders.js'
import {setTimeout as delay} from 'node:timers/promises'
test('local OpenD: isolated session heartbeats, masked selection, order restrictions and reversal',async()=>{
 const p=fork('scripts/opend-demo.mjs',['--loopback-sim'],{stdio:['ignore','ignore','pipe','ipc'],env:{},execArgv:[]})
 const set=async(v:object)=>{const m=once(p,'message');p.send(v);return (await m)[0]}
 const signal=AbortSignal.timeout(8500)
 try{
  const [{port}]=await once(p,'message')
  await set({heartbeat:true})
  const d=await localDemoOpenD(port,signal)
  const a=await d.list()
  expect(a.map(x=>x.suffix)).toEqual(['123','6789'])
  const header=d.select(a[0].ref,'demo')
  expect(()=>d.select(a[1].ref,'live')).toThrow()
  await delay(2750)
  expect((await set({probe:true})).beats).toBeGreaterThanOrEqual(2)
  expect(await d.inspect('AAPL')).toMatchObject({regular:true,qty:8,lot:1,step:0.01})
  const submit=(qty:number)=>d.rpc(2202,{header,packetID:d.packet(),trdSide:1,qty,code:'AAPL',orderType:1,price:100,timeInForce:0,fillOutsideRTH:false,remark:'sample'+qty},signal)
  await expect(submit(.5)).rejects.toThrow()
  await set({regular:false})
  expect((await d.inspect('AAPL')).regular).toBe(false)
  expect((await submit(1)).retType).toBe(-1)
  await set({regular:true})
  expect((await submit(7)).retType).toBe(0)
  const status=async()=> (await d.rpc(2201,{header},signal)).s2c.orderList.at(-1).orderStatus
  expect(await status()).toBe(10)
  await set({reverse:true});expect(await status()).toBe(24)
  d.close()
 }finally{p.disconnect()}
},9500)

import {OpenDDesktop} from '../src/trade/opend-desktop.js'
import {Ledger} from '../src/trade/ledger.js'
import {Session} from '../src/trade/session.js'
test('native stock binding requires explicit trial and separate order approval',async()=>{
 const p=fork('scripts/opend-demo.mjs',['--loopback-sim','--flat'],{stdio:['ignore','ignore','pipe','ipc'],env:{},execArgv:[]})
 const db=new Ledger(':memory:'),s=new Session(db,true,()=>{},true),ui=new OpenDDesktop(s,db)
 try{
  const [{port}]=await once(p,'message')
  await s.control({op:'ticket',value:{state:'ACTIVE',device:'d'.repeat(32),features:[],deadline:null,offlineUntil:Date.now()+90000,floor:Date.now()}})
  const {accounts}=await ui.action({step:'list',port}) as any
  const select={step:'select',port,environment:'demo',market:'US',ref:accounts[0].ref,limits:[300,1000,50,1,3],code:'AAPL'}
  const {nonce}=await ui.action(select) as any
  await expect(ui.action({step:'trial',nonce:'no',approved:true})).rejects.toThrow()
  await expect(ui.action({step:'trial',nonce,approved:true})).resolves.toMatchObject({connected:true})
  const draft=await ui.action({step:'preview',code:'AAPL',qty:1,price:'100',stop:'95'}) as any
  expect(db.grants()).toHaveLength(0)
  await expect(ui.action({step:'buy',nonce:draft.nonce,approved:false})).rejects.toThrow()
  const buy={step:'buy',nonce:draft.nonce,approved:true}
  const r=await ui.action(buy)
  expect(r).toMatchObject({result:{state:'filled'}})
  await expect(ui.action(buy)).rejects.toThrow()
  await expect(ui.action({step:'disable'})).rejects.toThrow()
  const g=db.active()[0]
  expect(db.get('local/'+g.strategy)).toBe(true)
  await s.control({op:'manage',value:{op:'close',strategy:g.strategy}})
  expect(s.owned(g).qty.toFixed()).toEqual('0')
 }finally{s.close();p.disconnect()}
},9500)
