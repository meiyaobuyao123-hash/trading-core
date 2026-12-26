// One explicit, direct probe per request. Store only public fields needed to test the formats.
import {build} from 'esbuild';
import {mkdirSync,writeFileSync,existsSync} from 'node:fs';
import {strict as assert} from 'node:assert';
const markets=await build({entryPoints:['packages/core/src/market/index.ts'],bundle:true,write:false,format:'esm',platform:'node'});
const {Markets}=await import('data:text/javascript;base64,'+Buffer.from(markets.outputFiles[0].text).toString('base64'));
const root='packages/core/test/samples';
mkdirSync(root,{recursive:true});mkdirSync('.build/contracts',{recursive:true});
const selected=process.argv[2];
assert.ok(['hyperliquid','spot','perp'].includes(selected));
const blocked='.build/contracts/denied-'+selected;
if(existsSync(blocked))throw Error('先前请求已拒绝，不再访问');
const source=selected==='hyperliquid'?selected:'binance',market=selected==='spot'?'spot':'perp';
let halted=false;
const raw={};
function checkTime(iso){
 assert.match(iso,/T\d\d:\d\d:\d\d(?:\.\d+)?[+-]\d\d:\d\d$/);
 const local=new Date(iso),offset=-local.getTimezoneOffset();
 const sign=iso.at(-6)==='-'?-1:1;
 assert.equal(sign*(Number(iso.slice(-5,-3))*60+Number(iso.slice(-2))),offset);
}
function checkPct(value,expected){
 assert.equal(Number(value),Number(expected.toPrecision(8)));
}
const api=new Markets(async(url,options)=>{
  if(halted)throw Error('跳过');
  const u=new URL(url);
  const kind=options.body?JSON.parse(options.body).type:u.pathname.split('/').at(-1);
  const file=root+'/'+selected+'-'+kind+'.json';
  try{
    const r=await fetch(url,options);
    console.log(selected,kind,r.status,'used-1m',r.headers.get('x-mbx-used-weight-1m'));
    if(!r.ok){halted=true;return r}
    let d=await r.clone().json();
    if(kind==='metaAndAssetCtxs'){
      const i=d[0].universe.findIndex(v=>v.name==='BTC');assert.ok(i>=0);
      d=[{universe:[d[0].universe[i]]},[d[1][i]]];
    }else if(kind==='exchangeInfo')d={symbols:d.symbols.filter(v=>v.symbol==='BTCUSDT')};
    else if(Array.isArray(d))d=d.slice(-3);
    else if(kind==='depth')d={...d,bids:d.bids.slice(0,3),asks:d.asks.slice(0,3)};
    raw[kind]=d;
    if(!existsSync(file))writeFileSync(file,JSON.stringify(d,null,2)+'\n',{flag:'wx'});
    return r;
  }catch{halted=true;throw Error('公开连接失败')}
  finally{if(halted&&source==='binance')writeFileSync(blocked,'denied')}
});
for(const [name,args] of Object.entries({overview:{coins:['BTC']},candles:{coin:'BTC',interval:'1h'},orderbook:{coin:'BTC'},funding:{coin:'BTC',days:1}})){
 if(halted){console.log(name,'SKIP');continue}
 try{
   const r=await api.query('market.'+name,{source,market,...args});
   assert.equal(r.source,source);assert.equal(r.market,market);assert.equal(r.stale,false);
   assert.ok(Buffer.byteLength(JSON.stringify(r))<16100);
   assert.ok(name==='overview'?r.items.length===1:name==='candles'?r.bars.length===30:name==='orderbook'?r.depth.length===3:market==='spot'?r.meanPct===null:r.count>0);
   checkTime(r.fetchedAt);
   if(r.asOf!==null)checkTime(r.asOf);
   if(name==='overview'){
     const row=r.items[0];
     if(row.asOf!==null)checkTime(row.asOf);
     const ctx=raw.metaAndAssetCtxs?.[1][0];
     checkPct(row.change24hPct,ctx?(ctx.markPx-ctx.prevDayPx)/ctx.prevDayPx*100:Number(raw['24hr'].priceChangePercent));
     if(market==='perp')checkPct(row.ratePct,Number(ctx?.funding??raw.premiumIndex.lastFundingRate)*100);
     else assert.equal(row.ratePct,null);
     console.log('checked',r.fetchedAt,row.asOf,row.change24hPct,row.ratePct);
   }
   if(name==='candles')for(const bar of r.bars){checkTime(bar.start);checkTime(bar.end)}
   if(name==='funding'){
     for(const d of r.daily)assert.match(d.dayUTC,/^\d{4}-\d\d-\d\d$/);
     for(const special of r.special)checkTime(special.time);
   }
   console.log(name,'PASS');
 }catch(e){console.log(name,'FAIL',e.message.slice(0,80));process.exitCode=1}
}
