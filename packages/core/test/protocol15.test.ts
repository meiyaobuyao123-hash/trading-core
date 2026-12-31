import {expect,it,describe,beforeEach,afterEach,vi} from 'vitest'
import {venues} from '../src/trade/types.js'
import {fixture} from './sim15.js'
import {withPlatform} from './protocol15.js'

for(const platform of venues)describe('adapter ⇄ '+platform,()=>{
 const fund=platform==='fund'
 let f:ReturnType<typeof fixture>,m:Awaited<ReturnType<typeof withPlatform>>
 beforeEach(async()=>{
  vi.stubGlobal('fetch',vi.fn(()=>{throw Error('No network in the exchange doubles')}))
  f=fixture(platform);m=await withPlatform(platform,f)
 })
 afterEach(()=>{
  try{
   expect(fetch).not.toHaveBeenCalled()
   expect(m.book.unsupported).toBe(0)
  }finally{
   m?.venue.destroy?.();f?.broker.db.close();vi.unstubAllGlobals()
  }
 })
 const open=()=>f.broker.submit(f.intent)
 const check=()=>f.broker.reconcile(f.grant.strategy)
 const increase=()=>f.broker.submit({...f.intent,round:2})
 const active=()=>m.book.all.filter(a=>a.kind==='stop'&&a.phase==='pending')
 const cancel=()=>f.broker.submit({...f.intent,purpose:'cancel',target:f.broker.db.rows('s1')[0].id})
 it('01 duplicate confirmations produce one order and timely protection or one fund receipt',async()=>{
  const responses=await Promise.all([open(),open(),open()])
  expect(responses.map(x=>x.state)).toEqual(Array(3).fill(fund?'pending':'filled'))
  const buys=m.book.all.filter(a=>a.kind==='buy')
  expect(buys).toHaveLength(1)
  expect(await check()).toBe(true)
  if(fund){
   expect(m.book.sends).toBe(1)
   expect(responses[0].external).toBe(String(buys[0].no))
   await expect(increase()).rejects.toThrow()
  }else{
   expect(active()).toHaveLength(1)
   expect(active()[0].qty).toBe(m.book.position)
   expect(active()[0].at-buys[0].at).toBeLessThan(5000)
  }
 })
 it('03 size, tick, balance rejected before the wire',async()=>{
  f.rules.minimum='21';await expect(open()).rejects.toThrow(/太小/)
  f.rules.minimum='1';await expect(f.broker.submit({...f.intent,price:'10.001'})).rejects.toThrow(/精度/)
  f.rules.available='1';await expect(open()).rejects.toThrow(/余额/)
  expect(m.book.sends).toBe(0)
 })
 it('04 lost acknowledgement reconciles by ID or blocks unverifiable fund request',async()=>{
  f.state.hang=true
  expect((await open()).state).toBe('unknown')
  f.state.hang=false
  expect(await f.broker.recover('s1')).toBe(!fund)
  expect((await open()).state).toBe(fund?'unknown':'filled')
  expect(m.book.all.filter(a=>a.kind==='buy')).toHaveLength(1)
  if(!fund)expect(active()[0].qty).toBe(2)
 })
 it('05 loss before delivery never causes a blind retry',async()=>{
  f.state.miss=true
  expect((await open()).state).toBe('unknown')
  f.state.miss=false
  const retry=()=>f.broker.submit({...f.intent,attempt:1})
  await expect(retry()).rejects.toThrow()
  const canResend=!fund&&platform!=='futu'
  expect(await f.broker.recover('s1')).toBe(canResend)
  if(canResend)expect((await retry()).state).toBe('filled')
  else await expect(retry()).rejects.toThrow()
  expect(m.book.all.filter(a=>a.kind==='buy')).toHaveLength(canResend?1:0)
 })
 it('07 60s disconnection before order, clean recovery',async()=>{
  f.state.down=true;await expect(open()).rejects.toThrow()
  expect(m.book.sends).toBe(0)
  f.state.down=false;f.state.now+=60000
  expect(await check()).toBe(true)
  expect((await open()).state).toBe(fund?'pending':'filled')
 })
 it('13 rate limits do not repeat orders or invalidate earlier protection',async()=>{
  if(!fund){
   f.state.partial=true
   await open()
  }
  f.state.limit=true
  if(platform==='binance'){
   // 60% weight: a successful lookup consumes the remaining opening budget.
   expect(await check()).toBe(true)
  }
  const n=m.book.sends
  const result=await increase()
  expect(['unknown','rejected']).toContain(result.state)
  expect((await increase()).state).toBe(result.state)
  expect(m.book.sends).toBe(n)
  if(!fund){
   expect((await cancel()).state).toBe('cancelled')
   expect(active().map(a=>a.qty)).toEqual([1])
  }else{
   expect((await check())).toBe(false)
   expect(m.book.all).toHaveLength(0)
  }
 })
 it('14 clock skew stops at eleven seconds and warns at three',async()=>{
  f.state.offset=11000;await expect(open()).rejects.toThrow(/时钟/)
  expect(m.book.sends).toBe(0)
  f.state.offset=3000;await open();expect(f.notes.join()).toMatch(/时钟/)
 })
 it('15 expiry prevents new exposure, permits reducing existing exposure',async()=>{
  if(!fund)await open()
  f.state.active=false
  await expect(increase()).rejects.toThrow()
  if(!fund){
   const r=await f.broker.submit({...f.intent,purpose:'reduce',side:'sell'})
   expect(r.state).toBe('filled')
   expect(m.book.position).toBe(0)
   expect(active()).toHaveLength(0)
  }else expect(m.book.sends).toBe(0)
 })
 it('16 unavailable credential cannot place an opening order',async()=>{
  f.rules.authorized=false
  await expect(open()).rejects.toThrow(/权限/)
  expect(m.book.sends).toBe(0)
 })
 if(!fund){
  it('02 partial fill, cancel and preserve correct stop size',async()=>{
   f.state.partial=true
   expect((await open()).state).toBe('partial')
   expect((await cancel()).state).toBe('cancelled')
   expect(m.book.all[0].phase).toBe('cancelled')
   expect(active().map(a=>a.qty)).toEqual([1])
   expect(m.book.position).toBe(1)
  })
  it('06 out of order report never decreases fills',async()=>{
   f.state.partial=true;await open()
   m.book.delayed=true;await check()
   m.book.delayed=false;await check()
   expect(f.broker.db.rows('s1')[0].response.filled).toBe('1')
   expect(f.broker.db.db.prepare('select count(*) as n from fills').get()?.n).toBe(1)
  })
  it('10 three rejected stops force exit or local Futu monitoring',async()=>{
   f.state.reject=3;await open()
   expect(m.book.all.filter(a=>a.kind==='stop'&&a.phase==='rejected')).toHaveLength(3)
   expect(f.broker.db.getGrant('s1').stopped).toBe(true)
   expect(f.notes.join()).toContain('紧急')
   expect(m.book.position).toBe(platform==='futu'?2:0)
   if(platform==='futu')expect(f.broker.db.get('local/s1')).toBe(true)
  })
  it('11 externally cancelled stop is replaced once',async()=>{
   await open();const id=active()[0].id
   m.book.cancel(id)
   expect(await check()).toBe(true)
   expect(active()).toHaveLength(1)
   expect(active()[0].id).not.toBe(id)
   expect(active()[0].qty).toBe(m.book.position)
  })
  it('12 outside position change blocks increases',async()=>{
   await open();m.book.position=0
   expect(await check()).toBe(false)
   await expect(increase()).rejects.toThrow()
   expect(m.book.all.filter(a=>a.kind==='buy')).toHaveLength(1)
  })
 }
 if(fund){
  it('06 fund duplicate notifications do not recreate a cancelled request',async()=>{
   await open()
   expect(await check()).toBe(true)
   m.book.cancel(m.book.all[0].id)
   expect(await check()).toBe(false)
   // A late snapshot from the venue must not overwrite the immutable result.
   m.book.all[0].phase='pending'
   await check()
   expect((await open()).state).toBe('cancelled')
   expect(m.book.sends).toBe(1)
  })
  it('12 externally revoked subscription stops the strategy',async()=>{
   await open()
   m.book.cancel(m.book.all[0].id)
   expect(await check()).toBe(false)
   expect(f.broker.db.getGrant('s1').stopped).toBe(true)
   await expect(increase()).rejects.toThrow()
   expect(f.notes.join()).toMatch(/平台.*撤销/)
   expect(m.book.sends).toBe(1)
  })
 }
})
