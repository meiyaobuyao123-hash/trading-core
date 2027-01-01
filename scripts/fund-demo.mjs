// Independent loopback-only gateway. No platform credentials and no external client.
import {createServer} from 'node:http'
import assert from 'node:assert/strict'
const extended=process.argv.includes('--full')
const info={fundName:'模拟基金',fundCode:'000001',verified:true,selectedTransAccountId:'123',transactionAccountId:'123',buyType:'0',redemptionType:'0',minBuyAmount:'10',fundRiskLevel:'R2',userRiskLevel:'C3',confirmDate:'2027-01-07',arrivalDate:'2027-01-08',canRedeem:true}
const orders=new Map(),agreements=new Map(),calls=[]
let cash=500,shares=20,nextFault
const server=createServer(async(req,res)=>{
 const answer=(data,code=0)=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({code,data}))}
 try{
  assert.equal(req.headers.authorization,'Bearer demo-fund')
  const chunks=[]
  for await(const b of req)chunks.push(b)
  const body=JSON.parse(Buffer.concat(chunks).toString()||'{}')
  const path=req.url
  calls.push(path)
  const fail=nextFault?.path===path?nextFault.mode:null
  if(fail)nextFault=undefined
  if(fail==='before')return req.socket.destroy()
  if(fail==='throttle'||fail==='expired'){
   res.statusCode=fail==='throttle'?429:401
   return answer({},res.statusCode)
  }
  if(path==='/openapi/record/trade'){
   assert.ok(body.agreements.length&&['BUY','REDEEM'].includes(body.sourceType))
   const agreementRecordId=String(calls.length)
   agreements.set(agreementRecordId,body.sourceType)
   return answer({agreementRecordId})
  }
  if(extended){
   if(path==='/openapi/ai/subscribe/init?fundCode=000001')return answer({...info,fundInfo:{productType:'0001'}})
   if(path==='/openapi/ai/redemption/v1/render'&&body.transactionAccountId==='123')return answer({...info,fundInfo:{productType:'0001',maxRedemptionVol:String(shares)}})
   if(path==='/openapi/interface/fund/tradeRule/000001')return answer({rateInfo:{sg:{qd:[{rate:'0.3%'}]},sh:{qd:[{rate:'1.2%'}]}}})
   if(path==='/openapi/interface/fund/detail/000001_tradeInitTreaty')return answer({tradeInitTreaty:['基金合同','产品资料概要','补充条款','风险揭示'].slice(0,fail==='missing'?3:4).map((title,i)=>({title,agreementUrl:'https://trade.5ifund.com/sample/'+i}))})
  }
  if(path==='/openapi/ai/subscribe/init?fundCode=000001')return answer({selectedTransAccountId:'123'})
  if(path==='/openapi/ai/sign_contract/v1/check_before_trade')return answer({result:true})
  if(path==='/openapi/interface/fund/tradeRule/000001')return answer({minApplyAmount:'10'})
  if(path==='/openapi/interface/fund/detail/000001_tradeInitTreaty')return answer({tradeInitTreaty:[{title:'基金合同',agreementUrl:'https://example.org/agreement'}]})
  if(path==='/openapi/ai/redemption/v1/render'){
   assert.equal(body.transactionAccountId,'123')
   return answer({fundInfo:{maxRedemptionVol:String(shares)},availableVol:String(shares)})
  }
  if(path==='/openapi/ai/buy'||path==='/openapi/ai/redemption/v2/redeem'){
   const buy=path.endsWith('/buy')
   assert.equal(body.fundCode,'000001')
   assert.equal(buy?body.transactionAccountId:body.transActionAccountId,'123')
   if(buy)assert.equal(body.tradeId,'123')
   const source=buy?body.buyType:body.redemptionType
   if(buy||source==='1'){
    assert.equal(agreements.get(body.extAttr.AgreementRecord),buy?'BUY':'REDEEM')
    agreements.delete(body.extAttr.AgreementRecord)
   }
   const n=Number(buy?body.money:body.shareVol)
   if(!Number.isFinite(n)||n<=0||(buy?n>cash||n<10:n>shares))return answer({},9102)
   if(buy)cash-=n;else shares-=n
   const appSheetSerialNo=String(6001+orders.size)
   orders.set(appSheetSerialNo,{...(extended?{confirmFlag:'0'}:{}),appSheetSerialNo,transactionAccountId:'123',fundCode:body.fundCode,cancelFlag:'0',feeSource:source,businessCode:buy?'022':'023',n})
   if(fail==='after')return req.socket.destroy()
   return answer({appSheetSerialNo})
  }
  if(path==='/openapi/order/v2/ai/detail')return answer(orders.get(body.appSheetSerialNo))
  if(path==='/openapi/ai/revoke'){
   assert.deepEqual(Object.keys(body).sort(),['refundSource','revokeAppSheetNo','transActionAccountId'])
   const row=orders.get(body.revokeAppSheetNo)
   assert.equal(row.cancelFlag,'0');assert.equal(row.transactionAccountId,body.transActionAccountId)
   assert.equal(body.refundSource,row.businessCode==='022'&&row.feeSource==='0'?'1':'0')
   row.cancelFlag='1';if(extended)row.confirmFlag='1'
   if(row.businessCode==='022')cash+=row.n;else shares+=row.n
   if(fail==='after')return req.socket.destroy()
   return answer({confirmFlag:'1'})
  }
  answer({},404)
 }catch{answer({},422)}
})
server.listen(0,'127.0.0.1',()=>process.send({port:server.address().port}))
process.on('message',message=>{
 if(message?.settle&&extended)Object.assign(orders.get(message.settle),{confirmFlag:'3',confirmShare:'21.34',netValue:'1.02',cancelFlag:'1'})
 if(message?.mode)nextFault=message
 process.send({calls,cash,shares})
})
process.on('disconnect',()=>{server.close();process.exit()})
