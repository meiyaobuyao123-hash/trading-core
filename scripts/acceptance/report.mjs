import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {Ledger} from './ledger.mjs';
import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
const name=process.argv[2];
assert.match(name,/^soak-[A-Za-z0-9]{6}$/);
const dir=fs.realpathSync('.build')+'/'+name;
assert.equal(fs.realpathSync(dir),dir);
const hash=data=>createHash('sha256').update(data).digest('hex');
const read=file=>fs.readFileSync(dir+'/'+file+'.jsonl','utf8');
const raw=read('measure'),tape=read('tape');
const events=tape.trim().split('\n').map(v=>JSON.parse(v));
const samples=raw.trim().split('\n').map(v=>JSON.parse(v));
const all=samples.filter(r=>r.balance),gaps=[],hours=[];
let last=0,bad=0,j=0,ok=0,valid=0,down=0,peak=0;
const ledger=new Ledger();
// Startup marks precede the first execution cycle.
for(;j<3;j++){assert.equal(events[j].type,'quote');ledger.apply(events[j])}
for(const r of all){
 assert.ok(r.t>last);last=r.t;
 const k=Math.floor((r.t-all[0].t)/3600000);
 const bin=hours[k]??={n:0,online:0,failed:0,db:0,peak:0,down:0,recovered:0};
 bin.n++;bin.db=r.db;peak=Math.max(peak,r.rss);bin.peak=Math.max(bin.peak,r.rss);
 if(!r.error){
  valid++;bin.online++;
  // Each successful cycle has exactly one quote for each active instrument.
  let count=0;
  while(j<events.length){
    if(events[j].type==='quote'&&count===3)break;
    if(events[j].type==='quote')count++;
    ledger.apply(events[j++])
  }
  if(count!==3)throw Error('unmatched quote batch '+r.t)
 }else{bin.down++;down++}
 const same=r.match&&ledger.n===r.fills&&isDeepStrictEqual(ledger.totals(),r.balance);
 if(!same){bad++;bin.failed++}else ok++;
 if(r.gap>30000)gaps.push({at:r.t,gap:r.gap,same,offline:!!r.error});
 if(r.recovery)bin.recovered++
}
const final=fs.existsSync(dir+'/result.json')?JSON.parse(fs.readFileSync(dir+'/result.json')):null;
const result={final,measureSHA256:hash(raw),tapeSHA256:hash(tape),n:all.length,first:all[0].t,last,valid,down,peak,bad,ok,db:[all[0].db,all.at(-1).db],gaps,hours,checksum:hash(JSON.stringify(ledger.totals()))};
console.log(JSON.stringify(result));
assert.ok(bad===0&&final&&final.end-final.since>=86400000&&final.nonRunning===0&&final.checks===all.length&&j===events.length&&final.fills===ledger.n&&valid>0&&all.at(-1).error==null)
