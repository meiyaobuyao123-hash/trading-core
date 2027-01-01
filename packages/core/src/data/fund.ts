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
 cancel(){this.redeem.clear();this.pending=undefined;this.gen++}
 async disconnect(){this.cancel();this.stale=undefined;ensure(await this.store('remove')==='ok','未断开，请重试')}
 async withWork<T>(fn:(work:Buffer,scopes:string[])=>Promise<T>){
   const g=this.gen,raw=await this.store('read')
   ensure(raw&&this.gen===g,'请先在连接页扫码')
   const c=JSON.parse(raw),ticket=await this.obtainReadTicket(c,g)
   const token=Buffer.from(ticket)
   try{return await fn(token,this.scopes.slice())}finally{token.fill(0)}
 }
 private scopes:string[]=[]
 private async obtainReadTicket(c:Row,gen:number){
   const timestamp=this.now(),nonce=randomUUID().replaceAll('-',''),accessKey=c.accessKey;
   const signature=createHmac('sha256',digest(c.secretKey).toString('hex')).update([accessKey,timestamp,nonce].join('|')).digest('hex');
   const r=await this.post(work,{accessKey,timestamp,nonce,signature,refreshToken:c.refreshToken,version:'0.3.0',deviceInfo:this.device,deviceHash:c.deviceHash});
   ensure(r.workToken&&gen===this.gen,'需要重新扫码');
   if(r.newRefreshToken){c.refreshToken=r.newRefreshToken;ensure(await this.store('save',JSON.stringify(c))==='ok','需要重新扫码')}
   const scopes=r.scopes??r.scope??r.permissions
   this.scopes=Array.isArray(scopes)?scopes.filter(x=>typeof x==='string'):typeof scopes==='string'?scopes.split(/[ ,]+/):[]
   return r.workToken
 }
 async card(code:string,buy:boolean):Promise<Row>{
   ensure(typeof code==='string'&&/^\d{6}$/.test(code)&&typeof buy==='boolean'&&!this.stopped,'请核对基金代码和连接')
   const gen=this.gen,raw=await this.store('read')
   if(!raw||gen!==this.gen)return {reason:'未连接，请在设置里扫码'}
   const auth=await this.obtainReadTicket(JSON.parse(raw),gen)
   const get=async(path:string,post=false,body?:Row)=>{
    ensure(gen===this.gen&&!this.stopped,'已断开')
    const res=await this.send(base+'/openapi/'+path,{method:post?'POST':'GET',headers:{Authorization:'Bearer '+auth,'Content-Type':'application/json'},signal:AbortSignal.timeout(8000),body:body?JSON.stringify(body):undefined,redirect:'error',credentials:'omit'})
    if(res.status===403||res.status===451)this.stopped=true
    if(!res.ok)return {}
    const reply:any=await res.json()
    if(reply?.status_code!=='0000'&&reply?.code!==0&&reply?.error?.id!==0)return {}
    return reply?.data??{}
   }
   let init:Row={},fee:Row={},doc:Row={}
   if(buy){
    init=await get('ai/subscribe/init?fundCode='+code,true)
    if(!this.stopped)fee=await get('interface/fund/tradeRule/'+code)
    if(!this.stopped)doc=await get('interface/fund/detail/'+code+'_tradeInitTreaty')
   }else{
    const aid=this.redeem.get(code)
    if(!aid)return {reason:'未取得唯一可用的持仓，请刷新后核对'}
    init=await get('ai/redemption/v1/render',true,{fundCode:code,transactionAccountId:aid})
   }
   ensure(gen===this.gen&&!this.stopped,'已断开')
   return fundCard(code,init,fee,doc)
 }
 private redeem=new Map<string,string>()
 async view():Promise<Row>{
   const gen=this.gen;
   try{
    const raw=await this.store('read');if(!raw)return {state:'未连接',items:[]};
    const c=JSON.parse(raw);
    let auth=await this.obtainReadTicket(c,gen),refreshed=false;
    const map=new Map<string,Row>(),accounts=new Map<string,string>();this.redeem.clear()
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
       const a=String(v.transactionAccountId??v.transActionAccountId??'')
       if(/^\d+$/.test(a))accounts.set(v.fundCode,accounts.has(v.fundCode)&&accounts.get(v.fundCode)!==a?'':a)
       const combined=['1','Y','true','True'].includes(String(v.combineFlag)),prev=map.get(v.fundCode);
       if(prev&&(prev.combined&&!combined||prev.combined===combined&&prev.value>=Number(v.totalAmount)))continue;
       map.set(v.fundCode,{symbol:v.fundCode,name:String(v.fundName??'').replace(/[^\p{L}\p{N} .-]/gu,'').slice(0,50),value:Number(v.totalAmount),
         daily:v.dayIncome==null?null:Number(v.dayIncome),navDate:String(v.netDate??'').replace(/[^0-9-]/g,'').slice(0,10),pnl:v.holdIncome==null?null:Number(v.holdIncome),qty:Number(v.holdVol)||'待确认',currency:'CNY',combined});
     }
    }
    ensure(this.gen===gen,'已断开');
    if(!missed)this.redeem=accounts;return this.stale={state:missed?'数据不完整':'已连接',items:[...map.values()],at:new Date(this.now()).toISOString(),missed}
   }catch(e){
    return {...(this.stale??{items:[]}),stale:true,state:(e as Error).message==='需要重新扫码'?'需要重新扫码':'获取持仓失败'}
   }
 }
}

