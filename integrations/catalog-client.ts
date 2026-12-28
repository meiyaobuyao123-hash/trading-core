import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {ensure} from '../packages/core/src/market/metrics.js';

export function sandbox(node:string,entry:string,cache:string){
 const quote=(p:string)=>JSON.stringify(p);
 return [
   '(version 1)','(allow default)',
   '(deny mach-priv-task-port appleevent-send)',
   '(deny mach-lookup (global-name-regex #"^com[.]apple[.](security|secd|SecurityServer|taskgated)"))',
   '(deny network-inbound network-outbound)','(deny process-fork)',
   '(deny file-write* (require-not (subpath '+quote(cache)+')))',
   '(deny file-read-data (require-all (require-any (subpath "/Users") (subpath "/Volumes") (subpath "/private/tmp") (subpath "/private/var/folders")) (require-not (require-any (literal '+quote(node)+') (literal '+quote(entry)+') (subpath '+quote(cache)+')))))'
 ].join('\n')
}
type Fields=Record<string,any>;
const blocked='公开行情网络隔离尚未通过验收';
export class PublicCatalog{
 private child?:ChildProcessWithoutNullStreams;
 private n=0;
 private pending=new Map<number,(r:Fields)=>void>();
 constructor(private root:string){}
 private start(){
   if(this.child)return this.child;
   const file=fileURLToPath(new URL('./catalog-worker.mjs',import.meta.url));
   const cache=join(this.root,'public-market');
   const child=spawn('/usr/bin/sandbox-exec',['-p',sandbox(process.execPath,file,cache),process.execPath,file,cache,'offline'],{env:{},stdio:'pipe'});
   this.child=child;
   const stop=()=>{
     if(this.child!==child)return;
     this.child=undefined;
     for(const answer of this.pending.values())answer({error:'独立公开行情进程不可用'})
   };
   child.on('exit',stop);child.on('error',stop);child.stdin.on('error',stop);child.stderr.resume();
   createInterface({input:child.stdout}).on('line',line=>{
     try{const r=JSON.parse(line);this.pending.get(r.id)?.(r)}catch{}
   });
   return child
 }
 call(method:string,args:Fields,signal=AbortSignal.timeout(14000)):Promise<any>{
   signal.throwIfAborted();
   ensure(this.root&&this.pending.size<80,blocked);
   const child=this.start(),id=++this.n;
   return new Promise((resolve,reject)=>{
     const cancel=()=>{child.stdin.write(JSON.stringify({id,method:'cancel'})+'\n');this.pending.get(id)?.({error:'行情超时或已取消'})};
     signal.addEventListener('abort',cancel,{once:true});
     this.pending.set(id,r=>{
       this.pending.delete(id);signal.removeEventListener('abort',cancel);
       if(r.error)reject(Error(r.error));else resolve(r.value)
     });
     child.stdin.write(JSON.stringify({id,method,args})+'\n')
   })
 }
 async frame(f:Fields,minute?:boolean){
   const {market,symbol,metric,window,regularHoursOnly,created}=f;
   return this.call(minute===undefined?'sample':'history',{market,symbol,metric,window,regularHoursOnly,created,minute})
 }
}
