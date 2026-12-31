// Stop our isolated client before sending, or after the mock venue has accepted
// but before the broker has persisted the result. Only synthetic venue state
// (no transport, credentials or authorizations) crosses this test pipe.
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
const root=mkdtempSync(join(realpathSync(tmpdir()),'ma-protocol-'))
const entry=join(root,'platforms.mjs')
const specifier=pathToFileURL(entry).href
try{
 await build({stdin:{contents:"export {fixture} from './packages/core/test/sim15.ts'; export {withPlatform} from './packages/core/test/protocol15.ts'",resolveDir:process.cwd()},format:'esm',bundle:true,platform:'node',outfile:entry})
 const {fixture,withPlatform}=await import(specifier)
 for(const p of ['hyperliquid','binance','okx','futu','fund'])for(const stage of ['before','after']){
  const dir=join(root,p+'-'+stage)
  const result=spawnSync(process.execPath,['--input-type=module','-e',`
   import {fixture,withPlatform} from ${JSON.stringify(specifier)}
   import {writeSync} from 'node:fs'
   const f=fixture(${JSON.stringify(p)},${JSON.stringify(dir)})
   const {book,venue}=await withPlatform(f.grant.platform,f)
   const send=venue.place.bind(venue)
   venue.place=async(...args)=>{
    if(${stage==='after'})await send(...args)
    writeSync(1,JSON.stringify({records:book.all,position:book.position,next:book.next}))
    process.kill(process.pid,'SIGKILL')
   }
   await f.broker.submit(f.intent)
  `],{timeout:5000,encoding:'utf8',env:{}})
  assert.equal(result.signal,'SIGKILL')
  const {records,position,next}=JSON.parse(result.stdout)
  assert.equal(records.length,stage==='after'?1:0)
  const f=fixture(p,dir,true)
  const {book,venue}=await withPlatform(p,f)
  try{
   book.position=position;book.next=next
   for(const item of records)book.items.set(item.id,item)
   assert.equal(f.broker.db.rows('s1')[0].response.state,'sent')
   const found=stage==='after'&&p!=='fund'
   assert.equal(await f.broker.reconcile('s1'),found)
   await f.broker.submit(f.intent)
   assert.equal(book.all.filter(x=>x.kind==='buy').length,records.length)
   assert.equal(f.broker.db.db.prepare('select count(*) as n from fills').get().n,found?1:0)
   assert.equal(book.all.filter(x=>x.kind==='stop').length,found?1:0)
   if(!found)await assert.rejects(f.broker.submit({...f.intent,round:2}))
   console.log(p,stage,found?'recovered':'unresolved, blocked')
  }finally{venue.destroy?.();f.broker.db.close()}
 }
}finally{rmSync(root,{recursive:true,force:true})}
