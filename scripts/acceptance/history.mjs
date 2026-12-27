import assert from 'node:assert/strict';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import D from 'decimal.js';
import {Audit} from './audit.mjs';
import {Book} from '../../packages/core/src/strategy/book.ts';
import {Strategy} from '../../packages/core/src/strategy/engine.ts';
import {preview} from '../../packages/core/src/strategy/preview.ts';
import {Receipts,rebuildFromBook,planAttempt,reconcile} from '../../packages/core/src/strategy/replay.ts';
import {verifyGrid} from '../../packages/core/src/strategy/execution.ts';

const [type,market,n='1000']=process.argv.slice(2);
if(type==='--crash'){
 assert.match(process.cwd(),/\/\.build\/replay-[a-zA-Z0-9]{6}\/kill-[a-zA-Z0-9]{6}$/);
 const b=new Book(process.cwd());
 b.db.exec("BEGIN IMMEDIATE; UPDATE strategies SET value='incomplete'");
 process.kill(process.pid,'SIGKILL');process.exit(97)
}
const spot=market==='spot';
const dir='testdata/hl-20261227/';
let seed=createHash('sha256').update('replay.1/'+type+'/'+market).digest().readUInt32BE();
const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
const draw=n=>Math.floor(random()*n);
const series=JSON.parse(fs.readFileSync(dir+'index.json')).samples.filter(x=>x.file.startsWith('HYPE-')===spot).map(row=>{
 const gz=fs.readFileSync(dir+row.file);
 assert.equal(createHash('sha256').update(gz).digest('hex'),row.sha256);
 assert.ok(row.count===5000&&row.closed>=4999&&row.gaps===0);
 const bars=JSON.parse(gunzipSync(gz)).slice(0,row.closed);
 const returns=bars.map((b,i)=>({i,move:b.c/b.o-1})).sort((a,b)=>a.move-b.move);
 return {bars,extremes:[...returns.slice(0,3),...returns.slice(-3)].map(x=>x.i),symbol:spot?'HYPE':row.req.coin}
});
assert.equal(series.length,spot?3:9);
function plan(price){
 return {
  alert:['alert',{metric:'price',compare:'above',value:price,repeat:true}],
  single:['order',{kind:'single',amount:100,orderType:'market'}],
  limit:['order',{kind:'single',amount:100,orderType:'limit',limitPrice:price*.999}],
  twap:['order',{kind:'twap',durationMinutes:120,amount:330}],
  recurring:['recurring',{amount:35,times:40,every:'hours',hours:1}],
  dca:['dca',{firstAmount:100,addAmount:80,stepPct:2,maxAdds:3,rounds:2,stopLossPct:18,takeProfitPct:4}],
  grid:['grid',{amount:3000,lower:price*.9,upper:price*1.1,grids:10,spacing:'arithmetic'}],
  rule:['rule',{action:'open',times:2,amount:50,conditions:[{metric:'price',value:price,compare:'above'}]}],
  trailing:['order',{kind:'trailing',trailPct:3}]
 }[type]
}
const result={type,market,seed,cases:0,bars:0,extremes:0,fills:0,checks:0,multi:0,crash:0,faults:[0,0,0,0,0,0],errors:0,samples:[]};
const base=fs.mkdtempSync(fs.realpathSync('.build')+'/replay-');
const original=Date.now;
let stamp=original();
Date.now=()=>stamp;
globalThis.fetch=globalThis.WebSocket=()=>{throw Error('offline only')};
async function run(index){
 const {symbol,bars,extremes}=series[index%series.length];
 const forced=extremes[Math.floor(index/series.length)];
 const left=forced==null?0:Math.max(0,forced-499),right=forced==null?bars.length-500:Math.min(bars.length-500,forced);
 const start=left+draw(right-left+1),slice=bars.slice(start,start+500),price=Number(slice[0].o);
 if(forced!=null){assert.ok(start<=forced&&start+499>=forced);result.extremes++}
 stamp=slice[0].t;
 let b=new Book(':memory:'),q,offline=false,s;
 const frames=new Map(),audit=new Audit();
 const feed=async()=>{if(offline)throw Error(fault===1?'timeout':'offline');return q};
 const create=()=>{
  s=new Strategy(b,feed,undefined,async()=>({bids:[[q.mark,'99999']],asks:[[q.mark,'99999']]}));
  audit.install(s.paper)
 };
 create();
 const fields={market,symbol,action:spot?'buy':'open_long',leverage:1,direction:'long'};
 function frame(mark){
  q={mark:String(mark),at:stamp,source:'hyperliquid',size:{BTC:5,ETH:4,SOL:2,HYPE:2}[symbol],max:20,hourlyPct:'0.00125'};
  frames.set(symbol,q)
 }
 function activate(id,k,f){
  const row={id,session:'isolated',rev:1,kind:k,fields:f,preview:preview(k,f,q)};
  b.tx(()=>k==='alert'?s.watch.activate(row,q):s.paper.activate(row,q,'desktop'))
 }
 const id='active',fault=draw(6),trigger=5+draw(485);
 result.faults[fault]++;
 let anchor,blank,delta=0,coinFees=new D(0),adds=[];
 const cycle=async()=>{
  if(type==='alert'){
   await s.watch.cycle();assert.equal(b.get(id,'strategies').state,'运行中');
   assert.equal(s.paper.rows().length,0);
   return
  }
  await s.paper.cycle();
  if(type==='grid'&&anchor!=null){
   for(const {raw} of audit.queue){delta+=raw.side==='买入'?1:-1;if(spot&&raw.side==='买入')coinFees=coinFees.add(new D(raw.gross).mul('.0004'))}
  }
  if(type==='dca'){
   for(const {raw} of audit.queue){
    if(raw.side==='卖出'){adds=[];continue}
    if(!raw.maker){
     adds=[1,2,3].map(i=>{
      const price=new D(raw.price).mul(100-2*i).div(100);
      const px=price.toDP(Math.max(0,Math.min((spot?8:6)-q.size,4-price.e)),D.ROUND_FLOOR);
      return {price:String(px),size:new D(80).div(px).toDP(q.size,D.ROUND_DOWN).toString(),i,side:1}
     })
    }else assert.equal(adds.shift()?.price,raw.price)
   }
   assert.deepEqual(b.get(id,'strategies').paper.orders,adds)
  }
  audit.check(s.paper,frames);
  if(offline)return;
  const r=b.get(id,'strategies'),p=r.paper;
  assert.ok(!p.lost&&r.state!=='需要你处理',r.next);
  if(type==='grid'){
   if(anchor==null){anchor=p.qty;blank=p.blank}
   assert.ok(verifyGrid(p.orders,p.points.length-1,p.blank));
   assert.equal(p.blank,blank-delta);
   for(const o of p.orders){assert.equal(o.price,p.points[o.i]);assert.equal(o.size,p.unit)}
   assert.equal(new D(p.qty).add(coinFees).sub(anchor).div(p.unit).toNumber(),delta)
  }
 };
 try{
  frame(price);if(type!=='alert')audit.quote(fields,q);
  if(type==='trailing'){
   activate('initial','order',{...fields,kind:'single',amount:200,orderType:'market'});
   await s.paper.cycle();audit.check(s.paper,frames);stamp++;frame(price);
  }
  const [k,f]=plan(price);
  activate(id,k,{...fields,...f});await cycle();
  for(const [i,bar] of slice.entries()){
   if(i===trigger){
    if(fault===0){offline=true;stamp+=1;await cycle();offline=false}
    if(fault===1){
     // Simulate a missing response and an actual feed timeout on the same bar.
     offline=true;stamp+=1;await cycle();offline=false;
     const a=planAttempt({strategy:id,purpose:type,level:1,cycle:index,attempt:1},stamp,stamp);
     const pending=reconcile(a,stamp+11000,'unknown');
     assert.equal(pending.state,'结果不明');assert.equal(reconcile(pending,stamp+13000,'found').state,'已确认');
     assert.equal(pending.id,a.id)
    }
    if(fault===2||fault===3){
     const test=planAttempt({strategy:'delivery',purpose:type,level:0,cycle:index,attempt:1},stamp,stamp);
     const seen=new Receipts(b);
     assert.ok(seen.add(test.id,stamp,{status:'confirmed'}));
     assert.equal(seen.add(test.id,stamp-(fault===3?500:0),{status:'late'}),false);
     const receipts=new Receipts(b);
     const ids=b.db.prepare('SELECT id,stamp,body FROM receipts ORDER BY rowid DESC LIMIT 5').all();
     for(const row of ids)assert.equal(receipts.add(row.id,row.stamp,JSON.parse(row.body)),false);
     const old=q;
     q={...q,at:q.at-(fault===3?1000:0)};await cycle();q=old;
    }
    if(fault===4){
     // Kill only a child owning a private durable snapshot, with an uncommitted write.
     const sub=fs.mkdtempSync(base+'/kill-');fs.mkdirSync(sub+'/strategy',{mode:0o700});
     const path=sub+'/strategy/paper.sqlite';
     b.db.prepare('VACUUM INTO ?').run(path);fs.chmodSync(path,0o600);
     const prior=b.list('strategies');
     const child=spawnSync(process.execPath,[process.argv[1],'--crash'],{cwd:sub,env:{},timeout:10000});
     assert.equal(child.signal,'SIGKILL');assert.equal(child.error,undefined);
     const restarted=new Book(sub);
     assert.deepEqual(restarted.list('strategies'),prior);
     const copy=new Book(':memory:');
     copy.db.prepare('ATTACH DATABASE ? AS snap').run(path);
     new Strategy(copy,feed);
     for(const {name} of restarted.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()){
      assert.match(name,/^[a-z_]+$/);copy.db.exec('INSERT OR REPLACE INTO main.'+name+' SELECT * FROM snap.'+name)
     }
     copy.db.exec('DETACH DATABASE snap');restarted.close();b.close();b=copy;create();
     assert.deepEqual(b.list('strategies'),prior);result.crash++;
     fs.rmSync(sub,{recursive:true})
    }
    if(fault===5){
     const p=b.get(id,'strategies').paper;
     if(type==='grid'){
      const orders=p.orders.map(o=>({...o}));
      let net=0;
      for(const mark of [price*.88,price*1.12,price*.89,price*1.11]){
       for(const o of orders)if(!o.hit&&(o.side>0?mark<+o.price:mark>+o.price)){o.hit=true;net+=o.side}
      }
      assert.ok(orders.filter(o=>o.hit).length>=3);
      const rebuilt=rebuildFromBook(p.points,p.unit,p.blank,net);
      assert.equal(rebuilt.empty,p.blank-net);
      for(const o of rebuilt.orders){
       assert.equal(o.price,p.points[o.i]);assert.equal(o.side,o.i<rebuilt.empty?1:-1);
       assert.equal(o.size,p.unit)
      }assert.ok(verifyGrid(rebuilt.orders,p.points.length-1,rebuilt.empty));result.multi++
     }
     // No engine ticks during this candle, then restore a new observer of the same book.
     stamp=bar.T-1;create()
    }
   }
   // A supplementary observation 1 second before close permits edge-triggered conditions.
   if(type==='rule'&&!(fault===5&&i===trigger)){
    stamp=bar.T-1000;frame(bar.o);await cycle()
   }
   stamp=bar.T;frame(bar.c);await cycle();result.bars++
  }
  assert.equal(b.db.prepare('SELECT count(*) n FROM orders').get().n,audit.ledger.n);
  result.cases++;result.fills+=audit.ledger.n;result.checks+=audit.checks
 }finally{b.close()}
}
try{
 for(let i=0;i<Number(n);i++){
  try{await run(i)}catch(error){
   result.errors++;
   if(result.samples.length<3)result.samples.push([i,String(error.message).slice(0,200),error.stack.split('\n').find(s=>s.includes(' at '))]);
   if(result.errors>=3)break
  }
 }
}finally{Date.now=original;console.log(JSON.stringify(result))}
if(result.errors||result.cases!==Number(n))process.exitCode=1;
