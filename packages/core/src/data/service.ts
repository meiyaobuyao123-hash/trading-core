import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {writeFileSync,renameSync,existsSync,mkdirSync,readFileSync,openSync,closeSync,constants,fstatSync,lstatSync} from 'node:fs';
import {Fault,guard,Limits,ThsHTTP,paths,type Route,type Row,missing,bad,dailyLimit,offline,iso,dateBJ} from './http.js';
import {Provider,indicators,type Audit} from './tools.js';
import fields from './fields.json' with {type:'json'};

export type Store=(op:'read'|'import'|'save'|'remove'|'confirm',value?:string)=>Promise<{state:string,value?:string}>;
const codes=['600519.SH','000001.SH','510300.SH'];
const tests:Record<string,Row>={
 cn_search:{query:'贵州茅台'},cn_quote:{codes},cn_candles:{code:codes[0],limit:120},cn_limit_up:{pool:'up'},
 cn_dragon_tiger:{board:'all'},cn_fundamentals:{codes:[codes[0]]},cn_news:{kind:'flash'},cn_screen:{limit:1}
};
const expected=new Set<string>(indicators.map(([id])=>'metric.'+id));
for(const [route,path] of Object.entries(paths)){
 for(const k of fields[path])expected.add(route+'.'+k);
}
// The only persisted state outside diagnostics is a rate-limit date, an import marker
// and a status summary. Never use an arbitrary path or replay UI text from disk.
function persist(file:string,value:string,staging=file) {
 const tmp=staging+'.'+randomUUID();
 writeFileSync(tmp,value,{mode:0o600,flag:'wx'});renameSync(tmp,file);
}
function restore(file:string):Row {
 try{
   const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
   try{
     const meta=fstatSync(fd);
     guard(meta.isFile()&&meta.size<2048&&(meta.mode&0o077)===0);
     return JSON.parse(readFileSync(fd,'utf8'))??{};
   }finally{closeSync(fd)}
 }catch{return {}}
}
// The byte ceiling covers the result, the longest valid request ID and the newline.
// Size the actual UTF-8 JSON, never cut serialized bytes or change the original cache.
function fitToolResult(result:Row):Row {
 const fits=(value:Row)=>Buffer.byteLength(JSON.stringify({id:'0'.repeat(64),result:value})+'\n')<=16384;
 const key=['items','summary','bars'].find(k=>Array.isArray(result[k]));
 if(!key)return result;
 const rows:Row[]=result[key];
 const full={...result,returnedCount:rows.length};
 if(fits(full))return full;
 const pack=(items:Row[])=>({...result,[key]:items,returnedCount:items.length,truncated:true});
 // Prefer keeping titles, times, source links and the input order.
 let items=rows;
 for(const cap of [144,96,64,32,16]){
   items=rows.map(row=>{
     const out={...row};
     for(const field of ['summary','content','reason']){
       const value=out[field];
       if(typeof value!=='string')continue;
       const chars=Array.from(value);
       if(chars.length>cap)out[field]=chars.slice(0,cap-1).join('')+'…';
     }
     return out;
   });
   if(fits(pack(items)))return pack(items);
 }
 for(let count=items.length-1;count>=0;count--){
   const subset=key==='bars'?items.slice(items.length-count):items.slice(0,count);
   const reduced=pack(subset);
   if(fits(reduced))return reduced;
 }
 throw new Fault('结果超过 16 KB，请缩小查询范围');
}
export class Service {
 private limits:Limits;
 private summary:string;
 private secret='';
 private api?:Provider;
 private life=new AbortController();
 private attempted:string;
 private checking?:Promise<void>;
 private pending=false;
 private info:Row={state:'checking'};
 private file:string;
 constructor(private root:string,private store:Store,private fetcher:typeof fetch=fetch,private clear=()=>{}){
   const folder=join(root,'providers');
   mkdirSync(folder,{recursive:true,mode:0o700});
   guard(lstatSync(folder).isDirectory()&&lstatSync(join(root,'logs')).isDirectory());
   this.summary=join(folder,'ths-status');
   const limit=join(folder,'ths-limited');
   this.limits=new Limits(day=>persist(limit,JSON.stringify({day})));
   const today=dateBJ(Date.now());
   if(restore(limit).day===today)this.limits.blockedDay=today;
   this.attempted=join(folder,'ths-imported');
   this.file=join(root,'logs','ths-check.json');
 }
 unavailable(){this.info={state:'offline'}}
 connected(){return !!this.api}
 status():Row & {connected:boolean}{
   if(this.info.state==='daily'&&this.limits.blockedDay&&this.limits.blockedDay!==dateBJ(Date.now())){
     this.limits.blockedDay='';
     this.info={state:this.api?'ready':'empty'};
   }
   return {...this.info,connected:this.connected()}
 }
 private mark(){
   if(!existsSync(this.attempted))writeFileSync(this.attempted,'1',{mode:0o600,flag:'wx'});
 }
 private use(key:string){
   this.life.abort();this.clear();this.life=new AbortController();
   this.secret=key;
   this.api=key?new Provider(new ThsHTTP(key,this.limits,this.fetcher)):undefined;
   this.info={state:key?'ready':'empty'};this.checking=undefined;
 }
 private state(e:unknown){
   return e instanceof Fault?e.message===bad?'invalid':e.message===dailyLimit?'daily':e.code===2004?'partial':'offline':'offline';
 }
 async init(){
   const saved=await this.store('read');
   if(saved.state==='found'&&saved.value){
     this.mark();this.use(saved.value);
     const prior=restore(this.summary);
     if(this.limits.blockedDay)this.info={state:'daily'};
     else if(['ready','partial','invalid','offline'].includes(prior.state)&&Array.isArray(prior.failed)
       &&prior.failed.length<=8&&prior.failed.every((t:unknown)=>typeof t==='string'&&Object.hasOwn(tests,t))
       &&typeof prior.checked==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+08:00$/.test(prior.checked)){
       this.info={state:prior.state,failed:prior.failed,checked:prior.checked};
     }
     return;
   }
   if(saved.state!=='missing'){this.info={state:'offline'};return}
   this.use('');
   if(existsSync(this.attempted))return;
   this.info={state:'checking'};
   const old=await this.store('import');
   if(old.state==='missing'){this.mark();this.info={state:'empty'};return}
   if(!old.value||old.state!=='found'){this.info={state:'offline'};return}
   const why=await this.save(old.value);
   if(why==='invalid'||why==='denied'){this.mark();this.info={state:'empty'}}
   else if(why!=='ok')this.info={state:why==='daily'?'daily':'offline'};
 }
 async save(candidate:string){
   if(this.pending||!candidate||!/^[!-~]{1,1024}$/.test(candidate))return 'invalid';
   this.pending=true;
   try{
     // Directory access alone does not demonstrate permission to read prices.
     const http=new ThsHTTP(candidate,this.limits,this.fetcher),signal=AbortSignal.timeout(20000);
     await http.get('list',{limit:1},signal);
     const price=(await http.get('stock',{thscodes:codes[0]},signal)).data.item;
     if(!Array.isArray(price)||!price.some(r=>r?.thscode===codes[0]&&Number.isFinite(Number(r.last_price))&&Number(r.last_price)>0))return 'failed';
     if((await this.store('save',candidate)).state!=='ok')return 'failed';
     this.mark();persist(this.summary,'{}');this.use(candidate);void this.check();return 'ok';
   }catch(e){return e instanceof Fault&&e.code===2004?'denied':this.state(e)}
   finally{this.pending=false}
 }
 async remove(){
   guard(!this.pending,'正在保存');
   if((await this.store('confirm')).state!=='confirmed')return;
   guard(!this.pending,'正在保存');
   this.pending=true;
   try{
     this.mark();this.use('');persist(this.summary,'{}');
     if((await this.store('remove')).state!=='ok'){this.info={state:'offline'};throw new Fault('删除失败')}
   }finally{this.pending=false}
 }
 async query(tool:string,args:Row,signal:AbortSignal){
   const own=this.life,api=this.api;
   if(!api)throw new Fault(missing);
   try{
     const result=await api.run(tool,args,AbortSignal.any([signal,own.signal]));
     own.signal.throwIfAborted();
     guard(!JSON.stringify(result).includes(this.secret));
     const output=fitToolResult(result);
     guard(!JSON.stringify(output).includes(this.secret));
     return output;
   }catch(e){
     if(own===this.life&&e instanceof Fault&&[bad,dailyLimit,offline].includes(e.message))this.info={state:this.state(e)};
     if(e instanceof Fault&&!e.message.includes(this.secret))throw e;
     throw new Fault(offline);
   }
 }
 check(){
   if(this.checking)return this.checking;
   if(!this.api)return Promise.resolve();
   const own=this.life;
   this.info={state:'checking'};
   this.checking=this.probe(this.api,own.signal).catch(()=>{if(own===this.life)this.info={state:'offline'}})
     .finally(()=>{if(own===this.life)this.checking=undefined});
   return this.checking;
 }
 private async probe(api:Provider,signal:AbortSignal){
   const checks:Row[]=[];
   for(const [tool,args] of Object.entries(tests)){
     signal.throwIfAborted();
     const then=Date.now(),detail:Audit={ids:[],fields:[]};
     let report:Row={tool,ok:false,code:0};
     try{
       const response=await api.run(tool,args,AbortSignal.any([signal,AbortSignal.timeout(tool==='cn_screen'?60000:20000)]),detail);
       const rows=response.items??response.bars??[];
       const count=detail.bars?.length??rows.length;
       report.count=count;
       report.ok=count>0&&!response.missing?.length;
       if(tool==='cn_candles'){
         report.bars=detail.bars;report.indicators=response.indicators;report.ok=count===120&&!!response.indicators?.rsi14;
       }
       if(tool==='cn_quote'){
         report.sample=rows.map((x:Row)=>({code:x.code,price:x.price,changePct:x.changePct}));
         report.ok=rows.length===3&&rows.every((x:Row)=>x.price!=null);
       }
       if(tool==='cn_fundamentals'){
         report.sample=rows[0]?.quarters;report.indicatorCount=(response.metrics?.length??0)-(response.absentIndicators?.length??0);
         report.ok=report.ok&&!!report.sample?.length&&!!report.indicatorCount;
       }
     }catch(e){
       if(e instanceof Fault){report.code=e.code;if(e.requestId)detail.ids.push(e.requestId)}
       else report.code=-1;
     }
     const seen=new Set(detail.fields);
     const routes=new Set(detail.fields.map(s=>s.split('.')[0]));
     report.missing=[...expected].filter(x=>routes.has(x.split('.')[0])&&!seen.has(x));
     report.extra=[...seen].filter(x=>!expected.has(x));
     checks.push({...report,request_id:detail.ids,elapsedMs:Date.now()-then});
   }
   signal.throwIfAborted();
   const payload=JSON.stringify(checks);
   guard(this.secret&&!payload.includes(this.secret),'自检输出被拦截');
   persist(this.file,payload,this.summary);
   const failed=checks.filter(x=>!x.ok);
   const state=!failed.length?'ready':failed.some(x=>[2001,2003].includes(x.code))?'invalid':
     this.limits.blockedDay===dateBJ(Date.now())?'daily':failed.length===8?'offline':'partial';
   this.info={state,failed:failed.map(x=>x.tool),checked:iso(Date.now())};
   persist(this.summary,JSON.stringify(this.info));
 }
}
