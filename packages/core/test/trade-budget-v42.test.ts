import {expect,it} from 'vitest'
import {TradeAllowance} from '../src/trade/adapters/allowance.js'
for(const [venue,n,url,type,wait] of [
 ['hyperliquid',30,'https://api.hyperliquid.xyz/info','frontendOpenOrders',60000],
 ['binance',240,'https://fapi.binance.com/fapi/v3/account','',60000],
 ['okx',5,'https://www.okx.com/api/v5/account/positions','',2000]] as const){
 it(venue+' only defers scheduling at half budget',async()=>{
  let at=0,arrived=0
  const a=new TradeAllowance(venue,()=>at)
  const send=a.observe(async()=>{arrived++;return {status:200,body:[],headers:new Headers()}})
  const query=()=>send({url,method:type?'POST':'GET',body:JSON.stringify({type}),headers:{}},new AbortController().signal)
  for(let i=0;i<n;i++){expect(a.canSchedule()).toBe(true);await query()}
  expect(a.canSchedule()).toBe(false)
  await query();expect(arrived).toEqual(n+1)
  at=wait-1;expect(a.canSchedule()).toBe(false)
  at=wait;expect(a.canSchedule()).toBe(true)
 })
}
