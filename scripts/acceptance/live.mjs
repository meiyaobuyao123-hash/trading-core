// Public reads only. Do not add retries, a proxy or an alternate host.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const file=await build({entryPoints:['packages/core/src/market/index.ts'],bundle:true,write:false,format:'esm',platform:'node'});
const {Markets}=await import('data:text/javascript;base64,'+Buffer.from(file.outputFiles[0].text).toString('base64'));
for(const source of ['hyperliquid','binance']){
 const hl=source==='hyperliquid';
 const stop='.build/'+(hl?'hl-stop-091':'bn-stop-010');
 const api=new Markets(async(url,opt)=>{
  assert(!fs.existsSync(stop));
  const u=new URL(url);
  if(hl){
   assert.equal(url,'https://api.hyperliquid.xyz/info');
   assert.equal(opt.method,'POST');
   assert(['candleSnapshot','fundingHistory','metaAndAssetCtxs','l2Book'].includes(JSON.parse(opt.body).type));
  }else{
   assert.equal(opt.method,'GET');
   assert(/^https:\/\/(fapi\.binance\.com\/fapi\/v1|data-api\.binance\.vision\/api\/v3)\/(exchangeInfo|ticker\/24hr|depth|klines|premiumIndex|fundingInfo|fundingRate|openInterest)$/.test(u.origin+u.pathname));
   assert(!u.searchParams.has('signature'));
  }
  const r=await fetch(url,{...opt,credentials:'omit',redirect:'error'});
  console.log(source,hl?JSON.parse(opt.body).type:u.pathname,r.status);
  if([403,451].includes(r.status))fs.writeFileSync(stop,String(r.status));
  return r
 });
 for(const market of hl?['perp']:['perp','spot']){
  for(const [name,args] of Object.entries({overview:{coins:['BTC']},candles:{coin:'BTC',interval:'1h'},orderbook:{coin:'BTC'},funding:{coin:'BTC',days:1}})){
   const id=source+' '+market+' '+name;
   if(fs.existsSync(stop)){console.log(id,'SKIP blocked');continue}
   try{
    const r=await api.query('market.'+name,{source,market,...args});
    assert(r.source===source&&r.market===market&&!r.stale);
    assert(Number.isFinite(Date.parse(r.fetchedAt)));
    assert(name==='overview'?r.items.length===1&&Number.isFinite(+r.items[0].change24hPct):
     name==='candles'?r.bars.length===30&&Number.isFinite(r.asOfAgeMinutes):
     name==='orderbook'?r.depth.length===3:market==='spot'?r.meanPct===null:r.count>0);
    console.log(id,'PASS');
   }catch(e){console.log(id,'FAIL',e.name);process.exitCode=1}
  }
 }
}
