import {Equity} from '../packages/core/src/data/equity.js';
import {Tracker,htTools} from '../packages/core/src/data/tracker.js';
import {OpenD} from '../packages/core/src/data/opend.js';
import {Securities,secTools} from '../packages/core/src/data/securities.js';
import {credential,native} from './provider-native.js';
import {ensure} from '../packages/core/src/market/metrics.js';
import {DatabaseSync} from 'node:sqlite';
import {realpathSync,existsSync,openSync,closeSync,constants,lstatSync} from 'node:fs';
import {join} from 'node:path';
type Row=Record<string,any>;
export const moreTools=[...htTools,...secTools];
export function stateFile(base:string,section:string){
 ensure(realpathSync(base)===base,'目录异常');
 const file=join(base,section+'.sqlite');
 if(!existsSync(file))closeSync(openSync(file,constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW|constants.O_WRONLY,0o600));
 for(const p of [file,file+'-journal',file+'-wal',file+'-shm'])if(existsSync(p)){
   const s=lstatSync(p);ensure(s.isFile()&&s.nlink===1&&s.uid===process.getuid!()&&!(s.mode&0o077),'偏好文件异常')
 }
 const db=new DatabaseSync(file);
 db.exec('PRAGMA trusted_schema=OFF;CREATE TABLE IF NOT EXISTS prefs(name TEXT PRIMARY KEY,value TEXT)');
 return {put:(k:string,v:any)=>db.prepare('INSERT OR REPLACE INTO prefs VALUES(?,?)').run(k,JSON.stringify(v)),
  get:(k:string)=>JSON.parse(String(db.prepare('SELECT value FROM prefs WHERE name=?').get(k)?.value??'null'))}
}
export class Providers{
 private opend=new OpenD('quotes');
 private sec=new Securities(this.opend);
 private tracker:Tracker;
 private prefs:ReturnType<typeof stateFile>;
 private busy=false;
 private state='未连接';
 private epoch=0;
 private quotes=new Equity(()=>this.synthetic?Promise.resolve(undefined):credential('binance-equity','read'));
 private revision=0;
 constructor(root:string,private synthetic:boolean){
  this.prefs=stateFile(root,'sources');
  if(this.prefs.get('ht'))this.state='已保存';
  this.tracker=new Tracker(root,()=>synthetic?Promise.resolve(undefined):credential('hypertracker','read'));
  if(!synthetic){void this.reconnect();setInterval(()=>void this.reconnect(),30000).unref()}
 }
 connectivity(futu:boolean){
   return {
    ht:{connected:!!this.prefs.get('ht'),reason:this.state,checked:null},
    futu:{connected:futu&&!!this.prefs.get('port'),reason:this.opend.connected?'已连接':'OpenD 未连接',checked:null}
   }
 }
 private async reconnect(){
  const port=this.prefs.get('port');
  if(this.busy||!port||this.opend.connected||this.synthetic)return;
  this.busy=true;
  try{await this.opend.open('127.0.0.1',port)}catch{}finally{this.busy=false}
 }
 planDays(code:string){return this.sec.planDays(code)}
 private sessions=new Map<string,{until:number,value:Promise<Row>}>();
 async session(market:string){
   const hit=this.sessions.get(market);
   if(hit&&hit.until>Date.now())return hit.value;
   const value=this.sec.query('sec_market',{market}).then((r:any)=>r.items[0]);
   this.sessions.set(market,{value,until:Date.now()+8000});
   return value
 }
 async query(tool:string,args:Row){
  try{
   if(tool==='sec_quote'&&args.source==='binance'){
    if(this.synthetic||!this.prefs.get('bnEquity'))return {source:'binance',error:'请在客户端连接币安股票报价'};
    try{return await this.quotes.quote(args)}catch{return {source:'binance',error:'未取得买卖价，请检查币安股票报价授权和代码'}}
   }
   if(tool==='sec_quote'&&args.source!==undefined&&args.source!=='futu')return {error:'不支持的证券行情来源'};
   if(secTools.includes(tool))return await this.sec.query(tool,args);
   const result=await this.tracker.query(tool,args);
   this.state='已连接';return result
  }catch(e){
   const reason=(e as Error).message;
   const error=/^[\u4e00-\u9fff][\u4e00-\u9fffa-zA-Z 0-9，、。]+$/.test(reason)&&!reason.includes('地址格式不正确')?reason:'数据未取得，请检查连接、权限和用量';
   if(htTools.includes(tool)&&/认证|拒绝/.test(error))this.state='请检查授权';
   return {source:secTools.includes(tool)?'富途':'HyperTracker',asOf:new Date().toISOString(),error}
  }
 }
 async action(a:Row){
   if(a.op!=='status')ensure(!this.synthetic,'隔离环境不连接真实服务');
   if(a.op==='htPlan'){this.tracker.setPlan(a.plan)}else if(a.op==='quotesConnect'){
     ensure(Number.isInteger(a.port)&&a.port>=1024&&a.port<=65535,'请检查端口');
     this.opend.close();this.prefs.put('port',a.port);await this.reconnect();this.sessions.clear();
   }else if(a.op==='quotesOff'){this.prefs.put('port',null);this.opend.close()}
   else if(a.op==='equityPrompt'){
     const revision=++this.revision;
     await native('binance-equity','prompt',undefined,async candidate=>{
       if(!await this.quotes.verify(candidate)||revision!==this.revision)return false;
       if(await credential('binance-equity','save',candidate)!=='ok')return false;
       this.quotes.clear();this.prefs.put('bnEquity',true);return true
     })
   }else if(a.op==='equityRemove'){
     if(await native('binance-equity','confirm')==='confirmed'){
       ++this.revision;ensure(await credential('binance-equity','remove')==='ok','断开失败');
       this.quotes.clear();this.prefs.put('bnEquity',false)
     }
   }else if(a.op==='htPrompt'){
    const epoch=++this.epoch;
    await native('hypertracker','prompt',undefined,async token=>{
      {
       // Share the durable request budget even when validating a replacement.
       const backup=this.tracker;
       const ok=await backup.validateCandidate(token);
       if(ok&&epoch===this.epoch&&await credential('hypertracker','save',token)==='ok'){
          this.tracker.clear();this.state='已连接';this.prefs.put('ht',true);return true
       }
       return false
      }
    })
   }else if(a.op==='htRemove'){
    if(await native('hypertracker','confirm')==='confirmed'){
     ++this.epoch;ensure(await credential('hypertracker','remove')==='ok','断开失败');this.tracker.clear();this.state='未连接';this.prefs.put('ht',false)
    }
   }else ensure(a.op==='status','操作不支持');
   return {equity:this.prefs.get('bnEquity')?'已保存':'未连接',ht:this.state,usage:this.tracker.usage(),warn:a.op==='htUsage'&&this.tracker.takeWarning(),quote:this.opend.connected?'已连接，延迟未核实':this.prefs.get('port')?'正在重连':'未连接'}
 }
}
