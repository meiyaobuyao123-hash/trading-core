import {describe,it,expect} from 'vitest'
import {compile,advance,calendarAfter,type Tick} from '../../src/strategy/program.js'
const now=Date.now()
function make(kind:string,options:Record<string,unknown>):Tick {
 return {program:compile(kind,options,now),cursor:{index:0,next:now},id:'sample',rev:1,at:now,side:'buy',symbol:'ETH',
  price:'100',step:'0.01',tick:'0.1',minimum:'5',qty:'0',stop:'80',leverage:1,used:'0'}
}
describe('only operator-approved managed programs',()=>{
 it('skips missed calendars and unavailable dates',()=>{
  const t=make('recurring',{every:'month',monthDay:31,time:'09:30',times:2,amount:40})
  expect(calendarAfter(t.program,+new Date(2028,0,31,10))).toEqual(+new Date(2028,2,31,9,30))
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
