import {expect,it,vi,afterEach} from 'vitest';
import {Binance,validateBN} from '../src/market/binance.js';
import {Markets} from '../src/market/index.js';
const root='https://fapi.binance.com/fapi/v1/',spot='https://data-api.binance.vision/api/v3/';
const symbol='BTCUSDT';
const params={coin:'BTC',source:'binance'};
const control={source:'binance',coins:['BTC']};
afterEach(()=>vi.useRealTimers());
it.each([['POST','depth',{symbol,limit:5}],['GET','fundingRate',{symbol,limit:201,startTime:1,endTime:2}],
 ['GET','klines',{symbol,interval:'1h',endTime:1,limit:500}],['GET','premiumIndex',{}],['GET','ticker/24hr',{}],
 ['GET','openInterest',{symbol,user:1}],['GET','depth',{symbol,limit:21}],['GET','ticker/price',{symbol}],
 ['GET','exchangeInfo',{key:'x'}],['GET','openInterest',{symbol:'NEWUSDT'}]] as const)('币安拒绝越界请求 %#',(method,path,p)=>{
 expect(()=>validateBN('perp',method,root+path,p as any)).toThrow();
});
it('限额和来源精确匹配',()=>{
 expect(()=>validateBN('spot','GET',root+'exchangeInfo',{})).toThrow();
 expect(()=>validateBN('perp','GET','https://fapi.binance.com.other/fapi/v1/depth',{symbol,limit:5})).toThrow();
 expect(validateBN('perp','GET',root+'premiumIndex',{symbol})).toBe(1);
 expect(validateBN('perp','GET',root+'klines',{symbol,interval:'1h',endTime:9,limit:499})).toBe(2);
 for(const [limit,cost] of [[5,2],[100,5],[500,10]])expect(validateBN('perp','GET',root+'depth',{symbol,limit})).toBe(cost);
 expect(validateBN('spot','GET',spot+'depth',{symbol,limit:100})).toBe(5);
});
function fixture(change:Record<string,any>={},schedule=true){
 const send=vi.fn(async(url:any,options:any)=>{
   const u=new URL(url);
   const p=u.pathname.split('/').at(-1);
   const cash=url.startsWith(spot),now=Date.now();
   expect(options).toMatchObject({method:'GET',redirect:'error',credentials:'omit'});
   expect(options.headers).toBeUndefined();
   if(!['exchangeInfo','fundingInfo'].includes(p!))expect(u.searchParams.get('symbol')).toBe(symbol);
   if(p==='exchangeInfo')return Response.json({symbols:[{symbol,status:'TRADING',contractType:'PERPETUAL',quoteAsset:'USDT',marginAsset:'USDT',...change}]});
   if(p==='fundingInfo')return Response.json(schedule?[{symbol,fundingIntervalHours:4}]:[]);
   if(p==='fundingRate')return Response.json([0,1,2].map(i=>({symbol,fundingRate:i===1?'0.002':'0.0008',
     fundingTime:now-(2-i)*2*3600000,rateType:i===1?'Special':'Regular'})));
   if(p==='klines')return Response.json([[now-1000,'2','3','1','3','8',now-5]]);
   if(p==='depth')return Response.json({bids:[['99','1']],asks:[['101','1']],...(cash?{}:{T:now})});
   if(p==='24hr')return Response.json({symbol,lastPrice:'12',quoteVolume:'55',priceChangePercent:'2.00',closeTime:now});
   if(p==='premiumIndex')return Response.json({symbol,markPrice:'13',time:now,lastFundingRate:'0.0004'});
   if(p==='openInterest')return Response.json({symbol,openInterest:'20'});
   throw Error('unexpected')
 });
 return {api:new Markets(send),send};
}
it.each(['perp','spot'])('%s 四项指标及不适用字段',async market=>{
 const {api,send}=fixture();
 vi.useFakeTimers();
 const cash=market==='spot';
 const q=(name:string,args=params)=>api.query('market.'+name,{...args,market});
 const r=await api.query('market.overview',{...control,market});
 expect(r).toMatchObject({market,source:'binance',symbol,quote:'USDT',stale:false,environment:'live'});
 expect(r.items[0]).toMatchObject(cash?{lastPrice:'12',ratePct:null,markPrice:null,openInterest:null}:
   {openInterestUSD:'260',markPrice:'13',lastPrice:null,hours:4,hourlyPct:'0.01'});
 expect((await q('orderbook')).bid).toBe('99');
 expect((await api.query('market.candles',{...params,market,interval:'1h'})).bars[0].closed).toBe(true);
 expect((await q('funding')).meanPct).toBe(cash?null:'0.08');
 expect(send.mock.calls.every(([url])=>url.startsWith(cash?spot:root))).toBe(true);
});
it('缺省周期按 8 小时，核对常规时间差后改用实际值',async()=>{
 vi.useFakeTimers();const {api}=fixture({},false);
 const r=await api.query('market.funding',params);
 expect(r).toMatchObject({hours:4,declaredHours:8,hourlyPct:'0.02'});expect(r.note).toContain('不一致');
});
it.each([{status:'SETTLING'},{quoteAsset:'USD'},{marginAsset:'BTC'},{contractType:'TRADIFI_PERPETUAL'}])('过滤非准入合约 %#',async change=>{
 const {api}=fixture(change);
 await expect(api.query('market.overview',control)).rejects.toThrow('币安暂不支持');
 await expect(api.query('market.overview',{...control,coins:['FOO']})).rejects.toThrow('币安暂不支持');
});
it.each([403,451,301,500,'disconnect','timeout','schema'])('不可用时明确失败且不换源 %#',async status=>{
 const send=vi.fn(async()=>{
   if(typeof status==='number')return new Response(null,{status});
   if(status==='schema')return Response.json({});
   throw Error(status);
 });
 await expect(new Markets(send).query('market.overview',control)).rejects.toThrow('币安合约现在访问不到');
 expect(send).toHaveBeenCalledTimes(1);
});
it.each([418,429])('限流停用 %i',async status=>{
 vi.useFakeTimers();const send=vi.fn(async()=>new Response(null,{status,headers:{'retry-after':'3'}}));
 const api=new Markets(send);
 const error=status===418?'停止全部':'限流';
 await expect(api.query('market.overview',control)).rejects.toThrow(error);
 await expect(api.query('market.overview',{...control,market:status===418?'spot':'perp'})).rejects.toThrow(error);
 expect(send).toHaveBeenCalledTimes(1);
 vi.advanceTimersByTime(3001);
 await expect(api.query('market.overview',control)).rejects.toThrow(error);
 expect(send).toHaveBeenCalledTimes(status===418?1:2);
});
