import {expect,test} from 'vitest'
import {fundStatus} from '../src/trade/adapters/fund.js'
import {fundCard} from '../src/data/fund.js'
test('基金按确认标志核对，撤销不等于取消申请已发出',()=>{
 for(let flag=0;flag<7;flag++){
 const d={appSheetSerialNo:'17',confirmFlag:flag,confirmShare:'13.987',netValue:'1.712',cancelFlag:'0'}
 const r=fundStatus(d,'17')
 expect(r.shares).toBe('13.987')
 expect(r.status).toBe(['已受理','已撤销','部分确认','已确认','确认失败','认购已受理','订单作废'][flag])
 expect(r.canRevoke).toBe(flag===0||flag===5)
 expect(fundStatus({...d,cancelFlag:1},'17').canRevoke).toBe(false)
 expect(()=>fundStatus(d,'22')).toThrow()
 }
 expect(()=>fundStatus({appSheetSerialNo:'17',confirmFlag:7},'17')).toThrow()
})
test('基金保留完整协议并阻止读不全的卡片',()=>{
 const docs=['基金合同','产品资料概要','风险揭示','其他协议'].map((title,i)=>({title,agreementUrl:'https://trade.5ifund.com/'+i}))
 const get=(tradeInitTreaty:unknown[])=>fundCard('123456',{fundName:'示例',userRiskLevel:'R2'}, {},{tradeInitTreaty})
 expect(get(docs)).toMatchObject({name:'示例',assessment:'R2',complete:true})
 expect(get(docs.slice(1))).toMatchObject({complete:false})
 expect(get([...docs,{title:'错误',agreementUrl:'javascript:bad'}])).toMatchObject({complete:false})
})
