import {expect,it} from 'vitest';
import {Wire} from '../src/market/catalog/wire.js';
import {Explore} from '../src/market/catalog/explore.js';
import {fixture} from './frozen.js';
const fresh=()=>new Explore(new Wire(async u=>Response.json(fixture(u))));
it('优先精确命中、只提示可用来源',async()=>{
 const q=fresh();
 const a=await q.query('market.search',{query:'TSLA'});
 expect(a.items.map((i:any)=>i.symbol)).toContain('TSLABUSDT');
 const hint=await q.hint({query:'TSLA',market:'perp'},AbortSignal.timeout(500));
 expect(hint).toMatchObject({availableOn:'binance',symbol:'TSLAUSDT'});
 expect(hint).not.toHaveProperty('price');
});
it('股票、币种两个榜单，缓存和长度',async()=>{
 const q=fresh();
 for(const kind of ['stock','crypto'])for(const sort of ['turnover','gainers','losers']){
   const a=await q.query('market.rank',{kind,sort,limit:20,minTurnover:0});
   expect(a.items.length).toBeGreaterThan(1);expect(JSON.stringify(a).length).toBeLessThanOrEqual(4000);
   for(const [i,t] of a.items.entries()){
     expect(t.kind).toBe(kind);
     if(i){
       const key=sort==='turnover'?'turnover':'change24hPct';
       expect((Number(a.items[i-1][key])-Number(t[key]))*(sort==='losers'?-1:1)).toBeGreaterThanOrEqual(0)
     }
   }
 }
 expect(q.wire.usage()[0].used).toBeLessThanOrEqual(55)
});
it('按统计区间对齐持仓、多空、主动买卖与基差，缺失不补零',async()=>{
 const q=fresh();
 const a=await q.query('market.positioning',{coin:'BTC',limit:48});
 expect(a.series.some((row:any)=>row.takerRatio&&row.basisPct&&row.accountRatio)).toBe(true);
 expect(JSON.stringify(a).length).toBeLessThanOrEqual(6000)
});
it.each([['search',{query:'BTC'},{query:'!'}],['rank',{}, {limit:100}],['positioning',{coin:'BTC'},{coin:'BTC',period:'3h'}]] as const)('上游失败与异常参数 %s',async(k,good,bad)=>{
 await expect(fresh().query('market.'+k,bad)).rejects.toThrow();
 const off=new Explore(new Wire(async()=>new Response(null,{status:502})));
 await expect(off.query('market.'+k,good)).rejects.toThrow()
});
it('10 个原品种保留结构，并行上限 4，合并全量请求',async()=>{
 let cur=0,peak=0;const count=new Map<string,number>();
 const q=new Explore(new Wire(async u=>{
   const url=new URL(String(u)),key=url.pathname.split('/').at(-1)!;
   count.set(key,(count.get(key)??0)+1);cur++;peak=Math.max(peak,cur);
   try{
     await new Promise(r=>setTimeout(r,5));
     const symbol=url.searchParams.get('symbol');
     if(key==='openInterest')return Response.json({symbol,openInterest:'10'});
     if(key==='fundingRate')return Response.json([]);
     return Response.json(fixture(u))
   }finally{cur--}
 }));
 const coins=['BTC','ETH','SOL','BNB','XRP','DOGE','ADA','AVAX','LINK','LTC'];
 const result=await q.query('market.overview',{coins,source:'binance'});
 expect(result.items).toHaveLength(10);expect(peak).toBeLessThanOrEqual(4);
 for(const k of ['24hr','premiumIndex','fundingInfo'])expect(count.get(k)).toBe(1);
 for(const row of result.items)for(const k of ['symbol','markPrice','ratePct','hourlyPct','annualizedPct','openInterest','openInterestUSD','change24hPct','turnover','asOf'])expect(row).toHaveProperty(k)
})
