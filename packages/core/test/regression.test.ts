import {it,expect} from 'vitest';
import {Network,ORIGINS,Limiter} from '../src/network.js';
import {Adapter} from '../src/adapters.js';
import {spot,okx,fixture,hl,synthetic,market,swap} from './fixtures.js';
import * as p from '../src/parsers.js';
import {estimateUsdt} from '../src/valuation.js';
for(const [status,code,expected] of [[400,-1021,'CLOCK_SKEW'],[400,-1003,'RATE_LIMIT'],[401,50102,'CLOCK_SKEW'],[401,50110,'REGION_OR_IP_DENIED'],[400,-2015,'REGION_OR_IP_DENIED'],[404,999,'TEMPORARY'],[401,50111,'AUTH_INVALID'],[400,-2014,'AUTH_INVALID']] as const){
 it('错误分类 '+code,async()=>{
  const input=code>=50000?okx:spot;
  const url=input===okx?ORIGINS.okx.global+'/api/v5/public/time':ORIGINS.binance.spot.test+'/api/v3/time';
  const n=new Network(input,async()=>Response.json({code},{status}),new Limiter());
  await expect(n.request(url,'GET')).rejects.toMatchObject({code:expected});
 });
}
it('没有明确错误码的 401 不能清空凭据',async()=>{
  const n=new Network(spot,async()=>Response.json({},{status:401}),new Limiter());
  await expect(n.request(ORIGINS.binance.spot.test+'/api/v3/time','GET')).rejects.toMatchObject({code:'TEMPORARY'});
});
it('多语言行情跳过非法单项',()=>{
 const m={symbol:'你好USDT',baseAsset:'你好',quoteAsset:'USDT'};
 for(const x of ['<b>','A\u202e','x\u200b','a\nb','\u0000'])expect(()=>p.label(x)).toThrow();
 expect(p.binancePrices({symbols:[m,...market.symbols,null]},[null,{symbol:m.symbol,price:'1'},{symbol:'BTCUSDT',price:'?'}],1)).toHaveLength(1);
 expect(p.okxPrices({data:[{instId:'中文-USDT',last:'1'},{instId:'BTC-USDT',last:'x'}]},1)).toHaveLength(1);
});
it('单项规格缺失时保留可用仓位并告警',async()=>{
 const a=new Adapter(okx,'id',synthetic);
 (a as any).get=async(path:string)=>path==='account/positions'?{data:[...(fixture('https://a/api/v5/account/positions') as any).data,{instId:'X-USDT-SWAP',instType:'SWAP',pos:'1'}]}:fixture('https://a/api/v5/'+path);
 const s=await a.snapshot(new AbortController().signal);
 expect(s.positions).toHaveLength(1);expect(s.partial).toBe(true);expect(s.warnings.join('')).toMatch(/1.*仓位/);
 await a.close();
});
it('USDT0 按真实反向中间价折算',()=>{
 const prices=p.hlPrices({tokens:[{index:268,name:'USDT0'},{index:0,name:'USDC'}],universe:[{name:'@166',tokens:[268,0]}]}, {'@166':'1.25'},1);
 expect(estimateUsdt(p.hlBalances({marginSummary:{accountValue:'10'}},1),prices,1).valueUsdt).toBe('8');
});
it('不确定的空统一账户不宣称完整',async()=>{
 const a=new Adapter(hl,'id');
 (a as any).info=async(type:string)=>type==='clearinghouseState'?{marginSummary:{accountValue:'0'},assetPositions:[]}:fixture('https://a/info',{body:JSON.stringify({type})});
 const s=await a.snapshot(new AbortController().signal);
 expect(s.partial).toBe(true);expect(s.warnings.join('')).toContain('统一账户');
});
it('重复刷新只下载一次规格，新币触发更新',async()=>{
 let count=0;const input={...spot,environment:'live' as const};
 for(let i=0;i<4;i++){
  const a=new Adapter(input,'id',synthetic);
  (a as any).get=async(path:string)=>{
   if(path==='exchangeInfo'){count++;return {symbols:i<2?market.symbols:[...market.symbols,{symbol:'ETHUSDT',baseAsset:'ETH',quoteAsset:'USDT'}]};}
   if(path==='ticker/price'&&i>=2)return [{symbol:'ETHUSDT',price:'9'}];
   return fixture('https://a/api/v3/'+path)
  };
  await a.snapshot(new AbortController().signal);await a.close();
  expect(count).toBe(i<2?1:2);
 }
});
