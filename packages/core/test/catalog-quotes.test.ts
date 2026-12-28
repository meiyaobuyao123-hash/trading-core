import {expect,it} from 'vitest';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fixture} from './frozen.js';
import {Quotes} from '../src/market/catalog/quotes.js';
import {Wire} from '../src/market/catalog/wire.js';
import {onDisk} from '../../../integrations/market-store.js';
const source='binance';
export const simulate=async(input:URL|RequestInfo)=>{
 const u=new URL(String(input)),symbol=u.searchParams.get('symbol');
 if(u.pathname.endsWith('/openInterest')&&!u.pathname.startsWith('/eapi'))return Response.json({symbol,openInterest:'40'});
 if(u.pathname.endsWith('/fundingRate'))return Response.json(['Regular','Special','Regular'].map((rateType,i)=>({symbol,fundingTime:Date.now()-(3-i)*3600000,rateType,fundingRate:i===1?'0.990':'0.001'})));
 if(u.pathname.endsWith('/fundingInfo'))return Response.json([{symbol:'TSLAUSDT',fundingIntervalHours:4},{symbol:'NVDAUSDT',fundingIntervalHours:8}]);
 return Response.json(fixture(u))
};
const quotes=()=>new Quotes(new Wire(simulate));
it('合约价和股票代币价不混用，部分失败单列',async()=>{
 const q=quotes();
 const a=await q.query('market.overview',{source,coins:['TSLA','NVDA','NO_SUCH']});
 expect(a.items[0]).toMatchObject({kind:'stock',region:'us',priceType:'perp_mark',hours:4,changeBasis:'24h'});
 expect(a.items[1].hours).toBe(8);expect(a.missing[0].coin).toBe('NO_SUCH');
 const b=await q.query('market.overview',{source,market:'spot',coins:['TSLAB']});
 expect(b.items[0]).toMatchObject({kind:'stock',underlying:'TSLA',priceType:'token_last',multiplier:null,markPrice:null})
});
it('资金费率按指定周期，Special 单列且不参与年化和均值',async()=>{
 const r=await quotes().query('market.funding',{source,coin:'TSLA'});
 expect(r).toMatchObject({hours:4,count:2,meanPct:'0.1',annualizedPct:'219'});
 expect(r.special[0].ratePct).toBe('99');
});
it('界限、行情时间与时段查询',async()=>{
 const q=quotes();
 const c=await q.query('market.candles',{source,coin:'XAU',interval:'1h',limit:120});
 expect(c).toMatchObject({dayBoundary:'UTC',includesClosedHours:true,kind:'commodity',possibleSplit:false});
 expect(c.bars.length).toBeGreaterThan(1);expect(JSON.stringify(c).length).toBeLessThanOrEqual(6000);
 const ob=await q.query('market.orderbook',{source,coin:'NVDA'});expect(ob.depth.length).toBe(3);
 const s=await q.query('market.session',{});expect(s.items).toHaveLength(7);
 await expect(q.query('market.session',{region:'EU'})).rejects.toThrow();
 await expect(new Quotes(new Wire(async()=>Response.json({}))).query('market.session',{})).rejects.toThrow();
});
it('隔离目录持久化，断网时只读旧表，不给出上次的价格',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'money-list-'));
 const old=await new Quotes(new Wire(simulate),onDisk(dir)).catalog.get('usdm',AbortSignal.timeout(1000));
 const off=new Quotes(new Wire(async()=>{throw Error()}),onDisk(dir));
 const copy=await off.catalog.get('usdm',AbortSignal.timeout(1000));
 expect(copy.stale).toBe(true);expect(copy.rows).toEqual(old.rows);
 await expect(off.query('market.overview',{source,coins:['TSLA']})).rejects.toThrow(/过期/)
})
