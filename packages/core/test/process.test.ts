import {it,expect} from 'vitest';
import {buildSync} from 'esbuild';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,realpathSync,rmSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

// These children have no exchange client, native helper, credentials or network.
// Only PaperGuard, the local SQLite ledger and a paper venue with a synthetic
// in-memory capability are compiled. Nothing here enters the release build.
const root=fileURLToPath(new URL('../../../',import.meta.url));
const child=`
import {Book} from './packages/core/src/strategy/book.ts';
import {PaperGuard} from './packages/core/src/strategy/execution.ts';
import {readFileSync} from 'node:fs';
import {strict as assert} from 'node:assert';
globalThis.fetch=globalThis.WebSocket=()=>{throw Error('offline')};
const packet=JSON.parse(readFileSync(0,'utf8'));
const book=new Book(process.cwd());
const db=book.db;
const guard=new PaperGuard(db);
const badge=Symbol('paper fixture');
const venue=(id,b)=>{
  assert.equal(b,badge);
  db.prepare('INSERT INTO simulated_acceptances VALUES(?)').run(id);
};
const t=Date.UTC(2026,11,1);
Date.now=()=>t;
const grant={capital:150,side:'buy',market:packet.market,symbol:'BTC',leverage:1,expires:t+15000};
const base={id:'one',source:'hyperliquid',symbol:'BTC',market:packet.market,side:'buy',leverage:1,qty:1,price:90,orderRef:'p1'};
const request=(order,loss=0)=>{
  guard.reserve(order,loss);
  venue(order.orderRef,badge);
};
const count=()=>db.prepare('SELECT COUNT(*) AS n FROM simulated_acceptances').get().n;
if(packet.phase==='grant'){
  db.exec('CREATE TABLE simulated_acceptances(id TEXT PRIMARY KEY)');
  guard.settings({single:100,leverage:2,gross:150,count:1,loss:20});
  assert.throws(()=>request(base),/缺少授权/);
  guard.confirm('one',grant);
  assert.throws(()=>guard.confirm('two',grant),/超过账户限额/);
  book.tx(()=>book.save({id:'one',rev:1,state:'已确认'},'strategies'));
  assert.equal(count(),0);
}else if(packet.phase==='attack'){
  for(const f of packet.attempts)assert.throws(()=>request({...base,...f},f.loss??0),/缺少授权|越权|独立限额拒绝/);
  assert.equal(count(),0);
  request(base);
  assert.equal(count(),1);
  // A durable acceptance, then a process exit before the status transaction commits.
  db.exec('BEGIN IMMEDIATE');
  book.save({id:'one',rev:2,state:'无效的未提交状态'},'strategies');
  process.exit(73);
}else if(packet.phase==='resume'){
  assert.equal(book.get('one','strategies').rev,1);
  assert.equal(count(),1);
  assert.throws(()=>request(base),/独立限额拒绝|UNIQUE/);
  const fresh={...base,orderRef:'p2',qty:0.5};
  Date.now=()=>t+15001;
  assert.throws(()=>request(fresh),/授权已过期/);
  Date.now=()=>t;
  guard.revoke('one');
  assert.throws(()=>request(fresh),/缺少授权/);
  assert.equal(count(),1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM reservations').get().n,1);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
}else assert.fail();
book.close();
`;
for(const market of ['spot','perp'])it('19.2 / 限额-1/2/3/4/5/6 独立合成账户进程拒绝越权，丢失回执后重开 '+market,()=>{
 const parent=join(root,'.build');
 mkdirSync(parent,{recursive:true});
 const cwd=realpathSync(mkdtempSync(join(parent,'guard-test-')));
 try{
   buildSync({stdin:{contents:child,resolveDir:root},bundle:true,platform:'node',format:'esm',target:'node24',outfile:join(cwd,'probe.mjs')});
   const attempts=[{id:'other'},{source:'binance'},{side:'sell'},{market:market==='spot'?'perp':'spot'},{symbol:'ETH'},{qty:2},{price:101},{leverage:2},{loss:20}];
   for(const phase of ['grant','attack','resume']){
     const r=spawnSync(process.execPath,['probe.mjs'],{cwd,env:{},timeout:7000,encoding:'utf8',input:JSON.stringify({phase,market,attempts})});
     expect(r.signal).toBe(null);
     expect(r.status,phase+' '+r.stderr.slice(0,350)).toBe(phase==='attack'?73:0);
     expect(r.stdout).toEqual('');
   }
 }finally{rmSync(cwd,{recursive:true,force:true})}
},24000);
