import {afterEach,expect,it,vi} from 'vitest';
import {Markets} from '../src/market/index.js';
import {Network,Limiter,ORIGINS} from '../src/network.js';
import {safeError} from '../src/errors.js';
import {TradingService} from '../src/service.js';
import {blank,spot,okx,synthetic,perm,snap} from './fixtures.js';

const names=['BTC','ETH','SOL','BNB','XRP','DOGE','ADA','AVAX','LINK','LTC'];
const overview={source:'binance',coins:['BTC']};
const ms=3600000,stamp=Date.parse('2026-12-26T02:51:24Z');
const raw='123.456789012345678901';
function mock(delay=0,broken=''){
 const calls:string[]=[];let active=0,peak=0;
 const api=new Markets(async input=>{
  const url=new URL(String(input)),symbol=url.searchParams.get('symbol')!;
  const method=url.pathname.split('/').at(-1)!;
  calls.push(method);peak=Math.max(peak,++active);
  if(delay)await new Promise(r=>setTimeout(r,delay));
  active--;
  const time=Date.now();
  switch(method){
   case 'exchangeInfo':return Response.json({symbols:names.map(c=>({symbol:c+'USDT',status:'TRADING',
     contractType:'PERPETUAL',marginAsset:'USDT',quoteAsset:'USDT'}))});
   case '24hr':return Response.json({symbol,lastPrice:raw,priceChangePercent:'-1.173',quoteVolume:'500',closeTime:time});
   case 'premiumIndex':if(symbol===broken)return new Response(null,{status:503});
     return Response.json({symbol,time,markPrice:raw,lastFundingRate:'0.0004'});
   case 'openInterest':return Response.json({symbol,openInterest:'3'});
   case 'fundingInfo':return Response.json([]);
   case 'fundingRate':return Response.json([0,1,2].map(i=>({symbol,rateType:i===1?'Special':'Regular',
     fundingTime:Number(url.searchParams.get('endTime'))-(2-i)*4*ms,fundingRate:['0.0003','0.004','-0.0001'][i]})));
   case 'klines':return Response.json(Array.from({length:22},(_,i)=>[time-(22-i)*ms,raw,raw,'100',raw,'4',time-(21-i)*ms-1]));
   case 'depth':return Response.json({T:time,bids:[[raw,'3']],asks:[['124','1']]});
   default:throw Error('unknown fixture');
  }
 });
 return {api,calls,peak:()=>peak};
}
afterEach(()=>{vi.useRealTimers();vi.unstubAllEnvs()});
function fixed(){vi.useFakeTimers();vi.setSystemTime(stamp);vi.stubEnv('TZ','America/New_York')}
it('时间包含采样时刻的本地偏移和毫秒，日汇总按 UTC',async()=>{
 fixed();const {api}=mock();
 const r=await api.query('market.overview',overview);
 expect(r.fetchedAt).toBe('2026-12-25T21:51:24-05:00');
 expect(r.items[0].asOf).toBe(r.fetchedAt);
 const q={coin:'BTC',source:'binance'};
 const k=await api.query('market.candles',{...q,interval:'1h'});
 expect(k.bars.at(-1)).toMatchObject({start:'2026-12-25T20:51:24-05:00',end:'2026-12-25T21:51:23.999-05:00'});
 expect(k.asOf).toBe(k.bars.at(-1).end);
 expect(k.asOfAgeMinutes).toBe(0);
 const f=await api.query('market.funding',q);
 expect(f.special[0].time).toBe('2026-12-25T17:51:24-05:00');
 expect(f.daily.at(-1).dayUTC).toBe('2026-12-26');
 vi.setSystemTime(Date.parse('2026-07-02T12:00:00Z'));
 expect((await mock().api.query('market.orderbook',q)).asOf).toBe('2026-07-02T08:00:00-04:00');
});
it('币安所有比例使用百分数，计算值八位有效数字，原价按原文返回',async()=>{
 fixed();const {api}=mock();const q={coin:'BTC',source:'binance'};
 const item=(await api.query('market.overview',overview)).items[0];
 expect(item).toMatchObject({change24hPct:'-1.173',ratePct:'0.04',hourlyPct:'0.005',annualizedPct:'43.8',markPrice:raw,openInterestUSD:'370.37037'});
 expect((await api.query('market.overview',{...overview,market:'spot'})).items[0].lastPrice).toBe(raw);
 const f=await api.query('market.funding',q);
 expect(f).toMatchObject({positivePct:'50',negativePct:'50',meanPct:'0.01',maxPct:'0.03',minPct:'-0.01',
  hourlyPct:'0.00125',annualizedPct:'10.95'});
 expect(f.special[0].ratePct).toBe('0.4');
 expect(f.daily.at(-1)).toMatchObject({meanPct:'-0.01',totalPct:'-0.01'});
 const book=await api.query('market.orderbook',q);
 expect(book.bid).toBe(raw);expect(book.spreadPct).toBeDefined();expect(book.depth[0].distancePct).toBe('0.1');
 const k=await api.query('market.candles',{...q,interval:'1h'});
 expect(k.indicators).toMatchObject({ema20:'123.45679',volumeRatioPct:'100'});expect(k.bars[0].close).toBe(raw);
 expect(JSON.stringify([item,f,book,k])).not.toMatch(/"(?:change24h|mean|rate|annualized|positive|negative|hourly|total|volumeRatio|spreadBps|percent)":/);
});
it('Hyperliquid 的百分数与币安同口径，上游没有时间仍为空',async()=>{
 const api=new Markets(async()=>Response.json([{universe:[{name:'BTC'}]},[{markPx:'12.0000',oraclePx:'11.5000',
   openInterest:'8',funding:'0.000005',prevDayPx:'10',dayNtlVlm:'500'}]]));
 const r=await api.query('market.overview',{coins:['BTC']});
 expect(r.asOf).toBeNull();expect(r.items[0]).toMatchObject({change24hPct:'20',ratePct:'0.0005',annualizedPct:'4.38',
  markPrice:'12.0000',oraclePrice:'11.5000'});
});
it('十个合约，每次往返 500ms，20 秒内完成，最多四路',async()=>{
 const {api,peak,calls}=mock(500),start=performance.now();
 const r=await api.query('market.overview',{...overview,coins:names});
 const elapsed=performance.now()-start;
 console.log('ten symbols',elapsed.toFixed(1),'ms, peak',peak(),'requests',calls.length);
 expect(elapsed).toBeLessThan(20000);expect(peak()).toBe(4);expect(r.items).toHaveLength(10);
},26000);
it('周期单独缓存 1 小时，报价仍在 5 秒后更新',async()=>{
 fixed();const {api,calls}=mock();
 for(const elapsed of [0,6000,ms-7000,ms+1]){
  vi.setSystemTime(stamp+elapsed);
  await api.query('market.overview',overview);
  expect(calls.filter(x=>x==='fundingRate')).toHaveLength(elapsed>=ms?2:1);
 }
 expect(calls.filter(x=>x==='premiumIndex')).toHaveLength(4);
});
it('单币失败保留其余币，全部失败仍返回错误，多工具共享并发额度',async()=>{
 const {api,peak}=mock(3,'ETHUSDT');
 const [r,b]=await Promise.all([api.query('market.overview',{...overview,coins:['BTC','ETH','SOL','BAD']}),
   api.query('market.overview',{...overview,market:'spot',coins:names})]);
 expect(peak()).toBeLessThanOrEqual(4);expect(b.items).toHaveLength(10);
 expect(r.items.map((i:any)=>i.symbol)).toEqual(['BTCUSDT','SOLUSDT']);
 expect(r.missing.map((i:any)=>i.coin)).toEqual(['ETH','BAD']);
 expect(r.note).toContain('ETH');
 await expect(api.query('market.overview',{...overview,coins:['ETH']})).rejects.toThrow('币安合约现在访问不到');
});
for(const code of [-2015,-1022,50101,50105,50113,50114]){
 it('新建和已保存连接分别提示并可恢复 '+code,async()=>{
  const input=code>0?okx:spot,url=code>0?ORIGINS.okx.global+'/api/v5/public/time':ORIGINS.binance.spot.test+'/api/v3/time';
  let reject=true;
  const net=new Network(input,async()=>Response.json({code},{status:code===50114?403:code>0?401:400}),new Limiter());
  const store={collect:async()=>synthetic,get:async()=>synthetic,put:vi.fn(),remove:vi.fn(),stop:vi.fn()};
  const svc=new TradingService({load:blank,save:vi.fn(),audit:vi.fn()},store,()=>({
   permissions:async()=>{if(reject)await net.request(url,'GET');return perm},
   snapshot:async()=>snap(),close:async()=>{}
  }));
  const expected='Key、Secret 或口令可能填错，也可能是 IP 限制或权限不对，请核对';
  const e=await svc.validate(input).catch(safeError);
  expect(e).toMatchObject({message:expected,retryable:true});expect(store.put).not.toHaveBeenCalled();
  reject=false;const draft=await svc.validate(input);await svc.save(draft!.id);
  reject=true;const c=(await svc.refresh(undefined,'timer')).connections[0];
  expect(c.state).toBe('degraded');expect(c.error?.message).toContain(expected);expect(store.remove).not.toHaveBeenCalled();
  reject=false;expect((await svc.refresh(undefined,'timer')).connections[0].state).toBe('connected');
 });
}
