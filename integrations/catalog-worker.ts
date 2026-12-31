// This process has no access to the account, strategy DB or model pipes.
import {createInterface} from 'node:readline';
import {Monitor} from '../packages/core/src/market/catalog/monitor.js';
import {Wire} from '../packages/core/src/market/catalog/wire.js';
import {check} from '../packages/core/src/market/catalog/policy.js';
import {fault} from '../packages/core/src/market/catalog/quotes.js';
import {onDisk} from './market-store.js';
import {shape} from '../packages/core/src/market/common.js';
const root=process.argv[2];
const enabled=process.argv[3]==='public';
const wire=new Wire(enabled?fetch:async()=>{throw Error('禁止连接')});
const market=new Monitor(wire,root?onDisk(root):undefined);
const active=new Map<number,AbortController>();
async function run(method:string,a:any,s:AbortSignal){
 if(!enabled)throw Error('公开行情网络隔离尚未通过验收');
 switch(method){
 case 'status':shape(a,[]);return market.status(s);
 case 'hint':return market.hint(a,s);
 case 'paperDepth':shape(a,['market','symbol']);return market.paperDepth(a,s);
 case 'sample':case 'history':{
    shape(a,['market','symbol','metric','window','regularHoursOnly','created','minute']);
    check(typeof a.symbol==='string'&&['spot','perp'].includes(a.market));
    return method==='sample'?market.sample(a,s):market.historical(a,!!a.minute,s)
 }
 default:return market.query(method,a,s)
 }
}
const stdin=createInterface({input:process.stdin});
stdin.on('close',()=>process.exit(0));
stdin.on('line',async row=>{
 let id=0;
 try{
  check(row.length<=4096);
  const item=JSON.parse(row);shape(item,['id','method','args']);
  check(Number.isSafeInteger(item.id)&&item.id>0);id=item.id;
  if(item.method==='cancel'){active.get(id)?.abort();return}
  check(!active.has(id)&&active.size<100);
  const ac=new AbortController();active.set(id,ac);
  const value=await run(item.method,item.args,AbortSignal.any([ac.signal,AbortSignal.timeout(12500)]));
  const message=JSON.stringify({id,value});
  check(message.length<200000,'行情过大');
  process.stdout.write(message+'\n')
 }catch(e){process.stdout.write(JSON.stringify({id,error:fault(e)})+'\n')}
 finally{active.delete(id)}
})
