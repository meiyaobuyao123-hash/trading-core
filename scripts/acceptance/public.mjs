import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import fs from 'node:fs';
import {resolve} from 'node:path';
const blocked=resolve('.build/hl-stop-091');
export async function info(type,extra={}){
 if(fs.existsSync(blocked))throw Error('source-blocked');
 if(!['candleSnapshot','spotMeta','metaAndAssetCtxs','l2Book'].includes(type))throw Error('public-only');
 if(type==='candleSnapshot'){
  const response=await fetch('https://api.hyperliquid.xyz/info',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...extra,type}),redirect:'error',signal:AbortSignal.timeout(20000)});
  if([403,451].includes(response.status))fs.writeFileSync(blocked,String(response.status));
  if(!response.ok)throw Error('HTTP '+response.status);
  return response.json()
 }
 const {stdout}=await promisify(execFile)('/usr/bin/curl',['-q','--noproxy','*','--silent','--show-error','--max-time','18','--proto','=https','--http1.1','-H','Content-Type: application/json','--data-binary',JSON.stringify({...extra,type}),'-w','\\n%{http_code}','https://api.hyperliquid.xyz/info'],{maxBuffer:8*1024*1024});
 const status=Number(stdout.slice(-3));
 if([403,451].includes(status))fs.writeFileSync(blocked,String(status));
 if(status!==200)throw Error('HTTP '+status);
 return JSON.parse(stdout.slice(0,-4));
}
