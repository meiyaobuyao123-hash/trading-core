import {it,expect} from 'vitest'
import {fixture} from './sim15.js'
import {initial,reviewLevels} from '../src/trade/types.js'
import {TradeBroker} from '../src/trade/broker.js'
import D from 'decimal.js'

function spot(){
 const f=fixture('binance',':memory:',true)
 Object.assign(f.grant,{market:'spot',kind:'dca',local:true})
 f.broker.db.limits('crypto',[500,2000,200,3,10])
 f.broker.confirm(f.grant)
 f.rules.step='0.001'
 const place=f.api.place.bind(f.api)
 f.api.place=async (g,r,s)=>{
  const locked=f.calls.filter(c=>c.intent.purpose==='protect'&&f.remote.get(c.id)?.state==='pending').reduce((n,c)=>n.add(c.intent.qty),new D(0))
  if(['reduce','protect'].includes(r.intent.purpose)&&new D(f.state.qty).sub(locked).lt(r.intent.qty))return initial('rejected')
  return place(g,r,s)
 }
 return f
}
it('P1 fee paid out of inventory is not sellable, even with pre-existing coins',async()=>{
 const f=spot(),place=f.api.place
 f.state.qty='0.5'
 f.api.place=async(g,r,s)=>{
  const result=await place(g,r,s)
  if(r.intent.purpose==='open'){
   f.state.qty=new D(f.state.qty).sub('0.002').toFixed()
   return {...result,fee:'0.02',baseFee:'0.002'}
  }
  return result
 }
 await f.broker.submit(f.intent)
 expect(f.calls[1].intent.qty).toBe('1.998')
 expect(await f.broker.reconcile('s1')).toBe(true)
 await f.broker.submit({...f.intent,round:3})
 expect(f.calls.at(-1)?.intent.qty).toBe('3.996')
})
it('P1 actual inventory caps protection and rounds down',async()=>{
 const f=spot()
 f.api.position=async()=>'1.9987'
 await f.broker.submit(f.intent)
 expect(f.calls[1].intent.qty).toBe('1.998')
})
it('P2 cancel locked spot protection before replacement, restore on failure',async()=>{
 const f=spot()
 await f.broker.submit(f.intent)
 await f.broker.submit({...f.intent,round:1})
 expect(f.calls.map(r=>r.intent.purpose)).toEqual(['open','protect','open','cancel','protect'])
 expect(f.calls[4].intent.qty).toBe('4')
 f.state.reject=3
 await f.broker.submit({...f.intent,round:2})
 expect(f.calls.at(-1)?.intent).toMatchObject({qty:'4',purpose:'protect'})
 expect(f.remote.get(f.calls.at(-1)!.id)?.state).toBe('pending')
 expect(f.notes.join()).toContain('紧急')
})
for(const scenario of ['full','partial','reject'])it('P2 release spot lock before sale and re-protect '+scenario,async()=>{
 const f=spot()
 await f.broker.submit(f.intent)
 const place=f.api.place
 f.state.partial=scenario==='partial'
 f.api.place=async(g,r,s)=>r.intent.purpose==='reduce'&&scenario==='reject'?initial('rejected'):place(g,r,s)
 const result=await f.broker.submit({...f.intent,side:'sell',purpose:'reduce'})
 expect(f.calls[2]?.intent.purpose).toBe('cancel')
 expect(result.state).toBe(scenario==='full'?'filled':scenario==='partial'?'partial':'rejected')
 const remaining=f.calls.filter(c=>c.intent.purpose==='protect'&&f.remote.get(c.id)?.state==='pending')
 expect(remaining.map(r=>r.intent.qty)).toEqual(scenario==='full'?[]:[scenario==='partial'?'1':'2'])
})
it('P3 urgent exit quantizes the three 1/2/5 percent prices',async()=>{
 const f=fixture('okx');f.state.reject=3
 const snap=f.api.snapshot,place=f.api.place,prices:string[]=[]
 let n=0
 f.api.snapshot=async g=>({...await snap(g),price:n++?'9.98765':'10'})
 f.api.place=async(g,r,s)=>{
  if(r.intent.purpose==='reduce'){
   prices.push(r.intent.price)
   if(prices.length<3)return initial('rejected')
  }
  return place(g,r,s)
 }
 await f.broker.submit(f.intent)
 expect(prices).toEqual(['9.88','9.78','9.48'])
 expect(f.state.qty).toBe('0')
})
it('P4 round both protection prices before confirmation, never widen loss',()=>{
 expect(reviewLevels('buy','0.05','8.123','11.123')).toEqual({stop:'8.15',takeProfit:'11.1'})
 expect(reviewLevels('sell','0.05','11.123','8.123')).toEqual({stop:'11.1',takeProfit:'8.15'})
})
it('P4 invalid tick blocks the opening before submitting',async()=>{
 const f=fixture('binance',':memory:',true);f.broker.db.limits('crypto',[500,2000,200,3,10])
 f.broker.confirm({...f.grant,stop:'8.123'})
 await expect(f.broker.submit(f.intent)).rejects.toThrow(/精度/)
 expect(f.calls).toHaveLength(0)
})
it('P9 isolated margin is a prerequisite, once per grant',async()=>{
 const f=fixture('binance')
 const actions:string[]=[]
 const place=f.api.place
 Object.assign(f.api,{isolate:async()=>{actions.push('isolate')}})
 f.api.place=async(g,r,s)=>{actions.push(r.intent.purpose);return place(g,r,s)}
 await f.broker.submit(f.intent);await f.broker.submit({...f.intent,round:1})
 expect(actions[0]).toBe('isolate')
 expect(actions.filter(x=>x==='isolate')).toHaveLength(1)
})
it('P9 no opening if leverage setup is refused',async()=>{
 const f=fixture('binance')
 Object.assign(f.api,{isolate:async()=>{throw Error('逐仓设置失败')}})
 await expect(f.broker.submit(f.intent)).rejects.toThrow()
 expect(f.calls).toHaveLength(0)
})
it('P10 independent lanes across accounts, risk reduction before pending increases',async()=>{
 const f=fixture('binance'),h=fixture('okx')
 let release!:()=>void,started!:()=>void
 const hold=new Promise<void>(r=>release=r), entered=new Promise<void>(r=>started=r)
 const slow={...f.api,place:async(...args:Parameters<typeof f.api.place>)=>{started();await hold;return f.api.place(...args)}}
 const b=new TradeBroker(f.broker.db,{...f.host,venue:g=>g.platform==='binance'?slow:h.api},true)
 b.confirm({...h.grant,strategy:'s2'})
 const a=b.submit(f.intent)
 await entered
 const c=b.submit({...h.intent,strategy:'s2'})
 const ready=await Promise.race([c.then(()=>true),new Promise(r=>setTimeout(()=>r(false),350))])
 const next=b.submit({...f.intent,round:1})
 const sell=b.submit({...f.intent,purpose:'reduce',side:'sell',qty:'1'})
 release()
 await Promise.all([a,c,next,sell])
 expect(ready).toBe(true)
 expect(f.calls.filter(x=>x.intent.purpose!=='protect'&&x.intent.purpose!=='cancel').map(x=>x.intent.purpose)).toEqual(['open','reduce','open'])
})
it('P12 and P13 extra inventory respected, ended strategy cannot block reuse',async()=>{
 const f=spot();f.state.qty='0.5'
 await f.broker.submit(f.intent)
 expect(await f.broker.reconcile('s1')).toBe(true)
 await f.broker.submit({...f.intent,purpose:'reduce',side:'sell'})
 expect(f.state.qty).toBe('0.5')
 f.broker.confirm({...f.grant,strategy:'s2'})
 await f.broker.submit({...f.intent,strategy:'s2'})
 expect(await f.broker.reconcile('s1')).toBe(true)
 expect((await f.broker.submit({...f.intent,strategy:'s2',round:2})).state).toBe('filled')
})
it('P14 late fee on partial fill is idempotent and IOC remainder is not manual cancellation',async()=>{
 const f=fixture('hyperliquid');f.state.partial=true
 const p=f.api.place
 f.api.place=async(g,row,s)=>({...await p(g,row,s),fee:'0'})
 await f.broker.submit(f.intent)
 const id=f.calls[0].id
 f.remote.set(id,{state:'partial',filled:'1',avg:'10',fee:'0.0045'})
 expect(await f.broker.reconcile('s1')).toBe(true)
 await f.broker.reconcile('s1')
 f.remote.set(id,{state:'cancelled',filled:'1',avg:'10',fee:'0'})
 expect(await f.broker.reconcile('s1')).toBe(true)
 expect(f.broker.db.find(id)?.response).toMatchObject({state:'cancelled',fee:'0.0045'})
 expect(f.broker.db.db.prepare('SELECT loss FROM daily').get()?.loss).toBe('0.0045')
 expect(f.broker.db.getGrant('s1').stopped).toBe(false)
})

