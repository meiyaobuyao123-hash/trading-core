import {randomUUID,randomBytes,createHash,createHmac} from 'node:crypto';
import {ensure} from '../market/metrics.js';
type Row=Record<string,any>;
type Store=(op:'read'|'save'|'remove',payload?:string)=>Promise<string|undefined>;
const base='https://trade.5ifund.com';
const scan='/openapi/gateway/v2/credential/scan-login/';
const holding='/openapi/holdposition/v2/ai/list';
const work='/openapi/gateway/v2/token/work';
const allowed=[scan+'session',scan+'polling-status',scan+'exchange',work,holding];
const digest=(s:string)=>createHash('sha256').update(s).digest();
export class Funds{
 private gen=0;
 private pending?:Row;
 private stopped=false;
 private stale?:Row;
 constructor(private store:Store,private device:string,private send:typeof fetch=fetch,private now:()=>number=Date.now){}
 private async post(path:string,body:Row,auth?:string){
   ensure(!this.stopped&&allowed.includes(path),'不接受该接口');
   const headers:Record<string,string>={'Content-Type':'application/json'};
   if(auth)headers.Authorization='Bearer '+auth;
   const res=await this.send(base+path,{method:'POST',headers,body:JSON.stringify(body),signal:AbortSignal.timeout(10000),redirect:'error',credentials:'omit'});
   if(res.status===403||res.status===451){this.stopped=true;throw Error('暂时不能访问基金服务')}
   if(res.status===401)throw Error('需要重新扫码');
   ensure(res.ok,'暂时连不上基金服务');
   const row:any=await res.json();
   if(path===holding){
     ensure((row.status_code==='0000'||row.error?.id===0||row.ok===true)&&Array.isArray(row.data?.fundPositonCombinedList),'未拿到完整持仓');
     return row.data
   }
   ensure(row.code===0&&typeof row.data==='object'&&row.data,'授权未完成');
   return row.data;
 }
 async start(){
   const gen=++this.gen;
   this.pending=undefined;
   const verifier=randomBytes(48).toString('base64url');
   const v=await this.post(scan+'session',{deviceInfo:this.device,deviceName:'MoneyAgent',clientVersion:'0.3.0',codeChallenge:digest(verifier).toString('base64url'),codeChallengeMethod:'S256'});
   ensure(this.gen===gen&&/^[a-z0-9_-]{6,128}$/i.test(v.sessionId)&&v.sdkPollToken&&v.expiresIn>0,'请换一个二维码');
   const expires=this.now()+Math.min(300,v.expiresIn)*1000;
   this.pending={gen,sessionId:v.sessionId,sdkPollToken:v.sdkPollToken,expires,verifier,next:0,wait:Math.max(2000,(v.pollIntervalSeconds||2)*1000)};
   return {expires,url:base+'/accountDomain/ifundskillsscanauth.html?sessionId='+encodeURIComponent(v.sessionId)}
 }
 async poll(){
   const p=this.pending;ensure(p&&p.expires>this.now()&&p.gen===this.gen,'二维码已过期');
   if(p.next>this.now())return '等待扫码';
   p.next=this.now()+p.wait;
   const r=await this.post(scan+'polling-status',{sessionId:p.sessionId,sdkPollToken:p.sdkPollToken});
   if(['CREATED','SCANNED'].includes(r.status))return r.status==='SCANNED'?'请在手机上确认':'等待扫码';
   ensure(r.status==='APPROVED'&&r.authorizationCode&&this.pending===p&&this.gen===p.gen,'请换一个二维码');
   this.pending=undefined;
   const v=await this.post(scan+'exchange',{authorizationCode:r.authorizationCode,codeVerifier:p.verifier});
   const {accessKey,secretKey,refreshToken,deviceHash}=v;
   ensure(p.gen===this.gen&&[accessKey,secretKey,refreshToken,deviceHash].every(s=>typeof s==='string'&&s),'请重新扫码');
   this.pending={gen:p.gen,expires:this.now()+120000,value:{accessKey,secretKey,refreshToken,deviceHash}};
   return '等待核对保存'
 }
 async confirm(){
   const p=this.pending;ensure(p?.value&&p.gen===this.gen&&this.now()<p.expires,'请先扫码并确认');
   this.pending=undefined;
   ensure(await this.store('save',JSON.stringify(p!.value))==='ok','保存失败，请重新扫码')
 }
 cancel(){this.pending=undefined;this.gen++}
 async disconnect(){this.cancel();this.stale=undefined;ensure(await this.store('remove')==='ok','未断开，请重试')}
 private async obtainReadTicket(c:Row,gen:number){
   const timestamp=this.now(),nonce=randomUUID().replaceAll('-',''),accessKey=c.accessKey;
   const signature=createHmac('sha256',digest(c.secretKey).toString('hex')).update([accessKey,timestamp,nonce].join('|')).digest('hex');
   const r=await this.post(work,{accessKey,timestamp,nonce,signature,refreshToken:c.refreshToken,version:'0.3.0',deviceInfo:this.device,deviceHash:c.deviceHash});
   ensure(r.workToken&&gen===this.gen,'需要重新扫码');
   if(r.newRefreshToken){c.refreshToken=r.newRefreshToken;ensure(await this.store('save',JSON.stringify(c))==='ok','需要重新扫码')}
   return r.workToken
 }
 async view():Promise<Row>{
   const gen=this.gen;
   try{
    const raw=await this.store('read');if(!raw)return {state:'未连接',items:[]};
    const c=JSON.parse(raw);
    let auth=await this.obtainReadTicket(c,gen),refreshed=false;
    const map=new Map<string,Row>();
    let missed=0;
    for(let i=1;i<=7;i++){
     ensure(this.gen===gen,'已断开');
     const fetch=()=>this.post(holding,{shareCategory:'0'+i},auth);
     const data=await fetch().catch(async e=>{
       if(e.message==='需要重新扫码'&&!refreshed){refreshed=true;auth=await this.obtainReadTicket(c,gen);return fetch()}
       throw e
     });
     for(const v of data.fundPositonCombinedList){
       if(!/^\d{6}$/.test(v.fundCode)||!Number.isFinite(Number(v.totalAmount))){missed++;continue}
       const combined=['1','Y','true','True'].includes(String(v.combineFlag)),prev=map.get(v.fundCode);
       if(prev&&(prev.combined&&!combined||prev.combined===combined&&prev.value>=Number(v.totalAmount)))continue;
       map.set(v.fundCode,{symbol:v.fundCode,name:String(v.fundName??'').replace(/[^\p{L}\p{N} .-]/gu,'').slice(0,50),value:Number(v.totalAmount),
         daily:v.dayIncome==null?null:Number(v.dayIncome),navDate:String(v.netDate??'').replace(/[^0-9-]/g,'').slice(0,10),pnl:v.holdIncome==null?null:Number(v.holdIncome),qty:Number(v.holdVol)||'待确认',currency:'CNY',combined});
     }
    }
    ensure(this.gen===gen,'已断开');
    return this.stale={state:missed?'数据不完整':'已连接',items:[...map.values()],at:new Date(this.now()).toISOString(),missed}
   }catch(e){
    return {...(this.stale??{items:[]}),stale:true,state:(e as Error).message==='需要重新扫码'?'需要重新扫码':'获取持仓失败'}
   }
 }
}
