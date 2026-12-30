// Isolated simulation. No credentials, network, or production state.
import {Book} from '../packages/core/src/strategy/book'
import {Strategy} from '../packages/core/src/strategy/engine'
import {preview} from '../packages/core/src/strategy/preview'
import {Receipts} from '../packages/core/src/strategy/replay'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
let seed=20261230
const draw=()=> (seed=seed*16807%2147483647)
let at=Date.UTC(2026,11,30),mode=0
Date.now=()=>at
const feed=async()=>{if(mode===2)throw Error('disconnected');return {at,mark:'100',source:'hyperliquid',size:4,max:25,hourlyPct:'0',oi:'100'}}
const depth=async()=>({asks:[['100',mode===1?'0.3':mode===3?'0':'100']],bids:[['100','100']]})
async function seedRow(b:Book){
 const s=new Strategy(b,feed,undefined,depth),fields={market:'perp',leverage:1,symbol:'ETH',lower:80,upper:120,amount:2400,grids:4,lowerStop:70,direction:'long',spacing:'arithmetic'}
 const t=await feed(),v={fields,id:'one',session:'test',rev:1,kind:'grid',preview:preview('grid',fields,t)}
 b.tx(()=>s.paper.activate(v,t,'desktop'))
 return s
}
const one=(b:Book)=>b.get('one','strategies')
const entries=(b:Book)=>b.db.prepare('select * from fills').all()
function verify(b:Book){
 const ledger=entries(b),d=one(b)
 assert.equal(new Set(ledger.map(r=>r.id)).size,ledger.length)
 for(const table of ['orders','receipts'])assert.equal(b.db.prepare('select count(*) n from '+table).get()!.n,ledger.length)
 const q=ledger.reduce((a,r)=>a+Number(JSON.parse(String(r.detail)).qty),0)
 assert.ok(Math.abs(q-Number(d.paper.qty))<1e-7)
 if(q)assert.equal(Number(d.paper.stop),70)
 assert.ok(q<=10)
}
if(process.argv[2]==='--child'){
 const root=realpathSync(process.argv[3])
 assert.ok(root.startsWith(realpathSync(tmpdir())+'/ma-grid-'))
 const b=new Book(root),s=await seedRow(b)
 const point=process.argv[4]
 const run=b.db.prepare.bind(b.db)
 b.db.prepare=((sql:string)=>{
  if(!sql.startsWith(point))return run(sql)
  const stmt=run(sql),exec=stmt.run.bind(stmt)
  stmt.run=((...values:any[])=>{exec(...values);process.kill(process.pid,'SIGKILL')}) as any
  return stmt
 }) as any
 at+=5000;await s.paper.cycle()
 process.exit(2)
}
for(let i=0;i<50;i++){
 const root=mkdtempSync(join(realpathSync(tmpdir()),'ma-grid-'))
 const point=['INSERT INTO orders','INSERT INTO fills','INSERT OR IGNORE INTO receipts','INSERT INTO strategies'][draw()%4]
 const r=spawnSync(process.execPath,[fileURLToPath(import.meta.url),'--child',root,point],{timeout:4000,stdio:'pipe'})
 assert.equal(r.signal,'SIGKILL',point)
 const b=new Book(root);verify(b);assert.equal(entries(b).length,0)
 const s=new Strategy(b,feed,undefined,depth);at+=5000;await s.paper.cycle();verify(b);assert.equal(entries(b).length,1)
 b.close();rmSync(root,{recursive:true})
}
console.log('PASS 50 killed transactions, reopened, checked and resumed')
const stats=[0,0,0,0,0]
for(let i=0;i<10000;i++){
 mode=0;const b=new Book(':memory:'),s=await seedRow(b)
 mode=draw()%5;stats[mode]++
 at+=2500;await s.paper.cycle();verify(b)
 if(mode===4){
  const row=entries(b)[0]
  assert.equal(new Receipts(b).add(String(row.id),at,JSON.parse(String(row.detail))),false)
 }
 const d=one(b)
 if(mode===2||mode===3)assert.equal(entries(b).length,0)
 if(mode===1)assert.equal(+d.paper.qty,0.3)
 if(d.state==='需要你处理')s.paper.command(d,'resume')
 mode=0;at+=2500;await s.paper.cycle();verify(b)
 assert.equal(+one(b).paper.qty,10,'round '+i)
 b.close()
}
console.log('PASS seed=20261230 full,partial,disconnected,rejected,duplicate',stats)
