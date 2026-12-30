import {spawn} from 'node:child_process'
import {mkdtempSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
// Exercise the exact application ID in the supplied build, never a production ID.
const {identifier}=JSON.parse(readFileSync(process.argv[2],'utf8'))
assert.match(identifier,/^[a-zA-Z0-9.]+[.]licensetest$/)
assert.equal(identifier.split('.').at(-1),'licensetest')
const root=mkdtempSync(join(tmpdir(),'ma-mock-broker-'))
const proc=spawn(process.execPath,['dist/broker.mjs',root,identifier,join(root,'nonexistent')],{env:{},timeout:5000})
const end=once(proc,'exit')
const stream=createInterface({input:proc.stdout})[Symbol.asyncIterator]()
try{
 for(const method of ['view','save','validate','externalHoldings']){
  const id=randomUUID()
  proc.stdin.write(JSON.stringify({id,method,args:[]})+'\n')
  const line=await stream.next();assert.ok(!line.done,'体验账户服务启动失败')
  const msg=JSON.parse(line.value);assert.equal(msg.id,id)
  if(method==='view')assert.ok(msg.result)
  else assert.ok(msg.error)
 }
}finally{proc.stdin.end()}
assert.equal((await end)[0],0);console.log('PASS isolated trial broker')
