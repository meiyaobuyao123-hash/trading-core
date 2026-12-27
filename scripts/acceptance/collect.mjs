import {info} from './public.mjs';
import {setTimeout as sleep} from 'node:timers/promises';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import {gzipSync,gunzipSync} from 'node:zlib';
import assert from 'node:assert/strict';
const dir='testdata/hl-20261227/';
const previous=fs.existsSync(dir+'index.json')?JSON.parse(fs.readFileSync(dir+'index.json')):null;
const spot=previous?[null]:await info('spotMeta');
const pair=previous?{name:previous.spot.coin,index:+previous.spot.coin.slice(1)}:spot.universe.find(p=>p.tokens.map(i=>spot.tokens.find(v=>v.index===i)?.name).join('/')==='HYPE/USDC');
assert.ok(pair&&pair.name==='@'+pair.index);
fs.mkdirSync(dir,{recursive:true});
const samples=[];
for(const coin of ['BTC','ETH','SOL',pair.name]){
 for(const [interval,ms] of Object.entries({'1m':60000,'5m':300000,'1h':3600000})){
  const file=(coin===pair.name?'HYPE-USDC':coin)+'-'+interval+'.json.gz';
  const saved=previous?.samples.find(r=>r.file===file);
  if(saved){
   assert.equal(createHash('sha256').update(fs.readFileSync(dir+file)).digest('hex'),saved.sha256);
   // The last bar may still be in flight even if its wall-clock deadline passed while downloading.
   samples.push({...saved,closed:Math.min(saved.closed,saved.count-1)});continue
  }
  const existing=fs.existsSync(dir+file)?fs.readFileSync(dir+file):null;
  const end=existing?Math.trunc(fs.statSync(dir+file).mtimeMs):Date.now();
  const req={coin,interval,startTime:Math.floor(end/ms)*ms-5000*ms,endTime:end};
  let raw;
  try{raw=existing?JSON.parse(gunzipSync(existing)):await info('candleSnapshot',{req})}
  catch(e){console.error(file,e.code||e.message);if(fs.existsSync('.build/hl-stop-091'))throw e;process.exitCode=1;await sleep(6400);continue}
  assert.ok(Array.isArray(raw)&&raw.length>500&&raw.length<=5000);
  let gaps=0;
  for(const [i,b] of raw.entries()){
   assert.ok(b.s===coin&&b.i===interval&&Number.isSafeInteger(b.t)&&b.T-b.t+1===ms);
   assert.ok([b.h,b.l,b.c,b.o].every(v=>+v>0&&+v>=+b.l&&+v<=+b.h)&&+b.v>=0&&b.t<=end);
   if(i){assert.ok(raw[i-1].t<b.t);if(raw[i-1].t+ms!==b.t)gaps++}
  }
  const buffer=existing??gzipSync(JSON.stringify(raw),{level:9});
  if(!existing)fs.writeFileSync(dir+file,buffer,{flag:'wx'});
  const row={file,req,count:raw.length,gaps,closed:raw.filter(b=>b.T<end).length,sha256:createHash('sha256').update(buffer).digest('hex')};
  samples.push(row);console.log(file,row.count,row.closed,gaps,row.sha256);
  if(!existing)await sleep(6400)
 }
}
fs.writeFileSync(dir+'index.json',JSON.stringify({at:Date.now(),spot:{coin:pair.name,pair:'HYPE/USDC'},samples},null,2)+'\n');