import {Book} from '../src/strategy/book.js'
import {Strategy} from '../src/strategy/engine.js'
it('P15 only explicitly chosen Futu shares get a confirmation draft, never A shares',async()=>{
 const b=new Book(':memory:')
 try{
  const s=new Strategy(b,async()=>({at:Date.now(),mark:'100',source:'富途'}) as any,undefined,(async()=>({bids:[],asks:[]})) as any)
  const req={session:'abc',lines:['用富途买 1 股 AAPL，限价 100，止损 95'],args:{symbol:'AAPL',market:'us_stock',kind:'single',orderType:'limit',action:'buy',limitPrice:100,stopLossPrice:95,amount:100,executionPlatform:'futu'}}
  const result:any=await s.request('draft_order',req)
  expect(result.draftId).toBeTruthy()
  expect(b.get(result.draftId)).toMatchObject({state:'待确认',executionPlatform:'futu',fields:{symbol:'US.AAPL'}})
  expect(b.list('strategies')).toHaveLength(0)
  await expect(s.make('order',{...req.args,market:'cn_stock',symbol:'600000.SH'},'abc',req.lines)).rejects.toThrow(/A 股/)
 }finally{b.close()}
})

it('错9 marks changes once across local midnight and cancels the mark at settlement',async()=>{
 const {broker,grant,intent,rules,state}=fixture('binance')
 broker.db.limits('crypto',[50,200,1,1,3])
 await broker.submit(intent)
 const {day}=await import('../src/trade/types.js')
 const key=()=> 'loss/'+day(state.now)+'/crypto'
 const loss=()=>Number(broker.db.db.prepare("SELECT loss FROM daily WHERE day=? AND bucket='crypto/live'").get(day(state.now))?.loss??0)
 rules.price='9.4'
 await broker.reconcile(grant.strategy)
 expect(loss()).toBeCloseTo(1.21)
 expect(broker.db.get(key())).toBe(true)
 await broker.reconcile(grant.strategy)
 expect(loss()).toBeCloseTo(1.21)
 state.now+=86400000
 rules.price='9.2'
 await broker.reconcile(grant.strategy)
 expect(loss()).toBeCloseTo(.4)
 expect(broker.db.get(key())).not.toBe(true)
 await broker.submit({...intent,side:'sell',purpose:'reduce',price:'9.2'})
 expect(loss()).toBeCloseTo(.41)
 broker.db.close()
})
