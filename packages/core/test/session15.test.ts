import {it,expect,vi,afterEach} from 'vitest'
import {type TrialPort} from '../src/trade/activation.js'
import {fixture} from './sim15.js'
import {Session,draftDigest} from '../src/trade/session.js'
import {LivePort} from '../src/strategy/ports.js'
import {defaults,venues,group,day,type Platform} from '../src/trade/types.js'

afterEach(()=>{vi.useRealTimers()})
async function bound(platform:Platform,mode:'demo'|'live'='live'){
 const t=fixture(platform,':memory:',true)
 vi.useFakeTimers({toFake:['Date']})
 vi.setSystemTime(t.state.now)
 const {broker:{db},grant:g}=t
 const ephemeral=Buffer.alloc(16,19)
 const session=new Session(db,true,t.host.notify)
 g.environment=mode
 g.hash=draftDigest(g)
 const identity={platform,environment:mode,account:g.account}

 await session.control({op:'ticket',value:{state:'ACTIVE',device:'d'.repeat(32),features:[],deadline:null,offlineUntil:t.state.now+100000,floor:t.state.now}})
 await session.control({op:'limits',value:{group:group(g),limits:[...defaults[group(g)]]}})
 const trial=session.begin({...identity,api:t.api,destroy:()=>ephemeral.fill(0)},sample(identity,t.state))
 expect(()=>session.attach(identity)).toThrow()
 const prepared=await trial.prepare()
 if(prepared.review)await trial.confirm(prepared.review.hash)
 session.attach(identity)
 await session.poll(true)
 const confirm=(value=g)=>session.control({op:'confirm',value})
 return {...t,session,identity,ephemeral,confirm,port:new LivePort(i=>session.intent(i))}
}
it.each(venues)('private confirmation, replay, summary and disable %s',async venue=>{
 const {session,identity,ephemeral,grant,confirm,port,intent,calls}=await bound(venue)
 try{
  await expect(port.submit(intent)).rejects.toThrow()
  await expect(confirm({...grant,capital:'300'})).rejects.toThrow()
  expect(calls).toHaveLength(0)
  await confirm()
  await expect(confirm()).rejects.toThrow()
  const [receipt,replay]=await Promise.all([port.submit(intent),port.submit(intent)])
  expect(receipt.state).toBe('filled')
  expect(replay).toEqual(receipt)
  expect(calls.filter(x=>x.intent.purpose==='open')).toHaveLength(1)
  const rows=session.orders(grant.strategy)
  expect(rows.some(x=>x.purpose==='protect')).toBe(venue!=='fund')
  expect(JSON.stringify(rows)).not.toContain(identity.account)
  await session.control({op:'disable',value:identity})
  expect(ephemeral.every(x=>x===0)).toBe(true)
  await expect(port.submit({...intent,round:1})).rejects.toThrow()
  expect(calls.filter(x=>x.intent.purpose==='open')).toHaveLength(1)
 }finally{session.close()}
})
it('Futu paper platform requires two distinct consecutive price samples',async()=>{
 const t=await bound('futu','demo')
 const tick=async(price:string,elapsed:number)=>{
  t.state.now+=elapsed;vi.setSystemTime(t.state.now);t.rules.price=price;await t.session.poll(true)
 }
 try{
  await t.confirm();await t.port.submit(t.intent)
  await tick('7',2000)
  await tick('7',0)
  expect(t.state.qty).toEqual('2')
  await tick('9',2000)
  await tick('7',2000)
  expect(t.state.qty).toEqual('2')
  await tick('7',2000)
  expect(t.state.qty).toEqual('0')
  expect(t.calls.filter(x=>x.intent.purpose==='reduce')).toHaveLength(1)
 }finally{t.session.close()}
})

