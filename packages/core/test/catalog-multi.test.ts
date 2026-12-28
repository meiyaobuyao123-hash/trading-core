import {expect,it} from 'vitest';
import {AllMarkets} from '../src/market/catalog/all.js';
import {Wire} from '../src/market/catalog/wire.js';
import {fixture,frozen} from './frozen.js';
import {build} from '../src/market/catalog/catalog.js';
import {interest} from '../src/market/catalog/format.js';
const api=()=>new AllMarkets(new Wire(async u=>{
 const url=new URL(String(u));
 if(url.pathname==='/fapi/v1/openInterest')return Response.json({symbol:url.searchParams.get('symbol'),openInterest:'90'});
 if(url.pathname.endsWith('fundingRate'))return Response.json([{fundingTime:Date.now()-10000,rateType:'Regular',fundingRate:'0.00001',symbol:url.searchParams.get('symbol')}]);
 return Response.json(fixture(u))
}));
it('指定到期日，按指数价找平值，持仓比和 IV 取自响应',async()=>{
 const v=await api().query('market.options',{underlying:'BTC',expiry:'2027-03-26'});
 expect(v.expiries.length).toBe(1);expect(v.expiries[0].strikes.length).toBeLessThanOrEqual(20);
 expect(Number(v.expiries[0].putCallRatio)).toBeGreaterThan(0);
 expect(v.expiries[0].callIVPct).toBeTruthy();expect(JSON.stringify(v).length).toBeLessThanOrEqual(8000);
 const all=await api().query('market.options',{underlying:'BTC'});
 expect(all.expiries.length).toBe(12);expect(all.expiries.filter((r:any)=>r.reason)).toHaveLength(11)
});
it('拒绝不合法到期日和不可用来源',async()=>{
 await expect(api().query('market.options',{underlying:'SOL',expiry:'bad'})).rejects.toThrow(/到期/);
 await expect(new AllMarkets(new Wire(async()=>Response.json([]))).query('market.options',{underlying:'BTC'})).rejects.toThrow()
});
it('币本位按面值和标记换算',()=>{
 const p=build('coin',frozen('coin-exchangeInfo')).rows[0];
 expect(interest(p,'200','50000')).toEqual({openInterest:'0.4',openInterestUSD:'20000'});
 expect(interest({...p,contractSize:undefined},100,'50000').openInterest).toBeNull()
});
it.each([['coin_m','BTCUSD_PERP'],['delivery','BTCUSDT_270326'],['alpha','ALPHA_1156USDT'],['spot','BTCUSDT'],['perp','BTCUSDT']])('%s 概览、K 线、盘口和适用的费率',async (market,coin)=>{
 const q=api(),a={source:'binance',market};
 const v=await q.query('market.overview',{...a,coins:[coin]});expect(v.items[0].symbol).toBe(coin);
 if(market==='delivery')expect(v.items[0].expiry).toBeTruthy();
 const c=await q.query('market.candles',{...a,coin,interval:'1h'});expect(c.bars.length).toBeGreaterThan(0);
 const d=await q.query('market.orderbook',{...a,coin});expect(d.depth.length).toBe(3);
 if(market==='coin_m'||market==='perp')expect((await q.query('market.funding',{...a,coin})).count).toBe(1)
})
