import {expect,it} from 'vitest'
import {Book} from '../src/strategy/book.js'
import {Plans,lossEstimate} from '../src/strategy/plans.js'
import {Strategy} from '../src/strategy/engine.js'
const args={months:36,drawdown:15,core:50,stable:40,strategies:10}
const lines=['三年回撤15%']
const day=86400000
const start=Date.UTC(2026,0,1)
it('草稿证据、修改、确认、到期、同一时间仅一份',async()=>{
 let clock=start
 const b=new Book(':memory:'),p=new Plans(b,()=>clock)
 expect(()=>p.draft(args,['帮我规划'],'a')).toThrow()
 expect(()=>p.draft({...args,stable:39},lines,'a')).toThrow()
 const a=p.draft(args,lines,'a').plan
 expect(a.thresholdSource).toBe('默认')
 const c=p.draft({...args,threshold:6},lines,'a').plan
 expect(()=>p.control({op:'planAccept',id:a.id,approved:true})).toThrow()
 expect(()=>p.control({op:'planAccept',id:c.id})).toThrow()
 p.control({op:'planAccept',id:c.id,approved:true})
 const x=p.draft(args,lines,'a')
 clock+=day
 expect(()=>p.control({op:'planAccept',id:x.plan.id,approved:true})).toThrow()
 const s=new Strategy(b,async()=>{throw Error()})
 expect((await s.request('planAccept',{session:'a',args:{approved:true},lines})).ok).not.toBe(true)
 expect(s.plans.view().current.id).toBe(c.id)
})
it('不重复占用、缺价不复核、6% 偏差七天去重、补跑、忽略模拟',()=>{
 let now=start
 const b=new Book(':memory:'),p=new Plans(b,()=>now)
 const d=p.draft(args,lines,'a').plan
 p.control({op:'planAccept',id:d.id,approved:true})
 const rows=[{symbol:'ETH',id:'aa',environment:'live',kind:'spot',amount:'56',currency:'USDT'},
 {symbol:'USDT',id:'bb',environment:'live',kind:'spot',amount:'44',strategy:'10',currency:'USDT'},
 {symbol:'USDC',id:'cc',environment:'test',amount:'100000',currency:'USDT'}]
 const missing=[...rows,{...rows[0],symbol:'USDC',currency:'USDC',id:'uu'}]
 expect(p.review(missing).available).toBe(false)
 expect(p.review(missing,['uu']).available).toBe(true)
 expect(p.view().reviews).toHaveLength(0)
 const r=p.review(rows)
 expect('diff' in r&&r.diff).toEqual(['6.00','-6.00','0.00'])
 expect(p.view().reviews[0].alert).toHaveLength(2)
 now+=day*6;p.review(rows)
 expect(p.view().reviews[0].alert).toHaveLength(0)
 now+=day;p.review(rows)
 expect(p.view().reviews[0].alert).toHaveLength(2)
 p.control({op:'planHandled',id:d.id})
 now+=day*9;p.review(rows)
 expect(p.view().reviews[0].alert).toHaveLength(0)
 now+=day*35;p.review(rows)
 expect(p.view().reviews[0].due).toBe(true)
 expect(JSON.stringify(p.status())).not.toContain('100.00')
 expect(p.status(true).review.total).toBe('100.00')
})
it('手工现金、改类别、汇率和过期提示',()=>{
 let clock=start
 const b=new Book(':memory:'),p=new Plans(b,()=>clock)
 const d=p.draft(args,lines,'a').plan
 p.control({op:'planAccept',id:d.id,approved:true})
 const money={currency:'CNY',date:'2026-01-01'}
 const state=p.control({op:'planAsset',category:0,amount:'10',name:'现金',...money})
 p.control({op:'planClass',id:state.manual[0].id,category:1})
 expect(p.review([]).available).toBe(false)
 p.control({op:'planRate',amount:'0.14',...money})
 clock+=91*day
 const r=p.review([])
 expect(r.notes).toHaveLength(2)
 expect('amounts' in r&&r.amounts).toEqual(['0.00','1.40','0.00'])
})
it('缺失超过20%拒绝，固定日线按月重置',()=>{
 const flat=Array(1096).fill(100)
 expect(lossEstimate([null,flat],[21,79])).toBeNull()
 expect(lossEstimate([flat,flat.slice(1).concat(50)],[80,20])).toBe('10')
})
