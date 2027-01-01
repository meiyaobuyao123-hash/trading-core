import {it,expect,vi,afterEach} from 'vitest'
import {fixture} from './sim15.js'
import {Session,draftDigest} from '../src/trade/session.js'
import {defaults,initial} from '../src/trade/types.js'
import {DesktopTrading} from '../src/trade/desktop.js'
afterEach(()=>vi.useRealTimers())
async function boot(platform:'binance'|'okx'|'hyperliquid',pending=true){
 const f=fixture(platform,':memory:',true),db=f.broker.db
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(f.state.now)
 const notes:string[]=[]
 const make=()=>new Session(db,false,(_id,n)=>notes.push(n),true)
 const session=make()
 const ticket=(s:Session,state:string)=>s.control({op:'ticket',value:{state,device:'d'.repeat(32),features:['binance'],deadline:null,offlineUntil:f.state.now+1e9,floor:f.state.now}})
 await ticket(session,'ACTIVE')
 db.limits('crypto',defaults.crypto)
 f.grant.environment='demo'
 db.set('trial/'+platform+'/demo/'+f.grant.account,{phase:'done',ref:'x'})
 const connect=(s:Session)=>s.restore({platform,environment:'demo',account:f.grant.account,api:f.api,destroy(){}})
 connect(session)
 f.grant.hash=draftDigest(f.grant)
 const submit=f.api.place.bind(f.api)
 f.api.place=async(g,r,s)=>{
  if(pending&&r.intent.purpose==='open'){
   const ack=initial('pending');f.remote.set(r.id,ack);return ack
  }
  return submit(g,r,s)
 }
 await session.poll(true)
 await session.control({op:'confirm',value:f.grant})
 expect((await session.intent(f.intent)).state).toBe(pending?'pending':'filled')
 return {session,make,connect,ticket,f,notes,db}
}
for(const venue of ['binance','okx','hyperliquid'] as const){
 it(venue+' 到期只撤开仓，冷启动也执行',async()=>{
  const {make,connect,ticket,f,db}=await boot(venue)
  const next=make()
  await ticket(next,'EXPIRED')
  connect(next);await next.poll(true)
  expect([...f.remote.values()][0].state).toBe('cancelled')
  expect(db.getGrant('s1').stopped).toBeTruthy()
 })
 it(venue+' 停用后保护保留，能收紧和平仓，不能恢复',async()=>{
  const {session:s,ticket,f}=await boot(venue,false)
  await ticket(s,'ENDED');await s.poll(true)
  expect([...f.remote.values()].some(r=>r.state==='pending')).toBe(true)
  const manage=(op:string,value?:string)=>s.control({op:'manage',value:{op,strategy:'s1',value}})
  await expect(manage('continue')).rejects.toThrow()
  await expect(manage('changeStop','7')).rejects.toThrow()
  await manage('changeStop','9')
  await manage('close')
  expect(f.state.qty).toBe('0')
 })
}
it('到期断网逐单提示，重连撤销',async()=>{
 const {session:s,ticket,f,notes}=await boot('binance')
 f.state.down=true
 await ticket(s,'EXPIRED_WINDDOWN');await s.poll(true)
 expect(notes.some(s=>s.includes([...f.remote.keys()][0]))).toBe(true)
 f.state.down=false;await s.poll(true)
 expect([...f.remote.values()][0].state).toBe('cancelled')
})
it('未开通也能设限，未确认不能提高，拒绝并发旧值',async()=>{
 const db=fixture('binance').broker.db
 const client=new DesktopTrading(new Session(db,false,()=>{}),db,{} as any)
 const before=(await client.action('readCaps',{}) as {values:number[]}).values,value=[20,150,10,1,1]
 await client.action('setCaps',{before,value,approved:false})
 await expect(client.action('setCaps',{before,value,approved:true})).rejects.toThrow()
 await expect(client.action('setCaps',{before:value,value:before,approved:false})).rejects.toThrow()
 expect((await client.action('setCaps',{before:value,value:before,approved:true}) as {values:number[]}).values).toEqual(before)
})
