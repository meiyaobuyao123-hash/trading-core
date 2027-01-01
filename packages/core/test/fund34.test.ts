import {expect,test} from 'vitest'
import {fundCard,Funds} from '../src/data/fund.js'
test('基金资料独立核对，不透出账户和协议参数',()=>{
 const info=fundCard('123456',{account:'private',minBuyAmount:100,confirmDate:'2027-01-02',fundRiskLevel:'R3'},{rateInfo:{sg:{qd:[{money:'100元以上',rate:'0.2%'}]}}},{tradeInitTreaty:['https://www.5ifund.com/a','https://www.5ifund.com/a?info=private','https://not5ifund.com'].map(agreementUrl=>({title:'基金合同',agreementUrl}))})
 expect(info).toMatchObject({minimum:'100',risk:'R3',fees:['100元以上 · 0.2%'],expected:'2027-01-02',agreements:[{title:'基金合同',url:'https://www.5ifund.com/a'}]})
 expect(JSON.stringify(info)).not.toContain('private')
 expect(fundCard('123456',{fundCode:'123455'},{},{})).toHaveProperty('reason')
 expect(fundCard('123456',{paramOpenFundAccBean:{productType:'0107'}},{},{})).toHaveProperty('reason')
})
test('无授权或代码无效时不联网',async()=>{
 let calls=0
 const funds=new Funds(async()=>undefined,'test',async()=>{calls++;throw Error()})
 await expect(funds.card('../foo',true)).rejects.toThrow()
 expect(await funds.card('000001',true)).toHaveProperty('reason')
 expect(calls).toBe(0)
})

test('资料只用工作票据，申购核对三类资料，赎回绑定唯一持仓，断开后作废',async()=>{
 const routes:string[]=[]
 let connected=true
 const read=async(op:string)=>{
  if(op==='remove'){connected=false;return 'ok'}
  return op==='read'&&connected?JSON.stringify({secretKey:'local-fixture',accessKey:'simulated'}):undefined
 }
 const fake:typeof fetch=async(input,init)=>{
  const url=new URL(String(input))
  expect(url.origin).toBe('https://trade.5ifund.com')
  expect(init?.redirect).toBe('error')
  expect(init?.credentials).toBe('omit')
  routes.push(init?.method+' '+url.pathname+url.search)
  if(url.pathname.endsWith('/token/work'))return Response.json({code:0,data:{workToken:'local-only'}})
  expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer local-only')
  if(url.pathname.endsWith('/ai/list'))return Response.json({ok:true,data:{fundPositonCombinedList:[{fundCode:'123456',transactionAccountId:'10293847',totalAmount:120}]}})
  if(url.pathname.endsWith('/subscribe/init'))return Response.json({code:0,data:{minBuyAmount:5,confirmDate:'2027-01-04',fundRiskLevel:'R2'}})
  if(url.pathname.includes('/tradeRule/'))return Response.json({code:0,data:{rateInfo:{sg:{qd:[{rate:'0.2%'}]}}}})
  if(url.pathname.includes('/detail/'))return Response.json({code:0,data:{tradeInitTreaty:['基金合同','产品资料概要','风险揭示书'].map((title,i)=>({title,agreementUrl:'https://www.5ifund.com/read/'+i}))}})
  if(url.pathname.endsWith('/redemption/v1/render')){
   expect(JSON.parse(String(init?.body))).toEqual({fundCode:'123456',transactionAccountId:'10293847'})
   return Response.json({code:0,data:{canRedeem:true,fundInfo:{maxRedemptionVol:'53.8'}}})
  }
  throw Error('unexpected route')
 }
 const svc=new Funds(read,'synthetic',fake)
 const result=await svc.card('123456',true)
 expect(result).toMatchObject({minimum:'5',risk:'R2',expected:'2027-01-04',fees:['0.2%']})
 expect(result.agreements).toHaveLength(3)
 expect(routes).toEqual(['POST /openapi/gateway/v2/token/work','POST /openapi/ai/subscribe/init?fundCode=123456','GET /openapi/interface/fund/tradeRule/123456','GET /openapi/interface/fund/detail/123456_tradeInitTreaty'])
 expect(await svc.card('123456',false)).toHaveProperty('reason')
 await svc.view()
 const sell=await svc.card('123456',false)
 expect(sell).toMatchObject({available:'53.8',canRedeem:'可赎回'})
 expect(JSON.stringify(sell)).not.toMatch(/10293847|local-only/)
 await svc.disconnect()
 const count=routes.length
 expect(await svc.card('123456',false)).toHaveProperty('reason')
 expect(routes.length).toBe(count)
})
