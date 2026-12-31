import {it,describe,expect,afterEach} from 'vitest'
import {mkdtempSync,realpathSync,statSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {venues,initial,identifiers,defaults,day} from '../src/trade/types.js'
import {Ledger} from '../src/trade/ledger.js'
import {TradeBroker} from '../src/trade/broker.js'
import {fixture} from './sim15.js'

for(const platform of venues)describe(platform,()=>{
 const fund=platform==='fund'
 let f:ReturnType<typeof fixture>
 const setup=()=>f=fixture(platform)
 afterEach(()=>f?.broker.db.close())
 it('01 serial execution, 5s protection and exactly one fill',async()=>{
  const {broker,intent,calls}=setup()
  const replies=await Promise.all(Array.from({length:12},()=>broker.submit(intent)))
  expect(replies.every(r=>r.state==='filled')).toBe(true)
  expect(calls.map(c=>c.intent.purpose)).toEqual(fund?['open']:['open','protect'])
  if(!fund)expect(calls[1].stamp-calls[0].stamp).toBeLessThan(5000)
  expect(broker.db.db.prepare('select * from fills').all()).toHaveLength(1)
  await expect(broker.submit({...intent,qty:'3'})).rejects.toThrow()
 })
 it('02 partial, cancel, retain protection',async()=>{
  const {broker,intent,state,calls}=setup();state.partial=true
  await broker.submit(intent)
  if(fund){
   // A local cancellation is no longer a valid fund instruction. P8 covers platform-confirmed cancellation.
   await expect(broker.submit({...intent,purpose:'cancel',target:calls[0].id})).rejects.toThrow(/指定/)
   expect(broker.db.find(calls[0].id)?.response.state).toBe('partial')
   return
  }
  await broker.submit({...intent,purpose:'cancel',target:calls[0].id})
  expect(broker.db.find(calls[0].id)?.response.state).toBe('cancelled')
  if(!fund)expect(calls.filter(x=>x.intent.purpose==='protect').map(x=>x.intent.qty)).toEqual(['1'])
 })
 it('03 rejects invalid size, precision and insufficient funds before submission',async()=>{
  const {broker,intent,calls,rules}=setup()
  rules.minimum='21';await expect(broker.submit(intent)).rejects.toThrow(/太小/)
  rules.minimum='1';await expect(broker.submit({...intent,price:'10.001'})).rejects.toThrow(/精度/)
  rules.available='1';await expect(broker.submit(intent)).rejects.toThrow(/余额/)
  expect(calls).toHaveLength(0)
 })
 it('04 lost response after fill',async()=>{
  const {broker,intent,state,calls}=setup();state.hang=true
  expect((await broker.submit(intent)).state).toBe('unknown');state.hang=false
  expect(await broker.recover('s1')).toBe(true)
  expect((await broker.submit(intent)).state).toBe('filled')
  expect(calls.filter(c=>c.intent.purpose==='open')).toHaveLength(1)
 })
 it('05 loss before receipt, no blind resend',async()=>{
  const {broker,intent,state,remote}=setup();state.miss=true
  await broker.submit(intent);state.miss=false
  const retry={...intent,attempt:1}
  await expect(broker.submit(retry)).rejects.toThrow()
  const allowed=!fund&&platform!=='futu'
  expect(await broker.recover('s1')).toBe(allowed)
  if(allowed){await broker.submit(retry);expect(remote.size).toBe(2)}
  else {await expect(broker.submit(retry)).rejects.toThrow();expect(remote.size).toBe(0)}
 })
 it('06 reversed reports never decrease filled qty',async()=>{
  const {broker,intent,state}=setup();state.partial=true;await broker.submit(intent)
  state.lookup=initial('pending');await broker.reconcile('s1')
  expect(broker.db.rows('s1')[0].response.filled).toBe('1')
 })
 it('07 offline 60s, reconciliation',async()=>{
  const {broker,intent,state}=setup();state.down=true
  await expect(broker.submit(intent)).rejects.toThrow()
  state.now+=60000;state.down=false
  expect(await broker.reconcile('s1')).toBe(true)
  expect((await broker.submit(intent)).state).toBe('filled')
 })
 if(!fund){
  it('10 three rejected stops',async()=>{
   const {broker,intent,state,notes,calls}=setup();state.reject=3
   await broker.submit(intent)
   expect(calls.filter(x=>x.intent.purpose==='protect')).toHaveLength(3)
   expect(state.qty).toBe(platform==='futu'?'2':'0')
   expect(notes.join()).toMatch(/紧急/)
  })
  it('11 replaces missing stop',async()=>{
   const {broker,intent,calls,remote}=setup();await broker.submit(intent)
   remote.set(calls[1].id,initial('cancelled'));await broker.reconcile('s1')
   expect(calls.map(x=>x.intent.purpose)).toEqual(['open','protect','protect'])
  })
 }
 it('12 manual intervention stops openings',async()=>{
  const {broker,intent,state}=setup();await broker.submit(intent);state.qty='0'
  expect(await broker.reconcile('s1')).toBe(false)
  await expect(broker.submit({...intent,round:2})).rejects.toThrow()
 })
 it('13 throttle opening, still cancel pending order',async()=>{
  const {broker,intent,state,calls}=setup();state.partial=true
  await broker.submit(intent);state.limit=true
  if(!fund)expect((await broker.submit({...intent,round:2})).reason).toBe('rate')
  if(fund)await expect(broker.submit({...intent,purpose:'cancel',target:calls[0].id})).rejects.toThrow(/指定/)
  else expect((await broker.submit({...intent,purpose:'cancel',target:calls[0].id})).state).toBe('cancelled')
 })
 it('14 clock skew',async()=>{
  const {broker,intent,state,notes}=setup();state.offset=11000;await expect(broker.submit(intent)).rejects.toThrow(/时钟/)
  state.offset=3000;await broker.submit(intent);expect(notes.join()).toMatch(/时钟/)
 })
 it('15 expired licence blocks opening only',async()=>{
  const {broker,intent,state}=setup();await broker.submit(intent);state.active=false
  await expect(broker.submit({...intent,round:2})).rejects.toThrow()
  if(!fund)expect((await broker.submit({...intent,purpose:'reduce',side:'sell'})).state).toBe('filled')
 })
 it('16 locked account preserves outstanding orders',async()=>{
  const {broker,intent,rules}=setup();rules.authorized=false
  await expect(broker.submit(intent)).rejects.toThrow(/权限/)
  rules.authorized=true;await broker.submit(intent);rules.authorized=false
  expect((await broker.disable(f.grant))[0].qty).toBe('2')
 })
})
it('grant, channel and risk restrictions',async()=>{
 const {broker,grant,intent,host,rules,calls,orphans}=fixture('hyperliquid')
 expect(()=>new TradeBroker(broker.db,host).confirm(grant)).toThrow()
 expect(()=>broker.db.limits('crypto',[501,200,20,1,3])).toThrow()
 for(const patch of [{platform:'okx'},{version:2},{symbol:'BTC'},{side:'sell'},{purpose:'reduce'},{purpose:'cancel'},{purpose:'protect'},{qty:'-2'},{qty:'6'},{price:'10.50'},{strategy:'forged'},{hash:'bad'},{url:'example'}]){
  await expect(broker.submit({...intent,...patch} as typeof intent)).rejects.toThrow()
 }
 for(const patch of [{platform:'binance'},{account:'a'},{at:0},{rulesAt:1},{expires:host.time()+1000},{reserved:true},{volume:'0'},{market:'spot'}]){
  Object.assign(rules,patch);await expect(broker.submit(intent)).rejects.toThrow()
  Reflect.deleteProperty(rules,Object.keys(patch)[0])
 }
 expect(calls).toHaveLength(0)
 orphans.push('ma'+'b'.repeat(28),'other')
 await broker.reconcile('s1');expect(orphans).toEqual(['other'])
 const id=identifiers(grant,intent);expect(id.id).toHaveLength(30)
 expect(id.cloid.slice(2,30)).toBe(id.id.slice(2))
 broker.db.close()
})
it('exclusive ledger, 0600, durable intent survives process reopen',async()=>{
 const dir=mkdtempSync(join(realpathSync(tmpdir()),'ma-trade-test-'))
 try{
  const x=fixture('binance',dir)
  expect(()=>new Ledger(dir)).toThrow()
  expect(statSync(join(dir,'trade.db')).mode&511).toBe(384)
  await x.broker.submit(x.intent);x.broker.db.close()
  const restarted=x.boot()
  expect((await restarted.submit(x.intent)).state).toBe('filled')
  expect(x.calls).toHaveLength(2)
  restarted.db.close()
 }finally{rmSync(dir,{recursive:true})}
})
it('loss block frozen until machine-local midnight, orders can still reduce',async()=>{
 const {broker,intent,state}=fixture('hyperliquid')
 broker.db.limits('crypto',[50,200,0.001,1,3])
 await broker.submit(intent)
 expect(broker.db.get('loss/'+day(state.now)+'/crypto')).toBe(true)
 await expect(broker.submit({...intent,round:1})).rejects.toThrow()
 expect((await broker.submit({...intent,purpose:'reduce',side:'sell'})).state).toBe('filled')
 state.now+=86400000
 await expect(broker.submit({...intent,round:2})).rejects.toThrow(/已结束/)
 broker.confirm({...broker.db.getGrant('s1').g,strategy:'s2'})
 expect((await broker.submit({...intent,strategy:'s2',round:2})).state).toBe('filled')
 broker.db.close()
})
it('500 seeded fault sequences with ledger reopen',async()=>{
 let seed=375015
 const next=()=>seed=(Math.imul(1664525,seed)+1013904223)>>>0
 const dir=mkdtempSync(join(realpathSync(tmpdir()),'ma-seed-'))
 try{for(let n=0;n<500;n++){
  const x=fixture(venues[next()%5],join(dir,String(n)))
  const {state,remote,intent}=x
  state.partial=!!(next()&128);state.hang=!!(next()&8)
  await x.broker.submit(intent);state.hang=false;state.down=true
  await expect(x.broker.submit({...intent,round:2})).rejects.toThrow()
  state.now+=60000;state.down=false;x.broker.db.close()
  const broker=x.boot()
  expect(await broker.reconcile('s1')).toBe(true)
  await broker.submit(intent)
  expect(x.calls.filter(c=>c.intent.purpose==='open')).toHaveLength(1)
  expect(Number(state.qty)*10).toBeLessThanOrEqual(defaults.crypto[0])
  if(x.grant.platform!=='fund')expect([...remote.values()].filter(r=>r.state==='pending')).toHaveLength(1)
  broker.db.close()
 }}finally{rmSync(dir,{recursive:true})}
},90000)
