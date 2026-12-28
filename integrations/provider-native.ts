import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {ensure} from '../packages/core/src/market/metrics.js';
const exe=fileURLToPath(new URL('./provider-helper',import.meta.url));
const sessions=new Set<ReturnType<typeof spawn>>();
export function terminatePanels(){for(const c of sessions)c.stdin?.end()}
export async function native(provider:'fund'|'hypertracker'|'binance-equity',op:string,input?:string,verify?:(candidate:string)=>Promise<boolean>,closed?:()=>void){
 ensure(process.argv[3]!=='isolated'&&exe==='/Applications/MoneyAgent.app/Contents/Resources/runtime/trading/pinned/provider-helper','只能在安装的客户端操作');
 const child=spawn(exe,[op,provider],{env:{PATH:'/usr/bin:/bin'},stdio:['pipe','pipe','ignore']});
 sessions.add(child);
 child.stdin.on('error',()=>{});
 child.on('error',()=>{sessions.delete(child);child.stdout.destroy()});
 child.on('exit',()=>{sessions.delete(child);closed?.()});
 const output=createInterface({input:child.stdout});
 if(op==='qr')child.stdin.write(input+'\n');
 else if(op!=='prompt')child.stdin.end(input?input+'\n':'');
 for await(const line of output){
   const v=JSON.parse(line);
   if(v.state==='candidate'&&verify){
    try{child.stdin.write(await verify(v.value)?'ok\n':'invalid\n')}catch{child.stdin.write('failed\n')}
   }else if(v.state==='visible')return ()=>child.stdin.end('done\n');
   else if(v.state==='found'&&op==='read')return v.value as string;
   else if(v.state==='missing')return undefined;
   else if(v.state==='ok'||v.state==='confirmed')return v.state as string;
   else throw Error('原生授权未完成')
 }
 throw Error('安全窗口已退出');
}
export async function credential(name:'fund'|'hypertracker'|'binance-equity',op:'read'|'save'|'remove',input?:string){
 const result=await native(name,op,input);
 ensure(typeof result!=='function','原生响应异常');return result
}
