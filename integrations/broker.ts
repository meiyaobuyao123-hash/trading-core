import {Holdings} from './holdings.js';
import {terminatePanels} from './provider-native.js';
import {overview,sharing} from '../packages/core/src/overview.js';
import {stateFile} from './providers.js';
let gate:ReturnType<typeof stateFile>|undefined;
let epoch=0;
async function source(input:any){
 if(!['privacy','share','summary'].includes(input?.op))return (holdings??=new Holdings(data)).action(input);
 const prefs=(gate??=stateFile(path.join(data,'trading'),'overview'));
 const permission=()=>sharing(prefs.get('shared'));
 if(input.op==='privacy')return permission();
 if(input.op==='share'){
   if(typeof input.enabled!=='boolean'||typeof input.securities!=='boolean'||input.approved!==true)throw Error();
   epoch++;
   prefs.put('shared',sharing(input));
   return permission();
 }
 const granted=permission(),revision=epoch;
 if(!granted.enabled)return {state:'没有打开'};
 const extra=granted.securities&&['all','positions'].includes(input.section)?await (holdings??=new Holdings(data)).action({op:'view'}):undefined;
 const view=await service.view();
 if(epoch!==revision)return {state:'没有打开'};
 return overview(granted,input.section,view,extra);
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
    process.stdout.write(JSON.stringify({id:request?.id,error:{message:'授权体验版不接入真实交易所凭据'}})+'\n');return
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
