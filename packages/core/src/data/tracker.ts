import {DatabaseSync} from 'node:sqlite';
import {existsSync,lstatSync,realpathSync,openSync,closeSync,constants} from 'node:fs';
import {join} from 'node:path';
import {ensure} from '../market/metrics.js';
type Row=Record<string,any>;
const api='https://ht-api.coinmarketman.com/api/external/';
const word=/^[A-Za-z0-9_\-]{1,20}$/;
const select=(v:Row,keys:string)=>{
 const out:Row={};ensure(!!v&&typeof v==='object','字段不符');
 for(const k of keys.split(' ')){
   const val=v[k];
   if(typeof val==='number'&&Number.isFinite(val)||typeof val==='boolean')out[k]=val;
   if(typeof val==='string'&&val.length<=100&&!/[<>\x00-\x1f\u202a-\u202e]/.test(val)&&!/0x[0-9a-f]{40}|https?:|sk-/i.test(val))out[k]=val;
 }
 ensure(Object.keys(out).length>0,'字段不符');
 return out
};
export const htTools=['ht_cohort_now','ht_cohort_history','ht_coin_positions','ht_wallet'];
function time(s:string|undefined,d:number){
 if(s===undefined)return d;
 ensure(typeof s==='string'&&/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(s),'检查日期格式');
 const ms=Date.parse(s.replace(' ','T'));
 ensure(Number.isFinite(ms),'日期无效');return ms;
}
const plans={Free:100,Pulse:50000,Surge:150000,Flow:400000,Stream:2000000}
type Plan=keyof typeof plans
export class Tracker{
 readonly db:DatabaseSync;
 private cache=new Map<string,{until:number,value:Row}>();
 private pending=new Map<string,Promise<Row>>();
 private stopped=false;
 private generation=0;
 constructor(base:string,private key:()=>Promise<string|undefined>,private send:typeof fetch=fetch,private now:()=>number=Date.now){
  let path=':memory:';
  if(base!==path){
    ensure(base===realpathSync(base),'数据目录异常');
    path=join(base,'tracker-usage.sqlite');
    if(!existsSync(path))closeSync(openSync(path,constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW|constants.O_WRONLY,0o600));
    for(const f of [path,path+'-journal',path+'-wal',path+'-shm'])if(existsSync(f)){
     const st=lstatSync(f);ensure(st.isFile()&&st.nlink===1&&st.uid===process.getuid!()&&!(st.mode&0o077),'预算文件异常')
    }
  }
  this.db=new DatabaseSync(path);
  this.db.exec('PRAGMA trusted_schema=OFF;CREATE TABLE IF NOT EXISTS spent(at INTEGER); CREATE INDEX IF NOT EXISTS recent ON spent(at); CREATE TABLE IF NOT EXISTS wait(until INTEGER); CREATE TABLE IF NOT EXISTS tracker_budget(id INTEGER PRIMARY KEY,plan TEXT); CREATE TABLE IF NOT EXISTS tracker_warning(period TEXT PRIMARY KEY)');
 }
 clear(){this.cache.clear();this.pending.clear();this.generation++}
 setPlan(plan:string){
  ensure(Object.hasOwn(plans,plan),'不支持的套餐');
  this.db.prepare('INSERT OR REPLACE INTO tracker_budget VALUES(1,?)').run(plan)
 }
 usage(){
  const now=this.now(),cut=Date.parse(new Date(now).toISOString().slice(0,7)+'-01T00:00:00Z');
  const count=(x:number)=>Number(this.db.prepare('SELECT COUNT(*) AS n FROM spent WHERE at>=?').get(x)!.n);
  const plan=String(this.db.prepare('SELECT plan FROM tracker_budget WHERE id=1').get()?.plan??'Free') as Plan
  const day=Math.floor(now/86400000)*86400000
  const used=count(plan==='Free'?day:cut),limit=plans[plan],period=plan+'-'+(plan==='Free'?day:cut)
  const warn=used>=limit*.8&&this.db.prepare('SELECT 1 FROM tracker_warning WHERE period=?').get(period)==null
  return {plan,period,used,limit,warn,minute:count(now-60000),month:count(cut),until:Number(this.db.prepare('SELECT max(until) AS u FROM wait').get()!.u??0)}
 }
 takeWarning(){
   const u=this.usage()
   return u.warn&&this.db.prepare('INSERT OR IGNORE INTO tracker_warning VALUES(?)').run(u.period).changes===1
 }
 private reserve(){
  this.db.exec('BEGIN IMMEDIATE');
  try{
   const {minute,used,limit,until}=this.usage();
   ensure(this.now()>=until&&minute<40&&used<limit,'用量已达上限，稍后再试');
   this.db.prepare('INSERT INTO spent VALUES(?)').run(this.now());
   this.db.exec('COMMIT');
  }catch(e){this.db.exec('ROLLBACK');throw e}
 }
 async validateCandidate(value:string){
   this.clear();
   const rows=await this.get('segments',{},0,value);
   const groups=rows.items??rows.segments??rows;
   if(!Array.isArray(groups))return false;
   const first=groups.find(x=>Number.isInteger(x?.id)&&x.id>0&&x.id<=16);
   if(!first)return false;
   const {openPerpsSummary:s}=await this.get('segments/'+first.id+'/summary',{positionAge:'all'},0,value);
   return !!s&&['totalLong','totalShort','countOpenPositions','countTradersInPositions'].some(k=>
     (typeof s[k]==='number'||typeof s[k]==='string'&&s[k].trim()!=='')&&Number.isFinite(+s[k])&&+s[k]>=0);
 }
 private async get(route:string,params:Row={},ttl=20000,candidate?:string){
  const url=new URL(route,api);
  ensure(url.href.startsWith(api)&&!this.stopped,'服务已停止，请检查授权');
  for(const [k,v] of Object.entries(params))url.searchParams.set(k,String(v));
  const id=(candidate?'check/':'')+url.href,gen=this.generation;
  if(this.cache.get(id)?.until!>this.now())return this.cache.get(id)!.value;
  if(this.pending.has(id))return this.pending.get(id)!;
  const work=async()=>{
   const token=candidate??await this.key();ensure(token&&gen===this.generation,'请在客户端设置中连接 HyperTracker');
   this.reserve();
   let r:Response;
   try{r=await this.send(url.href,{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(12000),redirect:'error',credentials:'omit'})}catch{throw Error('HyperTracker 连接中断，请检查网络')}
   if(r.status===403||r.status===451){this.stopped=true;throw Error('服务拒绝访问，已停止该来源')}
   if(r.status===401)throw Error('认证未通过，请在设置中核对');
   const body=await r.text().catch(()=>'');
   if(r.status===429||body.includes('rate_limit_exceeded')){
     const stamp=Date.parse(r.headers.get('retry-after')??'');
     let delay=0;
     try{delay=Number(JSON.parse(body).retry_after)||0}catch{}
     const until=Math.max(this.now()+Math.max(60,delay,Number(r.headers.get('retry-after'))||0)*1000,stamp||0,(Number(r.headers.get('x-ratelimit-reset'))||0)*1000);
     this.db.prepare('INSERT INTO wait VALUES(?)').run(until);throw Error('访问过快，请等待额度恢复')
   }
   ensure(r.ok&&body.length<2000000&&!body.includes(token)&&gen===this.generation,'服务暂不可用');
   let v:Row;try{v=JSON.parse(body)}catch{throw Error('数据格式有变化')}
   if(ttl>0){
     if(this.cache.size>=40)this.cache.delete(this.cache.keys().next().value!);
     this.cache.set(id,{until:this.now()+ttl,value:v.data??v});
   }
   return v.data??v
  };
  const p=work().finally(()=>this.pending.delete(id));this.pending.set(id,p);return p;
 }
 async query(name:string,a:Row){
  ensure(htTools.includes(name)&&a&&typeof a==='object','工具无效');
  const fetched=this.now(),now=Math.floor(fetched/60000)*60000,age=a.positionAge??'all';
  ensure(['all','24h','7d','30d'].includes(age),'仓位时间无效');
  const out:Row={source:'Powered by HyperTracker',asOf:null,fetchedAt:new Date(fetched).toISOString()};
  if(name==='ht_wallet'){
   ensure(/^0x[a-f\d]{40}$/i.test(a.address),'地址格式不正确');
   const row=(await this.get('wallets',{address:a.address,limit:1},0)).items?.[0];
   ensure(row?.address?.toLowerCase()===a.address.toLowerCase(),'没有匹配的钱包');
   out.profile=select(row,'verified perpEquity perpMarginEquity totalEquity perpBias openValue sumUpnl countOpenPerps');
   out.segments=(row.segments??[]).slice(0,16).map((x:Row)=>Number.isInteger(x)?x:select(x,'id name'));
   if(row.closestLiq)out.closestLiq=select(row.closestLiq,'coin progress')
  }else{
   let segment='';
   if(name!=='ht_coin_positions'){
    const ids=name==='ht_cohort_now'?a.cohortIds??[]:[a.cohortId];
    ensure(Array.isArray(ids)&&ids.length<=4&&ids.every(i=>Number.isInteger(i)&&i>=1&&i<=16),'分群编号无效');
    const list=await this.get('segments',{},86400000);
    const groups=list.items??list.segments??list;
    ensure(Array.isArray(groups),'分群目录异常');
    const directory=groups.filter(x=>Number.isInteger(x.id)&&x.id>0&&x.id<=16).map(x=>select(x,'id name'));
    ensure(ids.every(i=>directory.some(x=>x.id===i)),'请先核对分群目录');
    if(!ids.length)out.items=directory;
    else if(name==='ht_cohort_now'){
      out.items=[];
      for(const i of new Set(ids)){
        const r=await this.get('segments/'+i+'/summary',{positionAge:age});
        out.items.push({id:i,...select(r.openPerpsSummary,'perpBias exposureRatio countOpenPositions countTradersInPositions totalLong totalShort')});
      }
    }else segment=String(ids[0]);
   }
   if(name!=='ht_cohort_now'){
    const start=time(a.start,now-86400000),end=time(a.end,now),limit=a.limit??24;
    ensure(start<end&&end<=now&&end-start<=604800000&&Number.isInteger(limit)&&limit>=1&&limit<=96,'最多查 7 天、96 条，请调整时间或数量');
    const coin=name==='ht_coin_positions'||a.scope==='coin';
    ensure(!coin||typeof a.coin==='string'&&word.test(a.coin),'请填写币种');
    const route=coin?'position-metrics/coin/'+a.coin.toUpperCase()+(segment?'/segment/'+segment:''):'segments/'+segment+'/bias-history';
    const r=await this.get(route,{start:new Date(start).toISOString(),end:new Date(end).toISOString(),limit,...(segment?{positionRecencyTimeframe:age}:{})});
    const rows=r.metrics??r.items??r.history??r;
    ensure(Array.isArray(rows),'缺少历史数据');
    out.items=rows.slice(0,limit).map(x=>select(x,'createdAt timestamp coin perpBias exposureRatio positionCount positionCountLong totalPositionValue totalPositionValueLong totalPositionSize totalUnrealizedPnl totalFunding'));
    out.more=!!r.nextCursor||rows.length>limit;
   }
  }
  while(Buffer.byteLength(JSON.stringify(out))>15100&&out.items?.length>1){out.items.pop();out.more=true}
  if(out.items){
   out.count=out.items.length;
   const stamps=out.items.map((x:Row)=>Date.parse(x.createdAt??x.timestamp)).filter((v:number)=>Number.isFinite(v)&&v<=fetched);
   if(stamps.length)out.asOf=new Date(Math.max(...stamps)).toISOString();
  }
  ensure(Buffer.byteLength(JSON.stringify(out))<=15200,'请缩小范围');
  return out
 }
}
