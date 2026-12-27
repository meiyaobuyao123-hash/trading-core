import {connect,Socket} from 'node:net';
import {createHash} from 'node:crypto';
import pb from '../../../../.build/readonly/codec.cjs';
import {ensure} from '../market/metrics.js';
type Row=Record<string,any>;
const table:Record<number,string>={
 1001:'InitConnect',1002:'GetGlobalState',1003:'Notify',1004:'KeepAlive',
 2001:'Trd_GetAccList',2101:'Trd_GetFunds',2102:'Trd_GetPositionList',2201:'Trd_GetOrderList',
 3103:'Qot_RequestHistoryKL',3104:'Qot_RequestHistoryKLQuota',3202:'Qot_GetStaticInfo',3203:'Qot_GetSecuritySnapshot',
 3219:'Qot_RequestTradeDate',3223:'Qot_GetMarketState',3262:'Qot_GetSearchQuote'
};
export const protocolNumbers=Object.keys(table).map(Number);
const max=8*1024*1024;
function codec(id:number,direction:string){
 ensure(Number.isSafeInteger(id)&&Object.hasOwn(table,id),'未批准的接口');
 return pb.lookupType(table[id]+'.'+direction)
}
export function pack(id:number,seq:number,params:Row,reply=false){
 const type=codec(id,reply?'Response':'Request');
 const row=type.fromObject(reply?{retType:0,s2c:params}:{c2s:params});
 ensure(!type.verify(row),'字段格式不正确');
 const payload=Buffer.from(type.encode(row).finish());
 ensure(payload.length<=max,'单包过长');
 const out=Buffer.alloc(44+payload.length);
 out.write('FT');out.writeUInt32LE(id,2);out.writeUInt32LE(seq,8);out.writeUInt32LE(payload.length,12);
 createHash('sha1').update(payload).digest().copy(out,16);payload.copy(out,44);return out
}
export class Frames{
 private input:Buffer=Buffer.alloc(0);
 constructor(private receive:(id:number,seq:number,v:Row)=>void,private reply=true){}
 accept(bytes:Buffer){
   this.input=Buffer.concat([this.input,bytes]);
   while(this.input.length>=44){
    const b=this.input,n=b.readUInt32LE(12),id=b.readUInt32LE(2);
    ensure(b[0]===70&&b[1]===84&&b.readUInt16LE(6)===0&&n<=max,'帧头错误');
    const type=codec(id,this.reply?'Response':'Request');
    if(this.input.length<44+n)return;
    const body=b.subarray(44,44+n);
    ensure(b.subarray(16,36).equals(createHash('sha1').update(body).digest()),'数据校验失败');
    const v=type.toObject(type.decode(body),{longs:String,arrays:true});
    this.input=b.subarray(44+n);
    this.receive(id,b.readUInt32LE(8),v)
   }
 }
}
type Job={id:number,resolve:(v:Row)=>void,reject:(e:Error)=>void,timer:NodeJS.Timeout};
export class OpenD{
 constructor(private lane:'quotes'|'assets'='assets'){}
 private peer?:Socket;
 private next=0;
 private pending=new Map<number,Job>();
 private heart?:NodeJS.Timeout;
 private throttle=new Map<number,number[]>();
 private ready=false;
 private accounts=new Map<string,Row>();
 get connected(){return this.ready}
 close(){
   clearInterval(this.heart);
   this.ready=false;
   this.accounts.clear();
   const s=this.peer;this.peer=undefined;s?.destroy();
   for(const q of this.pending.values()){clearTimeout(q.timer);q.reject(Error('OpenD 已断开'))}
   this.pending.clear()
 }
 async open(host:string,port:number){
  ensure(host==='127.0.0.1'&&Number.isInteger(port)&&port>1023&&port<=65535,'只支持本机 OpenD');
  this.close();
  const socket=this.peer=connect({host,port,family:4});
  const closed=()=>{if(socket===this.peer)this.close()};
  const recv=new Frames((id,n,v)=>{
   if(id===1003)return;
   const job=this.pending.get(n);
   ensure(job&&job.id===id,'应答编号不匹配');
   this.pending.delete(n);clearTimeout(job.timer);
   if(v.retType===0&&v.s2c)job.resolve(v.s2c);
   else job.reject(Error('OpenD 未返回数据，请检查登录、行情权限和额度'))
  });
  socket.on('error',closed).on('close',closed).on('data',b=>{if(socket===this.peer)try{recv.accept(Buffer.from(b))}catch{closed()}});
  try{
   const hello=await this.call(1001,{clientVer:1,clientID:'MoneyAgent',recvNotify:true,packetEncAlgo:-1,pushProtoFmt:0,programmingLanguage:'TypeScript'});
   ensure(hello.keepAliveInterval>0,'心跳间隔无效');
   this.heart=setInterval(()=>{this.call(1004,{time:Math.floor(Date.now()/1000)}).catch(closed)},Math.min(30000,hello.keepAliveInterval*750));
   const login=await this.call(1002,{userID:'0'});
   ensure(login.qotLogined&&(this.lane==='quotes'||login.trdLogined),'OpenD 还没登录');
   this.ready=true;
   return this.lane==='quotes'?[]:await this.list()
  }catch(e){closed();throw e}
 }
 async call(id:number,params:Row){
  const seq=++this.next;
  ensure(id!==1003,'仅接收通知');
  ensure(id<2000||(this.lane==='assets'?id<3000:id>=3000),'接口不属于这条连接');
  const bytes=pack(id,seq,params);
  ensure(this.peer&&!this.peer.destroyed&&this.pending.size<16,'请先连接 OpenD');
  const now=Date.now(),stamp=(this.throttle.get(id)??[]).filter(t=>now-t<30000);
  ensure(stamp.length<(id===3203?60:10),'请求过快，稍后重试');
  stamp.push(now);this.throttle.set(id,stamp);
  return new Promise<Row>((resolve,reject)=>{
   const timer=setTimeout(()=>this.close(),6000);
   this.pending.set(seq,{id,timer,resolve,reject});
   this.peer!.write(bytes)
  })
 }
 async list(){
  const accounts:Row[]=(await this.call(2001,{userID:'0',needGeneralSecAccount:true})).accList;
  const masked:Row[]=[];
  this.accounts.clear();
  for(const a of accounts){
   ensure(typeof a.accID==='string'&&/^\d{1,20}$/.test(a.accID),'账户编号格式不正确');
   if(![0,1].includes(a.trdEnv))continue;
   for(const m of a.trdMarketAuthList.filter((v:number)=>[1,2].includes(v))){
    const ref=createHash('sha256').update(a.trdEnv+'/'+a.accID+'/'+m).digest('hex').slice(0,24);
    this.accounts.set(ref,{trdEnv:a.trdEnv,accID:a.accID,trdMarket:m});
    masked.push({ref,env:a.trdEnv===0?'test':'live',suffix:a.accID.slice(-4),market:m===1?'HK':'US'});
   }
  }
  return masked
 }
 async view(ref:string){
   const header=this.accounts.get(ref);ensure(header,'账户不可用');
   const fetch=async(id:number)=>{
     const out=await this.call(id,{header,refreshCache:false,...(id===2101?{currency:header.trdMarket}:id===2201?{filterStatusList:[0,1,2,4,5,10,12,13]}:{})});
     ensure(out.header?.accID===header.accID&&out.header.trdMarket===header.trdMarket&&out.header.trdEnv===header.trdEnv,'账户返回不一致');
     return out
   };
   const f=(await fetch(2101)).funds;
   const positions=(await fetch(2102)).positionList.map((p:Row)=>({symbol:p.code,name:p.name,available:p.canSellQty,qty:p.qty,value:p.val,pnl:header.trdEnv===0?null:p.plVal,cost:header.trdEnv===0?null:p.costPrice,price:p.price,currency:p.currency}));
   const orders=(await fetch(2201)).orderList.map((o:Row)=>({symbol:o.code,side:o.trdSide,type:o.orderType,expiry:o.timeInForce,status:o.orderStatus,qty:o.qty,filled:o.fillQty,price:o.price}));
   return {env:header.trdEnv===0?'test':'live',suffix:header.accID.slice(-4),market:header.trdMarket===1?'HK':'US',debt:f.debtCash,balance:f.cash,equity:f.totalAssets,currency:f.currency,positions,orders};
 }
}
