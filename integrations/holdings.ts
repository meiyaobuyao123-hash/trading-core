import {randomUUID} from 'node:crypto';
import {fundLock} from './fund-lock.js';
import {Funds} from '../packages/core/src/data/fund.js';
import {OpenD} from '../packages/core/src/data/opend.js';
import {ensure} from '../packages/core/src/market/metrics.js';
import {stateFile} from './providers.js';
import {credential,native} from './provider-native.js';
type Row=Record<string,any>;
export class Holdings{
 private source=new OpenD('assets');
 private prefs:ReturnType<typeof stateFile>;
 private options:Row[]=[];
 private assets:Row={items:[]};
 private funds:Funds;
 private fundState:Row={items:[],state:'未连接'};
 private refreshing=false;
 private opened=0;
 private generation=0;
 private dismiss?:()=>void;
 constructor(private base:string){
   this.prefs=stateFile(base,'external-holdings');
   const id=this.prefs.get('device')??randomUUID();
   this.prefs.put('device',id);
   this.funds=new Funds((op,value)=>credential('fund',op,value),id);
   this.fundState.state=this.prefs.get('fund')?'正在更新':'未连接';
   setInterval(()=>void this.refresh(),30000).unref();void this.refresh()
 }
 private async refresh(){
   if(this.refreshing)return;
   this.refreshing=true;
   const g=this.generation;
   try{
     const cfg=this.prefs.get('opend');
     if(cfg){
       try{
         if(!this.source.connected)await this.source.open('127.0.0.1',cfg.port);
         const items=[];
         for(const key of cfg.selected)items.push({...await this.source.view(key),ref:key});
         if(g===this.generation)this.assets={items,state:'已连接',at:new Date().toISOString()}
       }catch{
         if(g===this.generation)this.assets={...this.assets,state:'数据已过期，正在重新连接',stale:true}
       }
     }
     if(this.prefs.get('fund')){
       const r=await fundLock(this.base,()=>this.funds.view());
       if(g===this.generation)this.fundState=r
     }
   }finally{this.refreshing=false}
 }
 private clear(){
   this.funds.cancel();this.dismiss?.();this.dismiss=undefined
 }
 async action(a:Row){
   switch(a.op){
   case 'inspect':{
     ensure(!this.prefs.get('opend'),'请先断开原有连接');
     this.options=[];this.opened=0;
     try{this.options=await this.source.open('127.0.0.1',a.port)}
     catch(e){return {error:(e as Error).message.includes('还没登录')?'OpenD 还没登录':'连不上 OpenD'}}
     this.opened=a.port;return {options:this.options}
   }
   case 'save':
     ensure(this.opened===a.port&&this.source.connected&&Array.isArray(a.selected)&&a.selected.length>0&&a.selected.length<=8&&
       new Set(a.selected).size===a.selected.length&&a.selected.every((k:string)=>this.options.some(x=>x.ref===k)),'请先选择账户');
     this.prefs.put('opend',{port:this.opened,selected:a.selected});
     this.options=[];this.opened=0;this.generation++;
     this.assets={items:[],state:'正在更新'};void this.refresh();break;
   case 'cancelInspect':if(!this.prefs.get('opend')){this.source.close();this.opened=0;this.options=[]}break;
   case 'opendOff':this.source.close();this.prefs.put('opend',null);this.assets={items:[]};this.generation++;break;
   case 'scan':{
     this.clear();
     const code=await this.funds.start(),id=++this.generation;
     const close=await native('fund','qr',JSON.stringify(code),undefined,()=>{if(id===this.generation&&this.dismiss)this.clear()});
     ensure(typeof close==='function','无法显示二维码');
     this.dismiss=close;return {expires:code.expires}
   }
   case 'poll':{
     const state=await this.funds.poll();
     if(state==='等待核对保存'){this.dismiss?.();this.dismiss=undefined}
     return {state}
   }
   case 'cancelScan':this.clear();break;
   case 'accept':await fundLock(this.base,()=>this.funds.confirm());this.generation++;this.prefs.put('fund',true);void this.refresh();break;
   case 'fundCard':
     if(!this.prefs.get('fund'))return {reason:'尚未连接基金服务'}
     try{return await fundLock(this.base,()=>this.funds.card(a.code,a.buy))}catch{return {reason:'未取得基金资料，请检查连接和扫码权限'}}
   case 'fundOff':
     if(await native('fund','confirm')==='confirmed'){
       this.clear();this.generation++;await fundLock(this.base,()=>this.funds.disconnect());this.prefs.put('fund',false);
       this.fundState={items:[],state:'未连接'}
     }
     break;
   case 'refresh':void this.refresh();break;
   case 'view':break;
   default:throw Error('操作无效')
   }
   return {opend:{...this.assets,items:this.assets.items,configured:!!this.prefs.get('opend')},fund:this.fundState}
 }
}
