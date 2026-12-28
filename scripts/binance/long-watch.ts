// Independent test executable. Never imported into the app or started by the build.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {gunzipSync} from 'node:zlib';
import {setTimeout as pause} from 'node:timers/promises';
import {Book} from '../../packages/core/src/strategy/book.js';
import {Strategy} from '../../packages/core/src/strategy/engine.js';
import {Monitor} from '../../packages/core/src/market/catalog/monitor.js';
import {Wire} from '../../packages/core/src/market/catalog/wire.js';

const synthetic=process.argv[2]==='--fixture';
if(!synthetic){
 assert.equal(process.argv[2],'--live-after-0100');
 // Caller supplies a copy of the completed final run's non-sensitive counter summary.
 const final=JSON.parse(fs.readFileSync('.build/final-0100-summary.json','utf8'));
 assert.ok(final.end-final.since>=86400000 && final.end<=Date.now() && final.checks>0 && final.fills>0 && final.nonRunning===0);
 assert.ok(!process.env.NODE_USE_ENV_PROXY && !process.env.NODE_EXTRA_CA_CERTS);
}
const dir=fs.mkdtempSync(fs.realpathSync('.build')+(synthetic?'/sim-watch-':'/public-watch-'));
console.log(dir.split('/').pop());
const save=(label:string,row:any)=>fs.appendFileSync(dir+'/'+label+'.jsonl',JSON.stringify(row)+'\n',{mode:0o600});
const real=Date.now;
const t0=synthetic?Date.UTC(2026,11,28,14,29):real();
let clock=t0,seq=0;
if(synthetic)Date.now=()=>clock;
const book=new Book(dir);
const read=(n:string)=>JSON.parse(gunzipSync(fs.readFileSync('testdata/binance-20261228/usdm-'+n+'.json.gz')).toString());
let count=0,halt=false;
let lastError='';
const wire=new Wire(async (url,opts)=>{
 const u=new URL(String(url));
 assert.equal(u.origin,'https://fapi.binance.com');
 assert.equal(opts?.method,'GET');assert.equal(opts.redirect,'error');assert.ok(!opts.headers);
 assert.match(u.pathname,/^\/fapi\/v1\/(exchangeInfo|premiumIndex|tradingSchedule|klines)$/);
 if(halt)throw Error('来源已停用');
 count++;
 const path=u.pathname.split('/').at(-1)!;
 if(!synthetic){
   try{
     const resp=await fetch(u,opts);
     lastError=resp.ok?'':'HTTP '+resp.status;
     if([403,451,418].includes(resp.status))halt=true;
     return resp
   }catch{lastError='连接失败';throw Error('连接失败')}
 }
 if(path==='tradingSchedule')return Response.json({marketSchedules:{EQUITY:{sessions:[
  {type:'PRE_MARKET',startTime:t0,endTime:t0+60000},
  {type:'REGULAR',startTime:t0+60000,endTime:t0+120000},
  {type:'AFTER_MARKET',startTime:t0+120000,endTime:t0+300000}]}}});
 if(path==='klines')return Response.json([0,1,2].map(i=>[t0+60000*i,'100','101','99','100','1',t0+60000*(i+1)-1]));
 const rows=read(path);
 if(path==='premiumIndex')for(const r of rows){
   r.time=clock;r.markPrice=seq<5?'100':seq<13?'101':'99'
 }
 return Response.json(rows)
},msg=>save('stops',{time:Date.now(),msg}));
const client=new Monitor(wire);
const frames=new Map<string,any>();
const strategy=new Strategy(book,async f=>{
 const result=await client.sample(f as any);assert.ok(result.mark);
 frames.set(f.symbol,result);return result as any
},async(f,_,minute)=>client.historical(f as any,minute));
type Rule={id:string,symbol:string,value:number,previous:boolean,cool:number};
const rules:Rule[]=[];
let prevSession:string|undefined,opened=false,closed=false,down=false,failures=0,peak=0,alerts=0;
let missing=0,unexpected=0,uncertain=0,gaps=0;
const triggers=new Map<string,Set<number>>();
try{
 const list=(await client.catalog.get('usdm',AbortSignal.timeout(15000),true)).rows.filter(p=>p.status==='TRADING'&&p.market==='perp'&&p.quote==='USDT');
 const chosen=[...list.filter(p=>p.kind==='stock'&&p.region==='us').slice(0,5),...list.filter(p=>p.kind==='crypto').slice(0,5)];
 assert.equal(chosen.length,10);
 assert.equal(chosen.filter(p=>p.region==='us').length,5);
 for(const p of chosen){
  const base=Number((await client.sample({symbol:p.symbol,market:'perp'})).mark);
  assert.ok(base>0);
  for(const ratio of [1.001,1.003,1.01]){
   const value=base*ratio;
   const args={source:'binance',market:'perp',symbol:p.symbol,metric:'price',compare:'above',value,repeat:true};
   const r:any=await strategy.request('draft_alert',{args,session:'isolated',lines:['公开标记价接入验证']});
   assert.equal(r.state,'待确认');
   await strategy.control({op:'confirm',id:r.id,rev:r.rev});
   assert.equal(book.get(r.id,'strategies').state,'运行中');
   rules.push({id:r.id,symbol:p.symbol,value,previous:Number(frames.get(p.symbol).mark)>value,cool:0})
  }
 }
 assert.equal(rules.length,30);save('rules',rules);
 const since=Date.now(),max=synthetic?180000:7*86400000;
 let last=since;
 while(!halt&&Date.now()-since<max){
   const at=Date.now();seq++;frames.clear();lastError='';
   await strategy.watch.cycle(at);
   const now=Date.now(),rss=process.memoryUsage().rss;
   peak=Math.max(peak,rss);
   const gap=at-last>15000;
   if(gap)gaps++; last=at;
   const sample=frames.get(chosen[0].symbol)?.session;
   if(sample&&prevSession){
    if(sample==='regular'&&prevSession!=='regular')opened=true;
    if(opened&&sample!=='regular'&&prevSession==='regular')closed=true
   }
   if(sample)prevSession=sample;
   const lost=frames.size!==10;
   if(lost&&!down)failures++;
   const fired:string[]=[];
   for(const r of rules){
    const state=book.get(r.id,'strategies');
    const hit=state.lastTrigger!=null&&state.lastTrigger!==((r as any).priorTrigger??null);
    (r as any).priorTrigger=state.lastTrigger;
    if(hit){
     alerts++;fired.push(r.id);
     const minute=Math.floor(state.lastTrigger/60000)*60000;
     if(!triggers.has(r.id))triggers.set(r.id,new Set());
     triggers.get(r.id)!.add(minute)
    }
    const f=frames.get(r.symbol);
    if(!f||state.state!=='运行中'){uncertain++;continue}
    const over=Number(f.mark)>r.value;
    const expected=!r.previous&&over&&r.cool<=at;
    if(expected&&!hit)missing++;
    if(hit&&!expected)unexpected++;
    if(expected)r.cool=at+1800000;
    r.previous=over
   }
   save('watch',{at,elapsed:now-at,count,usage:wire.usage(),gap,rss,lost,reason:lastError||(lost?'行情缺失':null),recovery:down&&!lost,session:sample,marks:[...frames].map(([k,f])=>[k,f.at,f.mark]),fired});
   down=lost;
   if(at-since>=86400000&&opened&&closed)break;
   if(synthetic)clock+=6000;
   else await pause(Math.max(100,3000-(real()-at)))
 }
 const end=Date.now();
 // Trade candles are not mark candles. Disagreements are evidence for review, never silently discarded.
 let gaps1m=0,crosses=0,uncheckedHits=0;
 for(const p of chosen){
  if(halt)break;
  const first=Math.ceil(since/60000)*60000;
  const stop=Math.floor(end/60000)*60000;
  const checked=new Map<number,{high:string,low:string}>();
  for(let cursor=first;cursor<stop&&!halt;cursor+=499*60000){
   const bars=await client.bars(p,'1m',499,AbortSignal.timeout(12000),{startTime:cursor,endTime:Math.min(stop,cursor+499*60000)-1},true);
   for(const b of bars)if(b.start>=cursor&&b.start<stop)checked.set(b.start,b);
   if(!synthetic)await pause(400)
  }
  for(let t=first;t<stop;t+=60000){
   const bar=checked.get(t);
   if(!bar){gaps1m++;continue}
   for(const r of rules.filter(r=>r.symbol===p.symbol)){
    const fired=triggers.get(r.id)?.has(t);
    const crossesLevel=Number(bar.low)<=r.value&&Number(bar.high)>r.value;
    if(crossesLevel)crosses++;
    if(fired&&Number(bar.high)<=r.value)uncheckedHits++;
    if(fired||crossesLevel)save('review',{time:t,symbol:p.symbol,value:r.value,high:bar.high,low:bar.low,crossesLevel,fired:!!fired})
   }
  }
 }
 const summary={synthetic,since,end,opened,closed,halt,active:rules.length,count,requestsWeight:wire.usage(),peak,failures,gaps,alerts,missing,unexpected,uncertain,gaps1m,crosses,uncheckedHits};
 fs.writeFileSync(dir+'/result.json',JSON.stringify(summary),{mode:0o600});
 console.log(summary);
 assert.ok(!halt&&opened&&closed&&(synthetic||end-since>=86400000));
 assert.equal(missing+unexpected+uncertain+gaps1m+uncheckedHits,0);
 if(synthetic)assert.equal(alerts,20)
}finally{Date.now=real;book.close()}
