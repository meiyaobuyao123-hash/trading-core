// Exercise the actual two versions of the SQLite strategy library in a private temporary folder.
import {build} from 'esbuild';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,realpathSync,mkdirSync,cpSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
const round=process.argv.includes('--binance');
const ref=round?'541ce4635e0d9818bfe2d37dd64a6286d8054d7a':'3fdac51cc3c70399b9e9d2fb0642bcd66a756527';
const root=mkdtempSync(realpathSync('.build')+'/legacy-');
const data=join(root,'data');
mkdirSync(data,{mode:0o700});
execFileSync('/usr/bin/tar',['-xf','-','-C',root],{input:execFileSync('git',['archive',ref,'packages/core/src'],{maxBuffer:8388608})});
let price=100;
const feed=async()=>({mark:String(price),at:Date.now(),source:'hyperliquid',size:4,max:25,hourlyPct:'0.01',oi:'120'});
const depth=async()=>({bids:[[String(price),'100']],asks:[[String(price),'100']]});
async function open(dir,name,db=data){
 const file=join(root,name+'.mjs');
 await build({stdin:{resolveDir:join(dir,'packages/core/src/strategy'),contents:"export {Book} from './book.ts'; export {Strategy} from './engine.ts'; export {preview} from './preview.ts'"},outfile:file,platform:'node',format:'esm',bundle:true});
 const {Strategy,Book,preview}=await import(file);
 const b=new Book(db);
 return {b,s:new Strategy(b,feed,undefined,depth),preview}
}
const packet=(args,words)=>({session:'abc',args,lines:[words]});
const old=await open(root,'before');
const draft=await old.s.request('draft_order',packet({symbol:'ETH',market:'perp'},'起草一个模拟单'));
const j=await old.s.request('journal_add',packet({symbol:'ETH',direction:'long',days:1,basis:'合成判断'},'记录这条判断'));
assert(j.id&&draft.id);
const q=await feed();
for(const [kind,args] of [['grid',{direction:'long',amount:1000,lower:80,upper:120,grids:4,spacing:'arithmetic'}],['alert',{metric:'price',compare:'above',value:101}]]){
 const fields={market:'perp',symbol:'ETH',leverage:1,...args};
 const item={id:kind,kind,fields,rev:1,session:'abc',preview:old.preview(kind,fields,q)};
 old.b.tx(()=>kind==='alert'?old.s.watch.activate(item,q):old.s.paper.activate(item,q,'desktop'));
}
function contents(b){return JSON.stringify(['drafts','strategies'].map(table=>b.list(table)))}
const before=contents(old.b);
old.b.close();
const copy=join(root,'checkpoint');
if(round)cpSync(data,copy,{recursive:true});
const {s,b}=await open(process.cwd(),'current');
assert.equal(contents(b),before);
assert(s.journal.rows().some(row=>row.id===j.id));
assert(s.watch.rows().some(row=>row.id==='alert'));
assert(s.paper.rows().some(row=>row.id==='grid'));
assert((await s.request('draft_discard',packet({draftId:draft.id},'取消这份草稿'))).ok);
price=102;
await s.paper.cycle();
await s.watch.cycle();
if(round){
 assert.equal(s.watch.rows().find(row=>row.id==='alert').fields.source??'hyperliquid','hyperliquid');
 const fields={market:'perp',source:'binance',symbol:'TSLAUSDT',metric:'price',compare:'above',value:198};
 const synthetic={source:'binance',at:Date.now(),mark:'100',size:0,kind:'stock',session:'regular',identity:'synthetic'};
 const row={id:'tradfi',session:'abc',kind:'alert',fields,rev:1,preview:(await import(join(root,'current.mjs'))).preview('alert',fields,synthetic)};
 b.tx(()=>s.watch.activate(row,synthetic));
 assert(s.watch.rows().some(r=>r.id==='tradfi'));
}
assert((await s.control({op:'events'})).events.length>0);
assert((await s.request('journal_close',packet({id:j.id},'提前结束判断'))).correct);
assert.equal(s.paper.rows()[0].state,'运行中');
assert.equal(b.db.prepare('PRAGMA quick_check').get().quick_check,'ok');
b.close();
if(round){
 const retained=join(root,'after-upgrade');
 cpSync(data,retained,{recursive:true});
 const saved=await open(process.cwd(),'saved',retained);
 assert(saved.s.watch.rows().some(r=>r.id==='tradfi'));saved.b.close();
 const back=await open(root,'rollback',copy);
 assert.equal(contents(back.b),before);
 assert(!back.s.watch.rows().some(r=>r.id==='tradfi'));
 await back.s.paper.cycle();await back.s.watch.cycle();
 assert.equal(back.b.db.prepare('PRAGMA quick_check').get().quick_check,'ok');back.b.close();
 console.log('0.10.0 -> 0.11.0 -> 0.10.0, separate post-upgrade data, previous backup and no-source alerts verified');
}else console.log('0.9.0 -> current draft, grid, alert and journal preserved + resumed');
