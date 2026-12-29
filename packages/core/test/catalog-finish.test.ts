import {it,expect} from 'vitest'
import {Catalog,build,change} from '../src/market/catalog/catalog.js'
import {Quotes} from '../src/market/catalog/quotes.js'
import {request} from '../src/market/catalog/policy.js'
import {Wire} from '../src/market/catalog/wire.js'
import {fixture,frozen} from './frozen.js'
import seed from '../src/market/catalog/spot-index.json' with {type:'json'}
const signal=()=>AbortSignal.timeout(1500)
it('单品种元数据先于全表，表阻塞时现货仍返回，后台写回一次',async()=>{
 const calls:URL[]=[]
 let unblock!:()=>void
 const hold=new Promise<void>(r=>unblock=r)
 let written=0
 const q=new Quotes(new Wire(async u=>{
  const url=new URL(String(u))
  calls.push(url)
  if(!url.searchParams.has('symbol'))await hold
  return Response.json(fixture(u))
 }),{read:()=>undefined,write:()=>{written++}})
 const pair=await q.pick('BTC','spot',signal())
 expect(pair.symbol).toBe('BTCUSDT')
 expect(calls[0].search).toBe('?symbol=BTCUSDT')
 expect(written).toBe(0)
 const pair2=await q.pick('TSLAB','spot',signal())
 expect(pair2.kind).toBe('stock')
 expect(calls.filter(u=>u.searchParams.has('symbolStatus'))).toHaveLength(1)
 unblock()
 const table=await q.catalog.get('spot',signal())
 expect(table.stale).toBe(false);expect(written).toBe(1)
})
it('固定清单逐条对应已核验的公开快照，禁止混合参数和伪造返回',async()=>{
 const raw=frozen('spot-exchangeInfo').symbols,group=new Set(frozen('spot-group').symbols.map((x:any)=>x.baseAsset))
 expect(seed).toEqual(Object.fromEntries(raw.filter((x:any)=>x.status==='TRADING').map((x:any)=>[x.symbol,[x.baseAsset,x.quoteAsset,group.has(x.baseAsset)]])))
 for(const s of ['UNKNOWN','BTCUSDT/../'])expect(()=>request('spot','exchangeInfo',{symbol:s},new Set())).toThrow()
 expect(()=>request('spot','exchangeInfo',{symbol:'BTCUSDT',permissions:'TRD_GRP_261'},new Set(['BTCUSDT']))).toThrow()
 const fake=new Catalog(new Wire(async()=>Response.json({symbols:[{symbol:'BTCUSDT',baseAsset:'ETH',quoteAsset:'USDT'}]})))
 await expect(fake.spot('BTC',signal())).rejects.toThrow(/不一致/)
})
it('冷缓存只供展示，后台更新失败标记最后时间，不能用于现价',async()=>{
 const old=build('spot',frozen('spot-exchangeInfo'),[],undefined,1000)
 const q=new Quotes(new Wire(async()=>{throw Error('offline')}),{read:()=>old,write:()=>{throw Error('不能覆盖')}})
 const r=await q.catalog.get('spot',signal())
 expect(r.stale).toBe(true);expect(r.warning).toContain('1970-01-01T00:00:01')
 await expect(q.pick('BTC','spot',signal())).rejects.toThrow(/连接失败/)
})
it('调用者放弃等待，全表下载仍可完成',async()=>{
 let release!:()=>void
 const c=new Catalog(new Wire(async u=>{
  if(String(u).includes('symbolStatus'))await new Promise<void>(r=>release=r)
  return Response.json(fixture(u))
 }))
 const cancel=new AbortController()
 const wait=c.get('spot',cancel.signal)
 await new Promise(r=>setTimeout(r,10))
 cancel.abort()
 await expect(wait).rejects.toThrow(/后台/)
 release();expect((await c.get('spot',signal())).stale).toBe(false)
})

it('复核品种身份和结算，不用相似代码继承提醒',()=>{
 const pair=build('usdm',frozen('usdm-exchangeInfo')).rows.find(p=>p.symbol==='TSLAUSDT')!
 expect(pair.kind).toBe('stock')
 expect(change(pair,[])).toContain('下线')
 expect(change(pair,[{...pair,symbol:'NEWUSDT'}])).toContain('改名')
 expect(change(pair,[{...pair,status:'SETTLING'}])).toContain('结算')
 expect(change({...pair,kind:'premarket'},[pair])).toContain('换类')
 expect(change(pair,[{...pair,unitMultiplier:2}])).toContain('换类')
 expect(change(pair,[pair])).toBeNull()
})
