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
