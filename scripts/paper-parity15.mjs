import Decimal from 'decimal.js'
import {build} from 'esbuild'
import {execFileSync} from 'node:child_process'
import {strict as assert} from 'node:assert'
import {createHash} from 'node:crypto'
import {resolve,relative,dirname} from 'node:path'
// Keep the fixture within the same calendar day even on a UTC+8 build host.
process.env.TZ='UTC'
const baseline='046922af02826cee11cfa7c5e60464159c4fba5a'
async function simulate(before){
 const b=await build({stdin:{contents:"export {Book} from './book'; export {Strategy} from './engine';export {preview} from './preview'",resolveDir:resolve('packages/core/src/strategy')},platform:'node',format:'esm',write:false,bundle:true,plugins:before?[{name:'baseline',setup(b){
 b.onLoad({filter:/packages\/core\/src\/.*\.ts$/},({path})=>({contents:execFileSync('git',['show',baseline+':'+relative(process.cwd(),path)],{encoding:'utf8'}),loader:'ts',resolveDir:dirname(path)}))
 }}]:[]})
 const {Book,Strategy,preview}=await import('data:text/javascript;base64,'+Buffer.from(b.outputFiles[0].text).toString('base64'))
 let data=[]
 for(const [kind,f] of [['order',{amount:100,orderType:'market',action:'open_long',kind:'single',stopLossPct:10}],['grid',{lower:80,upper:120,amount:1000,market:'spot',direction:'long',grids:4,spacing:'arithmetic'}],['dca',{firstAmount:100,addAmount:100,direction:'long',stepPct:5,maxAdds:2,takeProfitPct:2,stopLossPct:20,rounds:2}],['recurring',{market:'spot',amount:100,every:'hours',hours:1,times:2}],['rule',{amount:100,direction:'long',action:'open',conditions:[{metric:'price',compare:'above',value:110}],join:'all',times:1}],['order',{kind:'twap',amount:220,action:'open_long',durationMinutes:5}]]){
 let t=Date.UTC(2026,0,1,15),price=100;Date.now=()=>t
 const bk=new Book(':memory:'),feed=async()=>({at:t,mark:String(price),source:'hyperliquid',size:4,max:25,hourlyPct:'0.01',oi:'120'})
 const st=new Strategy(bk,feed,undefined,async()=>({bids:[[String(price),'100']],asks:[[String(price),'100']]}))
 const fields={symbol:'ETH',market:'perp',leverage:1,...f},tick=await feed()
 const d={id:'one',kind,fields,session:'abc',rev:1,preview:preview(kind,fields,tick)}
 bk.tx(()=>st.paper.activate(d,tick,'desktop'))
 for(let i=0;i<60;i++){
  t+=i===50?3600000:5000
  price=[100,94,87,92,103,111,118,105,96][i%9]
  await st.paper.cycle()
 }
 const fills=bk.db.prepare('select * from fills order by rowid').all()
 assert.ok(fills.length>0,kind)
 const summary=st.paper.balance()
 if(before){
  // 0.15.1 had no daily display. Compute the new field from that release's
  // unrounded P&L for this single-day, single-strategy book. Compare every field.
  const rows=st.paper.rows()
  assert.equal(rows.length,1)
  assert.ok(!Object.hasOwn(summary,'today'))
  summary.today=new Decimal(rows[0].paper.net).toFixed(6)
 }
 data.push({kind,fills,summary})
 bk.close()
 }
 return data
}
const current=await simulate(false),previous=await simulate(true)
assert.deepEqual(current,previous)
console.log(current.map(x=>x.kind+'='+x.fills.length).join(' '),createHash('sha256').update(JSON.stringify(current)).digest('hex'))
