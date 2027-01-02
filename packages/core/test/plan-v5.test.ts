import {expect,it,vi} from 'vitest'
import {Book} from '../src/strategy/book.js'
import {Plans} from '../src/strategy/plans.js'
import {OkxMarket} from '../src/market/okx.js'
const args={op:'planManual',values:[36,15,50,40,10]}
const rows=()=>[{id:'a',environment:'live',kind:'spot',symbol:'BTC',amount:'700',currency:'USDT',strategy:'100'}, {id:'b',environment:'live',kind:'cash',symbol:'USDC',currency:'USDC',amount:'200'}]
it('手填方案独立确认，USDC 取公开价，锁定本金只计一次，历史回撤写回同一草稿',async()=>{
 const book=new Book(':memory:'),plans=new Plans(book),items=rows()
 expect(()=>plans.control({...args,values:[36,15,50,40,9]})).toThrow()
 const {draft}=plans.control(args)
 expect(plans.view().current).toBeNull()
 const prices=Array(1096).fill(1);prices[1095]=0.5
 const market:any={query:vi.fn(async()=>({items:[{lastPrice:'0.999'}]})),okx:{planDays:vi.fn(async()=>prices)}}
 await plans.prepare(items,market,AbortSignal.timeout(5000))
 expect(plans.view().draft.estimated).toBe('30')
 expect(market.query.mock.calls[0][1]).toEqual({market:'spot',source:'okx',coins:['USDC']})
 plans.control({op:'planAccept',id:draft.id,approved:true})
 expect(plans.review(items)).toHaveProperty('amounts',['600.00','199.80','100.00'])
 expect(plans.review(rows()).available).toBe(false)
 book.db.close()
})
it('跨页取足 1096 天，漏日或当日未收盘均拒绝',async()=>{
 let bad=false,requests=0
 const ok=new OkxMarket(async url=>{
  const u=new URL(String(url)),after=Number(u.searchParams.get('after'))
  if(!after)return Response.json({code:'0',data:[{instType:'SPOT',baseCcy:'BTC',quoteCcy:'USDT',instId:'BTC-USDT',state:'live',lotSz:'0.0001',minSz:'0.001',tickSz:'0.1'}]})
  requests++
  return Response.json({code:'0',data:Array.from({length:Number(u.searchParams.get('limit'))},(_,i)=>[String(after-86400000*(i+1)),0,0,0,'50000',0,0,0,bad?'0':'1'])})
 })
 bad=true
 await expect(ok.planDays('BTC',AbortSignal.timeout(6000))).rejects.toThrow()
 bad=false
 expect(await ok.planDays('BTC',AbortSignal.timeout(6000))).toHaveLength(1096)
 expect(requests).toBe(12)
})
