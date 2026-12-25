import assert from 'node:assert/strict';import fs from 'node:fs';
import {Network,Limiter,ORIGINS} from '../src/network.js';import {spot,usdm,okx,hl} from './fixtures.js';import type {ConnectionInput} from '../src/types.js';
const results:any[]=[];
const blocked=new Set<string>();
// Record failed public probes across this round. Never retry Binance over the wire.
const stopFile='.build/contracts/limited-'+(process.env.PROBE_ROUND?.match(/^[0-9]+$/)?.[0]??process.pid)+'.json';
if(fs.existsSync(stopFile))for(const host of JSON.parse(fs.readFileSync(stopFile,'utf8')))blocked.add(host);
async function check(name:string,input:ConnectionInput,origin:string,path:string,verify:(data:any)=>void,body?:unknown){
 if(blocked.has(origin)){results.push({name,result:'skipped',code:'PREVIOUS_DENIAL'});console.log(name+': SKIP');return}
 let sent=false;
 const once:typeof fetch=async(url,options)=>{
  if(sent)throw Error('single probe');
  sent=true;
  try{
    const r=await fetch(url,options);
    if(!r.ok)blocked.add(origin);
    return r;
  }catch(error){blocked.add(origin);throw error}
  finally{fs.writeFileSync(stopFile,JSON.stringify([...blocked]))}
 };
 const start=Date.now();try{
  const data=await new Network(input,input.venue==='binance'?once:fetch,new Limiter()).request(origin+path,body?'POST':'GET',body?{'Content-Type':'application/json'}:input.venue==='okx'?{'x-simulated-trading':'1'}:{},body?JSON.stringify(body):undefined);
  verify(data);results.push({name,result:'passed',durationMs:Date.now()-start});console.log(name+': PASS');
 }catch(error){results.push({name,result:'failed',code:(error as any).code??'SCHEMA_CHANGED'});console.log(name+': FAIL '+((error as any).code??'SCHEMA_CHANGED'));}
}
for(const input of [spot,usdm]){
 const origin=input.kind==='spot'?ORIGINS.binance.spot.test:ORIGINS.binance.usdm.test;const base=input.kind==='spot'?'/api/v3':'/fapi/v1';
 await check(input.kind+' time',input,origin,base+'/time',d=>assert.equal(typeof d.serverTime,'number'));
 await check(input.kind+' markets',input,origin,base+'/exchangeInfo',d=>{assert(Array.isArray(d.rateLimits));assert(d.symbols.length>0);assert.equal(typeof d.symbols[0].baseAsset,'string');assert.equal(typeof d.symbols[0].quoteAsset,'string');});
 await check(input.kind+' prices',input,origin,input.kind==='spot'?'/api/v3/ticker/price':'/fapi/v2/ticker/price',d=>{assert(d.length>0);assert.equal(typeof d[0].symbol,'string');assert.equal(typeof d[0].price,'string');});
}
for(const region of ['global','us_au','eea'] as const){
 const input={...okx,region};const origin=ORIGINS.okx[region];
 await check('okx '+region+' time',input,origin,'/api/v5/public/time',d=>{assert.equal(d.code,'0');assert.equal(typeof d.data[0].ts,'string');});
 for(const type of ['SPOT','SWAP'])await check('okx '+region+' '+type,input,origin,'/api/v5/public/instruments?instType='+type,d=>{assert.equal(d.code,'0');assert(d.data.length>0);assert.equal(typeof d.data[0].instId,'string');if(type==='SWAP')assert.equal(typeof d.data[0].ctVal,'string');});
 await check('okx '+region+' prices',input,origin,'/api/v5/market/tickers?instType=SPOT',d=>{assert.equal(d.code,'0');assert(d.data.length>0);assert.equal(typeof d.data[0].last,'string');});
}
for(const type of ['meta','spotMeta','allMids'])await check('hl '+type,hl,ORIGINS.hyperliquid.test,'/info',d=>{
 if(type==='allMids'){assert(Object.keys(d).length>0);assert.equal(typeof Object.values(d)[0],'string');}
 else{assert(Array.isArray(d.universe));if(type==='spotMeta')assert(Array.isArray(d.tokens));}
},{type});
fs.writeFileSync('.build/contracts/results.json',JSON.stringify({at:new Date().toISOString(),results},null,2));
if(results.some(r=>r.result!=='passed'))process.exitCode=1;
