import {Holdings} from './holdings.js';
import {terminatePanels} from './provider-native.js';
import {overview,sharing} from '../packages/core/src/overview.js';
import {stateFile} from './providers.js';
let gate:ReturnType<typeof stateFile>|undefined;
let epoch=0;
async function source(input:any){
 if(!['privacy','share','summary','shareOne','availability'].includes(input?.op))return (holdings??=new Holdings(data)).action(input);
 const prefs=(gate??=stateFile(path.join(data,'trading'),'overview'));
 const permission=()=>sharing(prefs.get('shared'));
 const flags=()=>prefs.get('accountFlags')??{};
 if(input.op==='privacy')return {...permission(),accounts:flags(),explicitOff:prefs.get('shared')?.enabled===false};
 if(input.op==='shareOne'){
   if(input.approved!==true||typeof input.enabled!=='boolean'||!/^([a-f0-9-]{36}|ft-[a-f0-9]{24}|fund)$/.test(input.id))throw Error();
   const rules=flags(); rules[input.id]=input.enabled;
   epoch++;prefs.put('accountFlags',rules);
   return {...permission(),accounts:rules};
 }
 if(input.op==='share'){
   if(typeof input.enabled!=='boolean'||typeof input.securities!=='boolean'||input.approved!==true)throw Error();
   epoch++;
   prefs.put('shared',sharing(input));
   const rules=flags();
   for(const id of Object.keys(rules))if(!input.enabled||(!input.securities&&(id.startsWith('ft-')||id==='fund')))rules[id]=false;
   prefs.put('accountFlags',rules);
   return permission();
 }
 const granted=permission(),revision=epoch;
 const rules=flags();
 const allowed=(id:string,legacy:boolean)=>Object.hasOwn(rules,id)?rules[id]===true:legacy;
 const unavailable={state:'没有打开',connected:false};
 if(!granted.enabled&&!Object.values(rules).includes(true))return unavailable;
 const view=await service.view();
 const connections=view.connections.filter(c=>allowed(c.id,granted.enabled));
 const sec=granted.securities||Object.keys(rules).some(k=>(k==='fund'||k.startsWith('ft-'))&&rules[k]===true);
 const extra=sec?await (holdings??=new Holdings(data)).action({op:'view'}):undefined;
 const ft=extra?.opend?.items?.filter((a:any)=>a.ref&&allowed('ft-'+a.ref,granted.securities))??[];
 const fund=extra?.fund?.state&&extra.fund.state!=='未连接'&&allowed('fund',granted.securities);
 const any=!!(connections.length||ft.length||fund);
 if(epoch!==revision||!any)return unavailable;
 if(input.op==='availability')return {connected:true};
 const projected={...view,connections,snapshots:view.snapshots.filter(s=>connections.some(c=>c.id===s.connectionId))};
 const selected={opend:{...extra?.opend,items:ft},fund:fund?extra?.fund:undefined};
 return overview({enabled:true,securities:!!(ft.length||fund)},input.section,projected,selected);
}
let holdings:Holdings|undefined;
import { createInterface } from 'node:readline';
import path from 'node:path';
import { FileRepository, NativeCredentials, Adapter, TradingService, respond } from '../packages/core/src/index.js';
const [data, bundle, helper] = process.argv.slice(2);
const localTrial=bundle==='com.wenruiwei.tradingagent.deepseek.licensetest';
if (!data || !path.isAbsolute(data) || !helper || !path.isAbsolute(helper)
  || !localTrial&&!['com.wenruiwei.tradingagent.claude', 'com.wenruiwei.tradingagent.deepseek'].includes(bundle)) process.exit(2);
const service = new TradingService(new FileRepository(path.join(data, 'trading')), localTrial?{
    async collect(){return null},async get(){return undefined},
    async put(){throw Error('体验版不可用')},async remove(){throw Error('体验版不可用')},stop(){}
  }:new NativeCredentials(helper, bundle),
  (input, id, secret) => {if(localTrial)throw Error('体验版不可用');return new Adapter(input, id, secret)});
let stopping = false;
const stop = async () => { if (stopping) return; stopping = true;terminatePanels(); await service.stop(); process.exit(0); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);
process.on('uncaughtException', stop); process.on('unhandledRejection', stop);
process.stdin.on('end', stop);
const parent = process.ppid; const watch = setInterval(() => { if (process.ppid !== parent) void stop(); }, 1000); watch.unref();
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on('line', line => {
  if (line.length > 16_384 || stopping) return;
  let request: any; try { request = JSON.parse(line); } catch { return; }
  if(localTrial&&!['view','appearance'].includes(request?.method)){
    process.stdout.write(JSON.stringify({id:request?.id,error:{message:'隔离自动测试不接入账户'}})+'\n');return
  }
  if(request?.method==='externalHoldings'&&bundle==='com.wenruiwei.tradingagent.deepseek'&&/^[a-f0-9-]{36}$/.test(request.id)){
    const id=request.id;
    void Promise.resolve().then(()=> source(request.args?.[0])).then(
      result=>process.stdout.write(JSON.stringify({id,result})+'\n'),
      ()=>process.stdout.write(JSON.stringify({id,error:{message:'未完成，请检查 OpenD 登录状态或重新扫码'}})+'\n'));
    return
  }
  void respond(service, request).then(response => { if (!stopping) process.stdout.write(JSON.stringify(response) + '\n'); });
});
