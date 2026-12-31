// Interrupt only this script's child. Its parent is the simulated exchange.
import {strict as assert} from 'node:assert'
import {spawnSync} from 'node:child_process'
import {build} from 'esbuild'
import {realpathSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const root=mkdtempSync(join(realpathSync(tmpdir()),'moneyagent-crash-'))
const entry=join(root,'fixture.mjs')
try{
 await build({entryPoints:['packages/core/test/sim15.ts'],format:'esm',bundle:true,platform:'node',outfile:entry})
 const {fixture}=await import(entry)
 for(const p of ['hyperliquid','binance','okx','futu','fund'])for(const stage of ['before','after']){
  const dir=join(root,p+'-'+stage)
  const run=spawnSync(process.execPath,['--input-type=module','-e',`
    import {fixture} from ${JSON.stringify(entry)}
    import {writeSync} from 'node:fs'
    const f=fixture(${JSON.stringify(p)},${JSON.stringify(dir)})
    const place=f.api.place
    f.api.place=async(g,row,s)=>{
     if(${stage==='after'})writeSync(1,JSON.stringify([row.id,await place(g,row,s)]))
     process.kill(process.pid,'SIGKILL')
    }
    await f.broker.submit(f.intent)
   `],{encoding:'utf8',timeout:6000,env:{}})
  assert.equal(run.signal,'SIGKILL')
  const y=fixture(p,dir,true)
  assert.equal(y.broker.db.rows('s1')[0].response.state,'sent')
  if(stage==='after'){
   const [id,receipt]=JSON.parse(run.stdout)
   y.remote.set(id,receipt);y.state.qty=receipt.filled
   assert.equal(await y.broker.reconcile('s1'),true)
   assert.equal(y.broker.db.rows('s1')[0].response.state,'filled')
   assert.equal(y.broker.db.db.prepare('SELECT count(*) AS n FROM fills').get().n,1)
  }else{
   assert.equal(await y.broker.reconcile('s1'),false)
  }
  await y.broker.submit(y.intent)
  assert.equal(y.calls.filter(x=>x.intent.purpose==='open').length,0)
  y.broker.db.close()
  console.log(p,stage,'OK')
 }
}finally{rmSync(root,{recursive:true,force:true})}
