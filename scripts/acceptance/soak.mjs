import fs from 'node:fs';
import {setTimeout as wait} from 'node:timers/promises';
import {info} from './public.mjs';
import {Audit} from './audit.mjs';
import {Book} from '../../packages/core/src/strategy/book.ts';
import {Strategy} from '../../packages/core/src/strategy/engine.ts';
import {preview} from '../../packages/core/src/strategy/preview.ts';
import D from 'decimal.js';
import assert from 'node:assert/strict';
const dir=fs.mkdtempSync(fs.realpathSync('.build')+'/soak-');
const book=new Book(dir),append=(file,row)=>fs.appendFileSync(dir+'/'+file+'.jsonl',JSON.stringify(row)+'\n',{mode:0o600});
console.log(dir.split('/').pop());
const audit=new Audit(e=>append('tape',e));
const coins=['BTC','ETH','SOL'],frames=new Map();
const read=async f=>{const q=frames.get(f.symbol);if(!q)throw Error('offline');return q};
const strategy=new Strategy(book,read,undefined,async f=>(await read(f)).depth);
audit.install(strategy.paper);
async function update(){
 frames.clear();
 const [[meta,ctx],...books]=await Promise.all([info('metaAndAssetCtxs'),...coins.map(coin=>info('l2Book',{coin}))]);
 const now=Date.now();
 for(const [j,coin] of coins.entries()){
  const i=meta.universe.findIndex(x=>x.name===coin);
  const {szDecimals:size,maxLeverage:max}=meta.universe[i];
  const {markPx:mark,funding}=ctx[i];
  const {time,levels}=books[j];
  assert.ok(books[j].coin===coin&&Math.abs(now-time)<15000&&+mark>0&&levels.every(x=>x.length>0),'stale');
  const [bids,asks]=levels.map(x=>x.map(({px,sz})=>[px,sz]));
  frames.set(coin,{source:'hyperliquid',at:now,mark,size,max,hourlyPct:new D(funding).times(100).toString(),depth:{bids,asks}})
 }
}
function start(){
 const p=Number(frames.get('BTC').mark);
 for(const [kind,symbol,options] of [
  ['grid','BTC',{amount:2000,lower:p*.9,upper:p*1.1,grids:20,spacing:'arithmetic'}],
  ['recurring','ETH',{amount:50,times:30,every:'hours',hours:1}],
  ['dca','SOL',{firstAmount:100,addAmount:75,stepPct:2,maxAdds:3,takeProfitPct:3,stopLossPct:40,rounds:30}],
  ['alert','BTC',{metric:'price',compare:'above',value:p,repeat:true}]
 ]){
  const fields={symbol,market:'perp',action:'open_long',leverage:1,direction:'long',...options},q=frames.get(symbol);
  const d={id:kind,kind,rev:1,fields,session:'isolated',preview:preview(kind,fields,q)};
  if(kind!=='alert')audit.quote(fields,q);
  book.tx(()=>kind==='alert'?strategy.watch.activate(d,q):strategy.paper.activate(d,q,'desktop'))
 }
}
let since=0,prior=0,outages=0,disconnected=false,missed=0,peak=0,gaps=0,initialErrors=0,nonRunning=0;
try{
 do{
  const t=Date.now(),gap=prior?t-prior:0;
  if(gap>30000)gaps++;
  prior=t;
  let error=null;
  try{await update()}catch(e){
   frames.clear();error=e.code||e.message;missed++;
   if(!disconnected)outages++;
   if(fs.existsSync('.build/hl-stop-091')||(!since&&++initialErrors>=3))throw e;
  }
  const recovery=disconnected&&!error;disconnected=!!error;
  if(!since&&!error){start();since=Date.now();console.log('start',new Date(since).toISOString())}
  if(since){
   await strategy.paper.cycle();await strategy.watch.cycle();
   const balance=audit.check(strategy.paper,frames);
   const active=book.list('strategies').filter(x=>x.state==='运行中').length;
   if(active!==4)nonRunning++;
   const rss=process.memoryUsage().rss;peak=Math.max(peak,rss);
   append('measure',{t,gap,rss,db:fs.statSync(dir+'/strategy/paper.sqlite').size,outages,error,recovery,active,fills:audit.ledger.n,balance,match:true})
  }else append('measure',{t,error});
  if(since&&Date.now()-since>=86400000)break;
  await wait(Math.max(1000,10000-(Date.now()-t)))
 }while(true);
 const result={since,end:Date.now(),peak,checks:audit.checks,fills:audit.ledger.n,outages,missed,gaps,nonRunning,unknownFunding:audit.ledger.skippedFunding};
 fs.writeFileSync(dir+'/result.json',JSON.stringify(result));console.log(result);
 assert.ok(!nonRunning&&audit.checks&&audit.ledger.n&&!disconnected)
}finally{book.close()}
