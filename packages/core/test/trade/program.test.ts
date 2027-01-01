import {describe,it,expect} from 'vitest'
import {compile,advance,calendarAfter,type Tick} from '../../src/strategy/program.js'
const now=Date.now()
function make(kind:string,options:Record<string,unknown>):Tick {
 return {program:compile(kind,options,now),cursor:{index:0,next:now},id:'sample',rev:1,at:now,side:'buy',symbol:'ETH',
  price:'100',step:'0.01',tick:'0.1',minimum:'5',qty:'0',stop:'80',leverage:1,used:'0'}
}
describe('only operator-approved managed programs',()=>{
 it('clamps unavailable dates to month end and then returns to the 31st',()=>{
  const t=make('recurring',{every:'month',monthDay:31,time:'09:30',times:2,amount:40})
  expect(calendarAfter(t.program,+new Date(2028,0,31,10))).toEqual(+new Date(2028,1,29,9,30))
  expect(calendarAfter(t.program,+new Date(2028,1,29,10))).toEqual(+new Date(2028,2,31,9,30))
  expect(calendarAfter(t.program,+new Date(2027,0,31,10))).toEqual(+new Date(2027,1,28,9,30))
  expect(advance({...t,cursor:{index:0,next:now+60000}}).order).toBeUndefined()
 })
 it('one grid decision after sleeping across multiple levels',()=>{
  const t=make('grid',{lower:90,upper:110,amount:500,grids:10,direction:'long'})
  const cursor=advance(t).state
  const v=advance({...t,price:'92',cursor})
  expect(v.order?.purpose).toBe('open')
  expect(v.state.index).toBe(1)
  expect(advance({...t,price:'98',cursor:v.state,qty:'1'}).order?.purpose).toBe('reduce')
 })
 it('guards dca first fill, second level and average exit',()=>{
  const t=make('dca',{stepPct:2,maxAdds:2,firstAmount:40,addAmount:20,takeProfitPct:2})
  const a=advance(t)
  expect(a.order?.qty).toEqual('0.39')
  const b={...t,first:'100',qty:'0.39',mean:'100',cursor:a.state}
  expect(advance(b).order).toBeUndefined()
  expect(advance({...b,price:'98'}).order?.qty).toBe('0.2')
  expect(advance({...b,price:'102'}).exit).toBe(true)
 })
 it('no catch-up burst on missed installments',()=>{
  const t=make('twap',{amount:250,durationMinutes:10})
  const a=advance({...t,at:now+480000})
  expect(a.state.next).toBe(now+540000)
  expect(a.order?.qty).toBe('0.24')
  expect(advance({...t,at:now+600000}).order).toBeUndefined()
 })
 it('tightens without loosening after a drop and respects activation',()=>{
  const t={...make('trailing',{trailPct:2,activationPrice:105}),qty:'1'}
  expect(advance(t).tighten).toBeUndefined()
  const a=advance({...t,price:'110'})
  expect(a.tighten).toEqual('107.8')
  expect(advance({...t,price:'108',stop:'107.8',cursor:a.state}).tighten).toBeUndefined()
 })
 it('one instruction per crossing, not per poll',()=>{
  const t=make('rule',{action:'open',amount:50,times:4,conditions:[{metric:'price',compare:'above',value:95}]})
  const v=advance(t)
  expect(v.order?.purpose).toEqual('open')
  expect(advance({...t,cursor:v.state}).order).toBeUndefined()
  expect(()=>make('rule',{action:'open',amount:50,conditions:[{metric:'price',source:'external',compare:'above',value:95}]})).toThrow()
 })
})

import {Book} from '../../src/strategy/book.js'
import {Strategy} from '../../src/strategy/engine.js'
it('a named execution venue is not a paper-price override',async()=>{
 const b=new Book(':memory:')
 try{
  const engine=new Strategy(b,async()=>({mark:'2500',size:4,at:Date.now(),source:'hyperliquid',max:40}))
  const args={executionPlatform:'binance',source:'hyperliquid',market:'perp',symbol:'ETH',amount:35,every:'hours',hours:2,times:4}
  const lines=['币安 ETH 永续，定投每次 35，每隔 2 小时一次，共 4 次']
  const d=await engine.request('draft_recurring',{session:'qa',lines,args})
  expect(d).toMatchObject({state:'待确认'})
  const r=b.get(d.draftId)
  expect(()=>engine.tradeDraft(r.id,r.rev)).toThrow(/止损/)
  expect(engine.tradeDraft(r.id,r.rev,3).executionPlatform).toBe('binance')
  expect(r.fields.source).toBe('hyperliquid')
  const mismatch=await engine.request('draft_recurring',{session:'qa',lines:['用币安行情，ETH 永续每次 35'],args})
  expect(mismatch).toMatchObject({state:'参数错误'})
 }finally{b.db.close()}
})

import {blocksStep} from '../../src/trade/scheduler.js'
it('trailing can coexist with an untouched resting profit order only after acknowledgement',()=>{
 const row:any={intent:{purpose:'reduce',orderType:'takeProfit'},response:{state:'pending',filled:'0',external:'31'}}
 expect(blocksStep(row,'trailing')).toBe(false)
 expect(blocksStep(row,'grid')).toBe(true)
 for(const diff of [{external:''},{state:'unknown'},{filled:'1'},{state:'partial'}]){
  expect(blocksStep({...row,response:{...row.response,...diff}},'trailing')).toBe(true)
 }
})
it('定投迟到边界、余额不足不补买且三次暂停计数可恢复',()=>{
 const t=make('recurring',{every:'day',time:'09:30',times:6,amount:40})
 expect(advance({...t,at:now+1800000}).order).toBeDefined()
 const late=advance({...t,at:now+1800001})
 expect(late.skipped).toBe('late')
 expect(late.state.index).toBe(0)
 let c=t.cursor
 for(let n=1;n<=3;n++){
  const m=advance({...t,at:c.next,cursor:c,insufficient:true})
  expect(m.skipped).toBe('funds')
  expect(m.order).toBeUndefined()
  expect(m.state.shortfalls).toBe(n)
  expect(m.state.next).toBeGreaterThan(c.next)
  c=m.state
 }
 const ok=advance({...t,at:c.next,cursor:c})
 expect(ok.order).toBeDefined()
 expect(ok.state.shortfalls).toBe(0)
})
