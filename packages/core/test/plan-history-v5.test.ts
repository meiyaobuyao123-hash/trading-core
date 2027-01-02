import {it,expect,vi} from 'vitest'
import {Securities} from '../src/data/securities.js'
import {Book} from '../src/strategy/book.js'
import {Plans} from '../src/strategy/plans.js'

const day=86400000,end=Date.parse('2026-12-31T00:00:00Z')
function series() {
 return Array.from({length:1110},(_,i)=>{
  const d=new Date(end+(i-1110)*day)
  return {time:d.toISOString().slice(0,10)+' 00:00:00',closePrice:i===1109?50:100,weekday:d.getUTCDay()}
 }).filter(r=>r.weekday!==0&&r.weekday!==6)
}
function source(bars=series(),base:Record<string,unknown>={}){
 const call=vi.fn(async(id:number,query:any):Promise<any>=>{
  if(id===3202)return {staticInfoList:[{basic:{secType:3,security:query.securityList[0]}}]}
  if(id===3104)return {remainQuota:1,...base}
  expect(id).toBe(3103)
  expect(query).toMatchObject({klType:2,rehabType:1,beginTime:'2023-12-17',endTime:'2026-12-30',extendedTime:false})
  expect(query).not.toHaveProperty('account')
  return {security:query.security,klList:bars,...base}
 })
 return {call,sec:new Securities({connected:true,call})}
}
it('港美股历史只发代码，周末承接最近收盘价，最近一根纳入估算，不重复扣历史额度',async()=>{
 for(const symbol of ['HK.00700','US.AAPL']){
  const {sec,call}=source()
  const h=await sec.planDays(symbol,end)
  expect(h).toHaveLength(1096)
  expect(h.at(-1)).toBe(50)
  expect(h.at(-4)).toBe(100)
  expect(await sec.planDays(symbol,end)).toEqual(h)
  expect(call.mock.calls.map(([n])=>n)).toEqual([3202,3104,3103])
 }
})
it('拒绝错误标的、未完成分页、缺年、长时间缺报价和异常价格，额度不足不申请历史',async()=>{
 const bad=series();bad[100].closePrice=0
 for(const x of [source(series().slice(80)),source(series().slice(0,-17)),source(bad),source(series(),{security:{code:'META',market:11}}),source(series(),{nextReqKey:[1]})]){
  await expect(x.sec.planDays('US.AAPL',end)).rejects.toThrow()
 }
 const limited=source(series(),{remainQuota:0})
 await expect(limited.sec.planDays('US.AAPL',end)).rejects.toThrow()
 await expect(limited.sec.planDays('US.AAPL?x=1',end)).rejects.toThrow()
 expect(limited.call.mock.calls.some(([op])=>op===3103)).toBe(false)
})
it('股票日线进入规划，未开通或数据不足时不把回撤写成零，不发送余额或账户',async()=>{
 for(const available of [true,false]){
  const book=new Book(':memory:'),plans=new Plans(book)
  try{
   plans.control({op:'planManual',values:[36,15,50,40,10]})
   const read=vi.fn(async(code:string)=>{
    if(!available)throw Error('offline')
    return source().sec.planDays(code,end)
   })
   await plans.prepare([{environment:'live',id:'s',kind:'equity',symbol:'US.AAPL',amount:'123',currency:'USD'}],{} as any,AbortSignal.timeout(6000),read)
   expect(read.mock.calls).toEqual([['US.AAPL']])
   expect(plans.view().draft.estimated).toBe(available?'30':null)
  }finally{book.db.close()}
 }
})
it('USDC 只接受真实正价格，主来源失效且许可允许时才查询备用公开来源',async()=>{
 for(const allowed of [false,true]){
  const book=new Book(':memory:'),plans=new Plans(book)
  try{
   const rows=[{environment:'live',id:'b',kind:'spot',symbol:'USDC',currency:'USDC',rate:'1'}]
   const calls:string[]=[]
   await plans.prepare(rows,{query:async(_:string,p:any)=>{calls.push(p.source);return {items:[{lastPrice:p.source==='okx'?'nan':'0.9998'}]}}} as any,AbortSignal.timeout(5000),undefined,allowed)
   expect(calls).toEqual(allowed?['okx','binance']:['okx'])
   expect(rows[0].rate).toBe(allowed?'0.9998':undefined)
  }finally{book.db.close()}
 }
})
