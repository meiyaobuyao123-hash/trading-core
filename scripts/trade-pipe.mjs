import {build} from 'esbuild'
import {realpathSync,mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {strict as assert} from 'node:assert'
const t=mkdtempSync(join(realpathSync(tmpdir()),'moneyagent-pipe-'))
try{
 for(const live of [true,false]){
  const entry=join(t,'trade-broker.mjs'),dir=join(t,live?'private':'sale')
  await build({entryPoints:['integrations/trade-broker.ts'],define:{LIVE_TRADING:String(live)},platform:'node',bundle:true,format:'esm',outfile:entry})
  const secret=randomBytes(32).toString('hex')
  const inputs=[{op:'status'},{op:'intent',value:{op:'confirm',hash:secret}},{op:'intent',value:{op:'ticket'}},{op:'confirm',value:{}},{op:'export'},{op:'http',value:secret},{op:'limits',value:{group:'crypto',limits:[501,1000,1,2,3]}},{op:'orders',value:'x'}]
  const r=spawnSync('/usr/bin/python3',['-B','-c',[
   'import sys,subprocess',
   'p=subprocess.run(sys.argv[1:],input=sys.stdin.buffer.read(),capture_output=True,timeout=6,env={})',
   'sys.stdout.buffer.write(p.stdout);sys.stderr.buffer.write(p.stderr);sys.exit(p.returncode)'
  ].join('\n'),process.execPath,entry,dir],{env:{},encoding:'utf8',timeout:8000,input:inputs.map((x,i)=>JSON.stringify({...x,seq:i+1})).join('\n')+'\n'})
  assert.equal(r.status,0,r.stderr)
  const frames=r.stdout.trim().split('\n').map(line=>JSON.parse(line))
  assert.deepEqual(frames.shift(),{event:'ready',protocol:1})
  assert.equal(frames.length,inputs.length)
  frames.sort((a,b)=>a.seq-b.seq)
  assert.deepEqual(frames.map(v=>v.seq),inputs.map((_,j)=>j+1))
  assert.equal(frames[0].data.length,5)
  assert(frames[0].data.every(x=>x.environments.length===0))
  assert(frames.slice(1,-1).every(x=>x.error))
  assert.deepEqual(frames.at(-1).data,[])
  for(const x of [r.stdout,r.stderr,readFileSync(join(dir,'trade.db')),readFileSync(entry)])assert(!x.includes(secret))
  console.log(live?'personal':'sale','five disabled; invalid operations blocked; no marker in response, stderr, ledger, program')
 }
}finally{rmSync(t,{recursive:true})}
