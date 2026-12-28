// Each mutant lives only in a temporary copy. Run with the repository as cwd.
import {copyFileSync,cpSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync,symlinkSync,rmSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {resolve,join} from 'node:path';
import assert from 'node:assert/strict';
const mutations=[
 ['market/catalog/catalog',"type==='COIN'","type!=='COIN'",'catalog-list'],
 ['market/catalog/catalog','if(stock||tags.has(base))',"if(base.endsWith('B')||stock||tags.has(base))",'catalog-list'],
 ['market/catalog/session',"NO_TRADING:'closed'","NO_TRADING:'regular'",'catalog-list'],
 ['market/catalog/session','const matches=rows','at+=3600000;const matches=rows','catalog-list'],
 ['market/catalog/catalog','p.unitMultiplier=Number(prefixed[1])','p.unitMultiplier=1','catalog-list'],
 ['market/catalog/quotes','declared?declared.fundingIntervalHours:8','8','catalog-quotes'],
 ['market/metrics',"rows.filter(r=>r.kind==='Regular')",'rows','catalog-quotes'],
 ['strategy/watch',"const dual=bn&&f.market==='spot'","const dual=false",'catalog-watch'],
 ['strategy/validate',"!f.source||f.source==='hyperliquid'","true",'catalog-watch'],
 ['data/equity','https://api.binance.com','https://wrong.invalid','equity']
];
const root=mkdtempSync(resolve('.build','fault-')),folder='packages/core/';
mkdirSync(join(root,folder),{recursive:true});
const copy=(src)=>cpSync(src,join(root,src),{recursive:true});
for(const src of ['vitest.config.ts',folder+'src','integrations','package.json',folder+'package.json'])copy(src);
mkdirSync(join(root,folder,'test'));
for(const test of ['frozen.ts',...new Set(mutations.map(m=>m[3]+'.test.ts'))])copy(folder+'test/'+test);
symlinkSync(resolve('testdata'),join(root,'testdata'),'dir');
symlinkSync(resolve('node_modules'),join(root,'node_modules'),'dir');
symlinkSync(resolve(folder,'node_modules'),join(root,folder,'node_modules'),'dir');
function run(test){
 const result=spawnSync(resolve('node_modules/.bin/vitest'),['run',test,'--reporter=json','--outputFile=results.json'],{cwd:root,encoding:'utf8',timeout:45000});
 assert.ok(result.status===0||result.status===1);
 const rows=JSON.parse(readFileSync(join(root,'results.json')));
 assert.ok(rows.numTotalTests>0&&!rows.numPendingTests);
 const failed=rows.testResults.flatMap(r=>r.assertionResults.filter(t=>t.status==='failed').map(t=>t.title));
 assert.equal(result.status,failed.length?1:0);
 return [rows.numTotalTests,failed]
}
const [total,baseline]=run('.test.ts');assert.deepEqual(baseline,[]);console.log('baseline',total);
let hits=0;
for(const [source,search,bad,test] of mutations){
 const f=join(root,folder,'src',source+'.ts'),orig=readFileSync(f,'utf8');
 assert.ok(orig.includes(search),search);
 try{
  writeFileSync(f,orig.replace(search,bad));
  const [total,failed]=run(test+'.test.ts');
  console.log(source,test,total,failed.length,failed[0]??'未拦住');
  if(failed.length)hits++
 }finally{writeFileSync(f,orig);assert.equal(readFileSync(f,'utf8'),orig)}
}
assert.equal(hits,10);
console.log('restored',hits);
rmSync(root,{recursive:true});
