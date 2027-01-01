import {test,expect} from 'vitest'
import {Markets} from '../src/market/index.js'
function mock(override:Record<string,unknown>={}){
 const called:string[]=[]
 const now=Date.now(),stamp=String(now)
 const m=new Markets(async (url,options)=>{
  const u=new URL(String(url))
  expect(u.origin).toBe('https://www.okx.com')
  expect(options?.method).toBe('GET')
  expect(options?.redirect).toBe('error')
  expect(options?.headers).toBeUndefined()
  const route=u.pathname.slice('/api/v5/'.length)
  called.push(route)
  const instId=u.searchParams.get('instId')
  const spot=instId==='ETH-USDT'
  const row={instId,ts:stamp}
  const data:Record<string,any>={
   'public/instruments':[{...row,instType:spot?'SPOT':'SWAP',state:'live',ctType:'linear',settleCcy:'USDT',ctValCcy:'ETH',baseCcy:'ETH',quoteCcy:'USDT',ctVal:'0.1',minSz:'1',lotSz:'1',tickSz:'0.01'}],
   'market/ticker':[{...row,last:'2000',open24h:'1600',volCcy24h:'5'}],
   'market/books':[{ts:stamp,bids:[['1999.99','8','0','1']],asks:[['2000','2','0','2']]}],
   'market/candles':[[String(Math.floor(now/3600000)*3600000-3600000),'1700','2050','1650','2000','100','10','20500','1']],
   'public/mark-price':[{...row,markPx:'2001'}],
   'public/open-interest':[{...row,oiCcy:'8',oi:'80'}],
   'public/funding-rate':[{...row,fundingTime:stamp,nextFundingTime:String(now+28800000),fundingRate:'0.0001'}],
   'public/funding-rate-history':[{...row,fundingTime:String(now-28800000),realizedRate:'0.0001'}],...override}
   return Response.json({code:'0',data:data[route]})
 })
 return {called,m}
}
const a={source:'okx',market:'perp',coin:'ETH'}
test('USDT swap pricing and base quantities',async()=>{
 const {m}=mock()
 const x=await m.query('market.overview',{source:a.source,coins:['ETH']})
 expect(x.items[0]).toMatchObject({openInterest:'8',ratePct:'0.01',change24hPct:'25',openInterestUSD:'16008'})
 expect((await m.okx.depth({symbol:a.coin,market:'perp'})).bids[0]).toEqual(['1999.99','0.8'])
 const k=await m.query('market.candles',{...a,interval:'1h',limit:1})
 expect(k.bars[0].volume).toBe('10')
 const r=await m.query('market.funding',a)
 expect(r.hours).toBe(8)
})
test('spot uses quote turnover directly, no derivatives',async()=>{
 const {m,called}=mock()
 const x=await m.query('market.overview',{source:a.source,market:'spot',coins:['ETH']})
 expect(x.items[0]).toMatchObject({symbol:'ETH-USDT',openInterest:null,turnover:'5'})
 expect(called).toEqual(['public/instruments','market/ticker'])
})
test('missing market and off-pair responses fail closed',async()=>{
 const {m}=mock({'public/instruments':[]})
 await expect(m.query('market.overview',{source:a.source,coins:['ETH']})).rejects.toThrow('欧易')
 await expect(mock({'market/ticker':[{instId:'BTC-USDT'}]}).m.query('market.overview',{source:a.source,coins:['ETH']})).rejects.toThrow('其他交易对')
})
