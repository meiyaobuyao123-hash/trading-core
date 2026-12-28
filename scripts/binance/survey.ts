// Development-only public sweep. Run once on an approved network, without credentials.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {writeFileSync,appendFileSync,mkdirSync} from 'node:fs';
import {setTimeout as pause} from 'node:timers/promises';
import {AllMarkets} from '../../packages/core/src/market/catalog/all.js';
import {tick} from '../../packages/core/src/market/catalog/format.js';
import {rawPrice} from '../../packages/core/src/market/metrics.js';
import {Wire} from '../../packages/core/src/market/catalog/wire.js';
import {roots,type Venue} from '../../packages/core/src/market/catalog/policy.js';
import type {Pair} from '../../packages/core/src/market/catalog/catalog.js';
const dir='.build/survey-v1';
mkdirSync(dir);
const exec=promisify(execFile),stops=new Map<string,string>(),empty=new Set<string>(),durations:number[]=[];
const note=(row:any)=>appendFileSync(dir+'/summary.jsonl',JSON.stringify(row)+'\n');
const err=(e:any)=>/^[\u4e00-\u9fff]/.test(e.message)?e.message:'格式异常';
const queues=new Map<string,Promise<any>>();
const wire=new Wire(async(url,options)=>{
 const u=new URL(String(url)),host=u.hostname;
 if(!Object.values(roots).some(v=>new URL(v).hostname===host)||options?.method!=='GET'||options?.redirect!=='error'||options?.headers)throw Error('拒绝请求');
 const job=async()=>{
  if(stops.has(host)||options.signal?.aborted)throw Error('来源停用');
  const at=Date.now();
  try{
    const {stdout}=await exec('/usr/bin/curl',['-q','--noproxy','*','--proto','=https','-s','--max-time','10','--connect-timeout','6','--max-filesize','8388608','-w','%{http_code}',u.href],{maxBuffer:8388710,encoding:'buffer',signal:options.signal??undefined});
    const status=Number(stdout.subarray(-3).toString());
    if([403,451,418,429].includes(status))stops.set(host,'HTTP '+status);
    durations.push(Date.now()-at);
    return new Response(stdout.subarray(0,-3),{status})
  }catch(e:any){stops.set(host,'连接失败 '+(Number.isInteger(e.code)?e.code:'超时'));throw Error('连接失败')}
 };
 const run=(queues.get(host)??Promise.resolve()).then(job);queues.set(host,run.catch(()=>{}));return run
});
const app=new AllMarkets(wire);
let seed=20261228;
function subset(rows:Pair[],n:number){
 const bag=[...rows],picks:Pair[]=[];
 while(bag.length&&picks.length<n){
  seed=seed*16807%2147483647;picks.push(...bag.splice(Math.floor(seed/2147483647*bag.length),1))
 }
 return picks
}
const failure=(name:string,symbol:string,reason:string)=>note({name,symbol,reason});
async function inspect(v:Venue){
 const s=()=>AbortSignal.timeout(24000),host=new URL(roots[v]).hostname;
 try{
  const live=(await app.catalog.get(v,s())).rows.filter(p=>p.status==='TRADING');
  if(v==='options'){
   const chosen=subset(live,20);
   const price=await wire.get(v,'mark',{},empty,s());
   for(const p of chosen){
    try{rawPrice(price.find((r:any)=>r.symbol===p.symbol)?.markPrice)}catch(e){failure(v,p.symbol,err(e))}
   }
   note({name:v,marks:chosen.length,symbols:chosen.map(p=>p.symbol)});return
  }
  const main=live.filter(x=>x.market!=='delivery'),delivery=subset(live.filter(x=>x.market==='delivery'),20);
  const random=subset(main.filter(x=>x.kind==='crypto'),['usdm','spot'].includes(v)?100:20);
  const choose=[...main.filter(x=>x.kind!=='crypto'),...random,...delivery];
  const marks= v==='alpha'?[]:await wire.get(v,v==='spot'?'ticker/24hr':'premiumIndex',{},empty,s());
  const rows=['usdm','spot'].includes(v)?[...main,...delivery]:choose;
  let ok=0,count=0;
  if(v!=='alpha')for(const p of rows){
    try{
      const t=marks.find((x:any)=>x.symbol===p.symbol);
      rawPrice(v==='spot'?t?.lastPrice:t?.markPrice);if(v==='spot')tick(p,t);
      ok++
    }catch(e){failure(v+'-price',p.symbol,err(e))}
  }
  for(const p of choose){
    if(stops.has(host)){failure(v+'-bars',p.symbol,stops.get(host)!);continue}
    try{
     if(v==='alpha'){const t=await app.load(p,'ticker',{symbol:p.symbol},s());rawPrice(t.lastPrice);ok++}
     const rows=await app.bars(p,'1h',30,s());if(rows.length)count++
    }catch(e){failure(v+'-bars',p.symbol,stops.get(host)??err(e))}
    if(v==='usdm'||v==='alpha')await pause(v==='usdm'?460:3200);
  }
  note({name:v,total:live.length,requestedPrices:rows.length,prices:ok,requestedBars:choose.length,bars:count,delivery:delivery.length,random:random.length,symbols:choose.map(p=>p.symbol)})
 }catch(e){failure(v,'*',stops.get(host)??err(e))}
 finally{console.log(v,stops.get(host)??'finished')}
}
await Promise.all((['usdm','spot','coin','options','alpha'] as Venue[]).map(inspect));
const summary={usage:wire.usage(),stop:[...stops],n:durations.length,p95:durations.sort((a,b)=>a-b)[Math.ceil(.95*durations.length)-1]};
writeFileSync(dir+'/usage.json',JSON.stringify(summary));console.log(summary)
