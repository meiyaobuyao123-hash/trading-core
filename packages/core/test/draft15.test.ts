import {it,expect} from 'vitest'
import {selectPlatform,fundDraft} from '../src/strategy/trade-draft.js'
it('foreign venue cannot be invented by agent',()=>{
 expect(selectPlatform({},[])).toBeUndefined()
 expect(selectPlatform({executionPlatform:'okx'},['在欧易买'])).toBe('okx')
 expect(()=>selectPlatform({executionPlatform:'binance'},['在欧易买'])).toThrow()
})
it('fund draft has no execution authority',()=>{
 const input={fundCode:'000001',amount:42}
 const action='draft_fund_subscribe',lines=['申购 000001 共42元']
 expect(fundDraft(action,input,lines)).toMatchObject({state:'草稿，未下单',unit:'人民币元'})
 for(const patch of [{amount:43},{account:'abc'},{confirmed:true},{method:'force'}])expect(()=>fundDraft(action,{...input,...patch},lines)).toThrow()
 expect(()=>fundDraft('draft_fund_redeem',input,lines)).toThrow()
})
