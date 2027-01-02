import {test,expect} from 'vitest'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {OpenDDesktop} from '../src/trade/opend-desktop.js'
import {Ledger} from '../src/trade/ledger.js'
import {Session} from '../src/trade/session.js'
import {advance} from '../src/strategy/program.js'
async function run(body:(x:any)=>Promise<void>){
 const db=new Ledger(':memory:'),s=new Session(db,true,()=>{},true),ui=new OpenDDesktop(s,db)
 const children:ReturnType<typeof fork>[]=[]
 try{
  const act=(x:object)=>ui.action(x) as Promise<any>
  await s.control({op:'ticket',value:{state:'ACTIVE',device:'d'.repeat(32),features:[],deadline:null,offlineUntil:Date.now()+90000,floor:Date.now()}})
  async function connect(market='US',environment='demo',lock=false){
   const p=fork('scripts/opend-demo.mjs',['--loopback-sim','--flat',...(market==='HK'?['--hk']:[])],{stdio:['ignore','ignore','pipe','ipc'],env:{},execArgv:[]})
   children.push(p)
   const [{port}]=await once(p,'message')
   const set=async(v:object)=>{const m=once(p,'message');p.send(v);return (await m)[0]}
   if(environment==='live'&&!lock)await set({unlocked:true})
   const {accounts}=await act({step:'list',port,market})
   const {ref}=accounts.find((a:any)=>a.environment===environment&&a.market===market)
   const {nonce}=await act({step:'select',port,environment,market,ref,limits:[300,1000,50,1,3],code:market==='US'?'AAPL':'00700'})
   const r=await act({step:'trial',nonce,approved:true,market})
   expect(r).toMatchObject({connected:true,market,environment})
   return set
  }
  const place=async(x:object)=>{
   const q=await act({step:'preview',market:'US',code:'AAPL',...x})
   return act({step:'buy',market:'US',nonce:q.nonce,approved:true})
  }
  const buy=()=>place({amount:'200',stopPct:5,price:'100',draft:'a/1'})
  const tick=async()=>{const q=(await s.scheduler.next())!;expect(q).toBeTruthy();await s.scheduler.send(q.ref,advance(q.tick))}
  await body({db,s,ui,act,connect,place,buy,tick})
 }finally{s.close();for(const p of children)if(p.connected)p.disconnect()}
}
test('OpenD US and HK separate market and limit slots, trial blocked until platform unlocked',()=>run(async({act,connect})=>{
 await expect(connect('US','live',true)).rejects.toThrow()
 await connect('HK');await connect()
 expect((await act({step:'state'})).markets.map((m:any)=>m.market)).toEqual(['US','HK'])
 await act({step:'disable',market:'HK'})
 expect((await act({step:'state'})).markets).toEqual([{market:'US',connected:true,environment:'demo'}])
}))
test('OpenD approved stock card, after-hours refusal, reconnect, partial exit and liquidation',()=>run(async({connect,place,buy})=>{
 const set=await connect()
 await set({regular:false});await expect(buy()).rejects.toThrow('开盘后')
 await set({regular:true});await set({unplug:true})
 await new Promise(r=>setTimeout(r,50))
 expect((await buy()).result.state).toBe('filled')
 await expect(buy()).rejects.toThrow('已经使用')
 expect((await place({closePct:50})).result.state).toBe('filled')
 expect((await set({})).inventory).toBe(1)
 expect((await place({closePct:100})).result.state).toBe('filled')
 expect((await set({})).inventory).toBe(0)
}))
test('OpenD two confirmed lots from one recurring approval',()=>run(async({db,s,connect,place,tick})=>{
 const set=await connect()
 await place({price:'100',stop:'95',schedule:{kind:'recurring',symbol:'US.AAPL',market:'us_stock',every:'hours',hours:1,times:2,amount:151}})
 await tick()
 expect((await set({})).inventory).toBe(1)
 const id=db.active()[0].strategy
 const rec=s.scheduler.read(id);rec.c.next=Date.now()-10;db.set('program/'+id,rec)
 await tick()
 expect((await set({})).inventory).toBe(2)
}))
test('OpenD trailing stop tightens existing position',()=>run(async({db,connect,place,buy,tick})=>{
 const set=await connect()
 await buy()
 await place({schedule:{kind:'trailing',symbol:'US.AAPL',market:'us_stock',trailPct:3}})
 await set({mark:110})
 await tick()
 expect(Number(db.active()[0].stop)).toBeGreaterThan(95)
}))
test('OpenD GTC explicitly rejected, DAY stop renewed after expiry',()=>run(async({s,connect,buy})=>{
 const set=await connect('US','live')
 await set({denyGtc:true})
 expect((await buy()).result.state).toBe('filled')
 expect(await set({})).toMatchObject({inventory:2,gtcCount:1,dayCount:1})
 await set({expireDay:true,regular:false})
 await s.poll(true)
 expect(await set({})).toMatchObject({dayCount:1})
 await set({preOpen:true})
 await s.poll(true)
 expect(await set({})).toMatchObject({inventory:2,gtcCount:2,dayCount:2})
}))