// Project only public product metadata. No account identifiers or links with access tokens.
export function fundCard(code:string,init:Row,rule:Row,doc:Row){
 const base=init.paramOpenFundAccBean??init.fundInfo??{}
 if([init,base,rule,doc].some(x=>x.fundCode!=null&&x.fundCode!==code))return {reason:'基金代码不符'}
 if(['0105','0107'].includes(String(base.productType)))return {reason:'暂不支持养老基金或黄金宝'}
 const clean=(v:unknown,re:RegExp)=>typeof v==='string'||typeof v==='number'?re.test(String(v))?String(v):undefined:undefined
 const n=(v:unknown)=>clean(v,/^\d{1,12}(?:\.\d{1,8})?$/)
 const agreements:{title:string,url:string}[]=[]
 if(Array.isArray(doc.tradeInitTreaty))for(const d of doc.tradeInitTreaty.slice(0,40)){
  try{
   const url=new URL(d.agreementUrl), title=clean(d.title??d.agreementName,/^[\p{L}\p{N}（）《》·() ._-]{2,96}$/u)
   if(title&&url.protocol==='https:'&&!url.port&&!url.username&&!url.password&&!url.search&&!url.hash&&/(^|\.)5ifund\.com$/.test(url.hostname)&&url.href.length<=512)
     agreements.push({title,url:url.href})
  }catch{}
 }
 const tiers=rule.rateInfo?.sg?.qd??init.stepRates
 const fees=Array.isArray(tiers)?tiers.slice(0,12).flatMap(r=>{
  const rate=clean(r?.rate,/^\d{1,4}(?:\.\d{1,8})?[%％]?$/)
  const range=clean(r?.money??r?.days,/^[\d万亿天元年以含上不下至小于大等月 .<>﹤﹥≤≥～~\-（），,]{1,48}$/u)
  return rate&&(range||tiers.length===1)?[[range,rate].filter(Boolean).join(' · ')]:[]
 }):[]
 const complete=Array.isArray(doc.tradeInitTreaty)&&doc.tradeInitTreaty.length===agreements.length&&
  new Set(agreements.map(a=>a.url)).size===agreements.length&&['合同','资料概要','风险揭示'].every(k=>agreements.some(a=>a.title.includes(k)))
 return {name:clean(init.fundName??base.fundName,/^[\p{L}\p{N}（）《》·() ._-]{1,96}$/u),
  assessment:clean(init.userRiskLevel??base.userRiskLevel,/^(?:[RC]?[1-5]|中?[高中低]风险)$/),complete,
  arrival:clean(init.arrivalDate??init.expectedArrivalDate,/^\d{4}-?\d{2}-?\d{2}$/),
  risk:clean(init.fundRiskLevel??base.fundRiskLevel,/^(?:[RC]?[1-5]|中?[高中低]风险)$/),minimum:n(init.minBuyAmount??base.minPurchaseAmount??base.minSubscribeAmount??rule.minBuyAmount),
  expected:clean(init.confirmDate??base.confirmDate??init.expectedConfirmDate,/^\d{4}-?\d{2}-?\d{2}$/),
  canRedeem:init.canRedeem===true?'可赎回':init.canRedeem===false?'暂不能赎回':undefined,available:n(base.maxRedemptionVol),fees,agreements}
}