function sample(account:TrialPort['account'],state:{now:number},history:string[]=[]):TrialPort{
 return {account,check:async()=>{},
  quote:async()=>({symbol:'ETH',currency:account.platform==='futu'?'USD':'USDT',balance:'150',spend:'10',maxLoss:'10',at:state.now,validUntil:state.now+10000}),
  run:async(step)=>{
   history.push(step)
   const first=['post','inspect','cancel','cancelled'].includes(step)
   return {step,id:first?'o':'p',qty:first||step==='flat'?'0':'1',
    state:step==='flat'?'flat':step==='buy'||step==='sell'?'filled':['cancel','cancelled','cancelProtection'].includes(step)?'cancelled':'resting'}
  }}
}
function testTrial(){
 const t=fixture('okx',':memory:',true),db=t.broker.db,history:string[]=[]
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(t.state.now)
 const session=new Session(db,true,t.host.notify)
 const account={platform:t.grant.platform,environment:t.grant.environment,account:t.grant.account}
 const port=sample(account,t.state,history)
 db.limits('crypto',defaults.crypto)
 const flow=session.begin({...account,api:t.api,destroy:()=>{}},port)
 return {flow,session,history,port,login:()=>session.control({op:'ticket',value:{state:'ACTIVE',device:'a'.repeat(32),features:[],deadline:null,offlineUntil:t.state.now+100000,floor:t.state.now}})}
}
it('trial cannot skip review, double click or cross environments',async()=>{
 const {flow,session,history,port,login}=testTrial()
 try{
  await expect(flow.prepare()).rejects.toThrow()
  await login()
  const first=await flow.prepare()
  expect(history).toEqual(['post','inspect','cancel','cancelled'])
  await expect(flow.confirm('stale')).rejects.toThrow()
  expect(history).toHaveLength(4)
  const hash=first.review!.hash
  const both=await Promise.allSettled([flow.confirm(hash),flow.confirm(hash)])
  expect(both.filter(x=>x.status==='fulfilled')).toHaveLength(1)
  expect(history.slice(4)).toEqual(['buy','protection','inspectProtection','cancelProtection','sell','flat'])
  await expect(flow.confirm(hash)).rejects.toThrow()
  port.account.environment='demo'
  expect(()=>flow.verified()).toThrow()
 }finally{session.close()}
})
it('trial waits for funds, does not send expired reviews or retry an uncertain result',async()=>{
 const {flow,session,history,port,login}=testTrial()
 try{
  await login()
  const quote=port.quote
  let i=0
  port.quote=async()=>({...await quote(),balance:++i===2?'0':'100'})
  expect((await flow.prepare()).message).toMatch(/余额不足/)
  const second=await flow.prepare()
  expect(history).toHaveLength(4)
  vi.setSystemTime(Date.now()+11000)
  await expect(flow.confirm(second.review!.hash)).rejects.toThrow(/过期/)
  vi.setSystemTime(Date.now()-11000)
  const third=await flow.prepare()
  port.run=async()=>{throw Error('offline')}
  await expect(flow.confirm(third.review!.hash)).rejects.toThrow()
  await expect(flow.prepare()).rejects.toThrow(/核对/)
  expect(()=>flow.verified()).toThrow()
 }finally{session.close()}
})

it.each(['demo','live'] as const)('private preview only aggregates demo crypto, even if other ledger exists (%s)',async mode=>{
 const {session,confirm,broker:{db},port,intent}=await bound('binance',mode)
 try{
  await confirm()
  await port.submit(intent)
  db.db.prepare('INSERT OR REPLACE INTO daily(day,bucket,loss) VALUES(?,?,?)').run(day(Date.now(),'crypto'),'crypto/demo','1.25')
  const h=await session.control({op:'history',value:{}}) as any
  const used=mode==='demo'?'20':'0'
  expect(h.budget).toMatchObject({used,pnl:'-1.25',remaining:mode==='demo'?'180':'200'})
  expect(h.budget.byVenue.binance??'0').toBe(used)
  expect(session.demoBudget('12.50')?.remaining).toBe(mode==='demo'?'167.5':'187.5')
  expect(session.demoBudget('300')?.remaining).toBe(mode==='demo'?'-120':'-100')
  expect(JSON.stringify(session.summary())).not.toContain('budget')
 }finally{session.close()}
})
