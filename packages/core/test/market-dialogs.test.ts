// Scripted decisions only. No model or network is involved.
import {it,expect,vi,afterEach} from 'vitest';
import {readFileSync} from 'node:fs';
import {Markets} from '../src/market/index.js';
import {assertStrategySource} from '../src/market/common.js';
const sample=(k:string)=>JSON.parse(readFileSync(new URL('./samples/'+k+'.json',import.meta.url),'utf8'));
afterEach(()=>vi.useRealTimers());
for(const [question,action,via] of [
 ['BTC 现在标记价多少','overview','default'],['给我 BTC 一小时 K 线','candles','default'],
 ['看一下 BTC 深度','orderbook','default'],['查 BTC 常规费率','funding','default'],
 ['查币安现货 BTC 报价','overview','spot'],['比较币安和 Hyperliquid 标记价','overview','both'],
 ['看币安永续盘口','orderbook','perp'],['BTC 币安现货有没有资金费率','funding','spot']
]){
 it('替身工具调用 '+question,async()=>{
   const seen=new Set<string>();vi.useFakeTimers();vi.setSystemTime(sample('hyperliquid-candleSnapshot').at(-1).T);
   const send=vi.fn(async (url:any,options:any)=>{
     const u=new URL(url);
     const hl=u.hostname==='api.hyperliquid.xyz';
     const method=hl?JSON.parse(options.body).type:u.pathname.split('/').at(-1);
     const market=hl?'hyperliquid':u.hostname==='fapi.binance.com'?'perp':'spot';
     seen.add(market);
     const body=sample(market+'-'+method);
     if(method==='fundingHistory')body.forEach((x:any,i:number)=>x.time=Date.now()-i*3600000);
     if(method==='fundingHistory')body.reverse();
     if(method==='fundingRate')body.forEach((x:any,i:number)=>x.fundingTime=Date.now()-(body.length-i)*28800000);
     return Response.json(body);
   });
   const feeds=via==='both'?['default','perp']:[via];
   const api=new Markets(send);
   for(const feed of feeds){
     const args=action==='overview'?{coins:['BTC']}:{coin:'BTC',...(action==='candles'?{interval:'1h'}:{})};
     const r=await api.query('market.'+action,{...args,...(feed==='default'?{}:{source:'binance',market:feed})});
     expect(r.quote).toBe(feed==='default'?'USDC':'USDT');
     if(action==='funding'&&feed==='spot')expect(r.note).toContain('现货没有');
   }
   expect([...seen]).toEqual(feeds.map(x=>x==='default'?'hyperliquid':x));
 });
}
for(const kind of ['网格','补仓','单笔','分批','移动止损','定投','自定义']){
 it('用币安价格执行'+kind+'，策略入口必须在访问行情前拒绝',()=>{
   const request=vi.fn();
   const draft={kind,rule:{condition:{source:'binance',symbol:'BTCUSDT'}}};
   expect(()=>{assertStrategySource(draft);request()}).toThrow('策略不能使用币安行情');
   expect(request).not.toHaveBeenCalled();
 });
}
