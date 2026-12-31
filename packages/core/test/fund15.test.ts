import {expect,it} from 'vitest'
import {checkFund,revokeFields,Fund} from '../src/trade/adapters/fund.js'
import {fixture} from './sim15.js'
const info={account:'123',amount:'20',kind:'subscribe' as const,code:'000001',product:'0101',minimum:'1',available:'2',verified:true,canRedeem:true,fee:'0.1',risk:2,rating:2,expected:'T+1',agreements:['基金合同','资料概要','风险揭示'].map(title=>({title,agreementUrl:'https://example.org/docs'})),mode:'0' as const,expires:2000000000000,hash:'c'.repeat(64)}
it('rejects unsuitable profile, incomplete documents and locked shares',()=>{
 for(const patch of [{verified:false},{product:'0107'},{product:'0105'},{agreements:[]},{minimum:'25'},{risk:3},{kind:'redeem' as const,canRedeem:false},{kind:'redeem' as const,available:'1'}])expect(()=>checkFund({...info,...patch},1)).toThrow()
})
it('refund route is derived from the original receipt only',()=>{
 const detail={appSheetSerialNo:'123',transactionAccountId:'43',cancelFlag:'0',feeSource:'0',businessCode:'022'}
 expect(revokeFields(detail,'123').refundSource).toBe('1')
 expect(revokeFields({...detail,feeSource:'1'},'123').refundSource).toBe('0')
 expect(()=>revokeFields(detail,'124')).toThrow()
 for(const change of [{feeSource:undefined},{cancelFlag:1},{cancelFlag:null},{transactionAccountId:undefined}])
  expect(()=>revokeFields({...detail,...change},'123')).toThrow()
 expect(()=>revokeFields({appSheetSerialNo:'123',transActionAccountId:'43',canRevoke:true,bankCard:true,businessCode:'022'},'123')).toThrow()
})
it('signed agreement only once, no repeated subscription',async()=>{
 const f=fixture('fund'),requests:string[]=[]
 const api=new Fund({time:f.host.time,snapshot:f.api.snapshot,position:f.api.position,target:id=>f.broker.db.find(id)!},Buffer.from('fixture'),info,async r=>{
  requests.push(new URL(r.url).pathname)
  return {status:200,body:{code:0,data:r.url.endsWith('/trade')?{agreementRecordId:'qa'}:{appSheetSerialNo:'001'}},headers:new Headers()}
 })
 f.host.venue=()=>api
 expect((await f.broker.submit(f.intent)).state).toBe('pending')
 await f.broker.submit(f.intent)
 await expect(f.broker.submit({...f.intent,round:2})).rejects.toThrow()
 expect(requests).toEqual(['/openapi/record/trade','/openapi/ai/buy'])
 f.broker.db.close();api.destroy()
})

for(const kind of ['redeem','revoke'] as const)it('P8 '+kind+' uses verified platform shares and original order, not a local purchase',async()=>{
 const f=fixture('fund',':memory:',true)
 const serial='12345',calls:string[]=[]
 const facts={...info,amount:'2',kind,serial}
 const api=new Fund({time:f.host.time,snapshot:f.api.snapshot,position:f.api.position,target:id=>f.broker.db.find(id)!},Buffer.from('fixture'),facts,async r=>{
  const path=new URL(r.url).pathname
  calls.push(path.split('/').at(-1)!)
  return {status:200,headers:new Headers(),body:{code:0,data:{appSheetSerialNo:serial,transactionAccountId:info.account,cancelFlag:0,feeSource:'0',businessCode:'022'}}}
 })
 const db=f.broker.db
 try{
  const {TradeBroker}=await import('../src/trade/broker.js')
  const broker=new TradeBroker(db,{...f.host,venue:()=>api},true)
  db.limits('fund',[1000,5000,0,1,0])
  const purpose=kind==='redeem'?'reduce' as const:'cancel' as const
  broker.confirm({...f.grant,kind,side:'sell',purpose:[purpose]})
  const i={...f.intent,side:'sell' as const,purpose,...(kind==='revoke'?{target:serial}:{})}
  if(kind==='redeem')await expect(broker.submit({...i,qty:'3'})).rejects.toThrow()
  else await expect(broker.submit({...i,target:'999'})).rejects.toThrow()
  expect(calls).toEqual([])
  await broker.submit(i)
  expect(calls).toEqual(kind==='redeem'?['redeem']:['detail','revoke'])
  await expect(broker.submit({...i,round:2})).rejects.toThrow()
 }finally{db.close();api.destroy()}
})
