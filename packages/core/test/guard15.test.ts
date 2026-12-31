import {it,expect} from 'vitest'
import {route} from '../src/trade/adapters/transport.js'
import {fixture} from './sim15.js'

it('rejects origins outside fixed trading hosts even with a listed method',()=>{
 const list=['POST /info']
 for(const origin of ['http://api.hyperliquid.xyz','https://example.invalid','https://api.hyperliquid.xyz@127.0.0.1','https://api.hyperliquid.xyz:444','https://api.hyperliquid.xyz/a']){
  expect(()=>route(origin,'/info','POST',list)).toThrow()
 }
 for(const path of ['/unknown','/info?x=1','/info#x','/info/../info','/INFO']){
  expect(()=>route('https://api.hyperliquid.xyz',path,'POST',list)).toThrow()
 }
 expect(()=>route('https://api.hyperliquid.xyz','/info','GET',list)).toThrow()
})
it('rejects protection created with a price that differs from the confirmation',async()=>{
 const {intent,broker,calls}=fixture('hyperliquid')
 try{
  await broker.submit(intent)
  await expect(broker.submit({...intent,side:'sell',purpose:'protect',price:'2',level:99})).rejects.toThrow()
  expect(calls).toHaveLength(2)
 }finally{broker.db.close()}
})
