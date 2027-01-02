import {Providers,moreTools} from './providers.js';
import {terminatePanels} from './provider-native.js';
import {createInterface} from 'node:readline';
import {spawn,type ChildProcess} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {Socket} from 'node:net';
import {fstatSync} from 'node:fs';
import {Queue} from './queue.js';
import {Service,type Store} from '../packages/core/src/data/service.js';
import {Fault,guard,offline} from '../packages/core/src/data/http.js';
import {validate} from '../packages/core/src/data/tools.js';

const helper=fileURLToPath(new URL(import.meta.url.endsWith('/pinned/data-broker.mjs')?'../node_modules/@trading-agent/trading-core/dist/data-helper':'./data-helper',import.meta.url));
const root=process.argv[2];
declare const PERSONAL_RUNTIME:boolean;
const synthetic=!(typeof PERSONAL_RUNTIME!=='undefined'&&PERSONAL_RUNTIME)&&process.argv[3]==='isolated';
let modules:string[]|undefined=process.env.MONEYAGENT_MODULES?JSON.parse(process.env.MONEYAGENT_MODULES):undefined
delete process.env.MONEYAGENT_MODULES
const permitted=(name:string)=>modules===undefined||modules.includes(name)
const queue=new Queue();
const children=new Set<ChildProcess>();
for(const fd of [0,1,3,4])guard(fstatSync(fd).isFIFO());
const incoming=new Socket({fd:3,readable:true,writable:false});
const outgoing=new Socket({fd:4,readable:false,writable:true});
process.umask(0o077);
function stop(){
  terminatePanels();
  queue.clear();
  for(const c of children)c.kill();
  process.exit(0);
}
for(const ch of [incoming,process.stdin])ch.once('end',stop);
process.once('SIGTERM',stop);
outgoing.on('error',stop);
async function invoke(op:string,value?:string){
  guard(!synthetic);
  const child=spawn(helper,[op],{env:{PATH:'/usr/bin:/bin'},stdio:['pipe','pipe','ignore']});
  children.add(child);
  child.on('exit',()=>children.delete(child));
  child.stdin.on('error',()=>{});
  const failure=new Promise<never>((_,no)=>child.once('error',()=>no(new Fault(offline))));
  const result=async()=>{
    const lines=createInterface({input:child.stdout});
    if(op!=='prompt')child.stdin.end(value?value+'\n':'');
    for await(const line of lines){
      const row=JSON.parse(line);
      if(op!=='prompt'||row.state!=='candidate')return row;
      const outcome=await service.save(row.value);
      child.stdin.write(outcome+'\n');
    }
    throw new Fault(offline);
  };
  return Promise.race([result(),failure]);
}
const store:Store=(typeof PERSONAL_RUNTIME!=='undefined'&&PERSONAL_RUNTIME)?invoke:synthetic?async op=>op==='read'&&typeof Reflect.get(globalThis,'__testDataFeed')==='string'?
  {state:'found',value:Reflect.get(globalThis,'__testDataFeed')}:{state:'missing'}:invoke;
