import {fstatSync} from 'node:fs';
import {Socket} from 'node:net';
import {Markets} from '../packages/core/src/market/index.js';
import {ensure} from '../packages/core/src/market/metrics.js';
import {parse,shape} from '../packages/core/src/market/common.js';
import {randomUUID} from 'node:crypto';
const market=new Markets(),active=new Map<string,AbortController>(),instance=randomUUID();
const max=16384;
for(const fd of [3,4])ensure(fstatSync(fd).isFIFO());
// Poll the inherited FIFOs through libuv, without a pending blocking file read on exit.
const input=new Socket({fd:3,readable:true,writable:false});
const output=new Socket({fd:4,readable:false,writable:true});
function send(id:string,data:unknown){
  const line=JSON.stringify({id,instance,...data as object})+'\n';
  if(output.writableLength>max*8)process.exit(1);
  output.write(Buffer.byteLength(line)<=max?line:JSON.stringify({id,error:'行情结果超过 16 KB，请缩小范围'})+'\n');
}
async function handle(row:Buffer){
  let id='';
  try{
    const item=JSON.parse(row.toString());
    shape(item,['id','method','args']);ensure(typeof item.id==='string'&&/^[a-z0-9-]{1,64}$/i.test(item.id));
    id=item.id;
    if(item.method==='cancel'){
      ensure(!('args' in item));active.get(id)?.abort();return;
    }
    ensure(!active.has(id)&&active.size<4,'请求重复或并发已满');
    parse(item.method,item.args);
    const ac=new AbortController();active.set(id,ac);
    const timer=setTimeout(()=>ac.abort('timeout'),20000);
    try{send(id,{result:await market.query(item.method,item.args,ac.signal)})}
    catch(err){
      const message=(err as Error).message;
      send(id,{error:ac.signal.aborted?(ac.signal.reason==='timeout'?'行情查询超时':'已取消'):
        /^[\u4e00-\u9fff]/.test(message)?message:'公开行情返回异常或无法连接'});
    }finally{clearTimeout(timer);active.delete(id)}
  }catch(error){send(id,{error:/^[\u4e00-\u9fff]/.test((error as Error).message)?(error as Error).message:'拒绝无效行情请求'})}
}
let pending:Buffer=Buffer.alloc(0),discard=false;
input.on('data',(chunk:Buffer|string)=>{
  const data=Buffer.concat([pending,Buffer.from(chunk)]);
  let start=0;
  for(let i=0;i<data.length;i++){
    if(data[i]===10){
      if(!discard)void handle(data.subarray(start,i));
      discard=false;start=i+1;
    }else if(!discard&&i-start>=max-1){discard=true;send('',{error:'请求超出 16 KB'})}
  }
  pending=discard?Buffer.alloc(0):data.subarray(start);
});
for(const channel of [input,process.stdin])channel.once('end',()=>process.exit(0));
process.stdin.resume();
output.on('error',()=>process.exit(1));