const service=new Service(root,store,fetch,()=>queue.clear());
let extra:Providers|undefined;
function providers(){return extra??=new Providers(root,synthetic)}
const ready=service.init().catch(()=>{service.unavailable()});
function dataState(){
 const info=service.status()
 return {ths:{connected:service.connected()&&permitted('cn_stock'),reason:info.state,checked:info.checked??null},
 ...providers().connectivity(permitted('futu'))}
}
let dialog=false;
async function control(action:string){
  await ready;
  if(action==='thsStatus')return service.status();
  if(action==='thsCheck'){void service.check();return service.status()}
  guard(!dialog&&!synthetic);
  dialog=true;
  try{
    if(action==='thsPrompt')await invoke('prompt');
    else if(action==='thsRemove')await service.remove();
    else throw new Fault(offline);
    return service.status();
  }finally{dialog=false}
}
// Control commands have a separate host-only pipe. Agent input never reaches the helper.
function lines(input:NodeJS.ReadableStream,output:NodeJS.WritableStream,admin=false){
  let pending=Buffer.alloc(0),drop=false;
  function send(id:string,body:any){
    const data=JSON.stringify({id,...body})+'\n';
    output.write(Buffer.byteLength(data)<=16384?data:JSON.stringify({id,error:'结果超过 16 KB，请缩小查询范围'})+'\n');
  }
  function handle(line:Buffer){
    let id='';
    try{
      const a=JSON.parse(line.toString());
      if(admin&&a.host==='modules'&&modules&&Array.isArray(a.value)){modules=a.value;queue.clear();return}
      guard(typeof a.id==='string'&&/^[a-zA-Z0-9-]{1,64}$/.test(a.id));
      id=a.id;
      if(admin&&a.method==='sources'&&a.args&&Number.isSafeInteger(a.seq)){
        if((/^quotes/.test(a.args.op)&&!permitted('futu'))||(/^equity/.test(a.args.op)&&!permitted('binance'))){send(id,{seq:a.seq,error:'该行情模块未开通'});return}
        void providers().action(a.args).then(result=>send(id,{seq:a.seq,result}),()=>send(id,{seq:a.seq,error:'请核对数据源状态和授权'}));return
      }
      if(admin){
        guard(Object.keys(a).length===2&&['thsStatus','thsPrompt','thsRemove','thsCheck'].includes(a.method));
        if(!permitted('cn_stock')){send(id,{error:'该行情模块未开通'});return}
        void control(a.method).then(result=>send(id,{result}),()=>send(id,{error:'同花顺操作未完成'}));
        return;
      }
      if(a.method==='source_status'&&Object.keys(a.args).length===0){
        void ready.then(()=>{subscribed=true;const result=dataState();lastSources=JSON.stringify(result);send(id,{result})});return
      }
      if(a.method==='cancel'&&Object.keys(a).length===2){queue.cancel(id);return}
      guard(Object.keys(a).length===3);
      if((/^cn_/.test(a.method)&&!permitted('cn_stock'))||(/^sec_/.test(a.method)&&!permitted('futu'))){send(id,{error:'该行情模块未开通'});return}
      if(moreTools.includes(a.method)){
        queue.add(id,()=>providers().query(a.method,a.args),reply=>send(id,reply),24000);return
      }
      validate(a.method,a.args);
      queue.add(id,async signal=>{await ready;return service.query(a.method,a.args,signal)},reply=>send(id,reply),a.method==='cn_screen'?60000:20000);
    }catch(e){send(id,{error:e instanceof Fault?e.message:e instanceof Error&&e.message.startsWith('并发')?e.message:'不支持的同花顺查询'})}
  }
  input.on('data',(b:Buffer)=>{
    const chunk=Buffer.concat([pending,b]);let start=0;
    for(let i=0;i<chunk.length;i++){
      if(chunk[i]===10){if(!drop)handle(chunk.subarray(start,i));drop=false;start=i+1}
      else if(!drop&&i-start>=16383){drop=true;send('',{error:'请求超过 16 KB'})}
    }
    pending=drop?Buffer.alloc(0):chunk.subarray(start);
  });
}
let last='',lastSources='',subscribed=false;
setInterval(()=>{
  const info=subscribed?dataState():null,signature=JSON.stringify(info);
  if(subscribed&&lastSources!==signature&&outgoing.writableLength<16384){
    outgoing.write(JSON.stringify({event:'source-state',result:info})+'\n');lastSources=signature
  }
  const current=JSON.stringify(service.status());
  if(last!==current){last=current;process.stdout.write(JSON.stringify({result:service.status()})+'\n')}
},300).unref();
// Private quote lane for the alert engine. No admin API or raw upstream response.
if(process.env.MONEYAGENT_QUOTES==='1'){
  for(const fd of [9,10])guard(fstatSync(fd).isFIFO());
  const read=new Socket({fd:9,readable:true,writable:false}),reply=new Socket({fd:10,writable:true,readable:false});
  const emit=(v:unknown)=>{if(reply.writableLength<32768)reply.write(JSON.stringify(v)+'\n')};
  createInterface({input:read}).on('line',async line=>{
    let id='';
    try{
      guard(line.length<180);
      const candidate=JSON.parse(line);
      guard(permitted(/^(HK|US)\./.test(candidate.code)?'futu':'cn_stock'));
      if(/^[a-f0-9-]{36}$/.test(candidate.id)&&/^(HK|US)\./.test(candidate.code)){
        id=candidate.id;
        if(candidate.kind==='planDays'){
          guard(Object.keys(candidate).length===3)
          const days=await providers().planDays(candidate.code)
          guard(permitted('futu')&&days.length===1096)
          emit({id,days});return
        }
        guard(Object.keys(candidate).length===2)
        const market=candidate.code.startsWith('HK.')?'hk':'us';
        const day:any=await providers().session(market);
        if(day?.session!=='交易中'){
          guard(day?.session);
          emit({id,status:'休市',source:'富途',at:Date.now(),size:2});return
        }
        const r:any=await providers().query('sec_quote',{codes:[candidate.code]});
        const row=r.items?.[0];guard(row?.price>0);
        emit({id,mark:String(row.price),at:Date.now(),source:'富途',size:2,status:row.suspended?'停牌':'正常',change24hPct:row.changePct});return
      }
      const a=JSON.parse(line);
      guard(Object.keys(a).length===2&&/^[a-f0-9-]{36}$/.test(a.id)&&/^\d{6}\.(SH|SZ|BJ)$/.test(a.code));
      id=a.id;await ready;
      const r:any=await service.query('cn_quote',{codes:[a.code]},AbortSignal.timeout(6000));
      const x=r.items.find((v:any)=>v.code===a.code);
      guard(Number.isFinite(x.price)&&x.price>0);
      emit({id,mark:String(x.price),at:Date.parse(r.fetchedAt),source:'同花顺',size:2,
        status:r.session!=='交易中'?'休市':x.note?'可能停牌':'正常',change24hPct:x.changePct,
        exRight:!x.previous||Math.abs((x.price/x.previous-1)*100-x.changePct)>.05,delayMs:null})
    }catch{emit({id,error:true})}
  });
}
lines(process.stdin,process.stdout,true);lines(incoming,outgoing);
