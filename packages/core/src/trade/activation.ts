import {randomUUID,createHash} from 'node:crypto'
import {ensure} from '../market/metrics.js'
import {number,venues,type Group} from './types.js'
import type {Channel,Identity} from './session.js'
import type {Ledger} from './ledger.js'

type Quote={symbol:string;currency:string;spend:string;maxLoss:string;balance:string;at:number;validUntil:number}
type Step='post'|'inspect'|'cancel'|'cancelled'|'buy'|'protection'|'inspectProtection'|'cancelProtection'|'sell'|'flat'
type Result={step:Step;id:string;state:'resting'|'cancelled'|'filled'|'flat';qty:string}
// Native-only port. No transport, method selector or credential fields in UI messages.
export interface TrialPort{
 readonly account:Identity
 recover?(ref:string):Promise<void>
 check():Promise<void>
 quote():Promise<Quote>
 run(step:Step,ref:string,q:Readonly<Quote>):Promise<Result>
}
const binding=(x:Identity)=>[x.platform,x.environment,x.account].join('/')
const state={post:'resting',inspect:'resting',cancel:'cancelled',cancelled:'cancelled',buy:'filled',protection:'resting',inspectProtection:'resting',cancelProtection:'cancelled',sell:'filled',flat:'flat'} as const
type Phase='start'|'recorded'|'waiting'|'review'|'done'|'attention'
type Progress={phase:Phase;ref:string;step?:Step}
export class Activation{
 private busy=false
 private review?:{q:Readonly<Quote>;hash:string}
 private readonly key:string
 private readonly id:string
 constructor(private db:Ledger,private channel:Channel,private port:TrialPort,private clock:()=>number,
  private active:()=>boolean,private note:(step:Step)=>void){
  const c=channel
  ensure(venues.includes(c.platform)&&/^[a-f0-9]{32}$/.test(c.account)&&['demo','live'].includes(c.environment),'无效的绑定')
  this.id=binding(c);this.key='trial/'+this.id
  this.checkBinding()
 }
 private checkBinding(){
  ensure(this.id===binding(this.channel)&&this.id===binding(this.port.account),'试单账户发生变化')
  ensure(this.channel.platform!=='fund'||this.channel.environment==='live','基金仅支持逐笔确认')
 }
 private canStart(){
  this.checkBinding()
  ensure(this.active()&&!this.db.get('halt')&&!this.db.get('stop/'+this.id),'已停用或授权到期')
 }
 private get progress(){return this.db.get<Progress>(this.key)??{phase:'start',ref:randomUUID()}}
 private persist(value:Progress){this.db.set(this.key,value)}
 private validate(q:Quote){
  const t=this.clock()
  ensure(/^[A-Z0-9@._-]{1,32}$/.test(q.symbol)&&/^[A-Z]{2,6}$/.test(q.currency),'试单标的无效')
  ensure(Number.isSafeInteger(q.at)&&Number.isSafeInteger(q.validUntil)&&q.at<=t&&q.validUntil>t&&q.validUntil-q.at<=10000,'试单报价已过期')
  const group:Group=this.channel.platform==='futu'?(q.currency==='USD'?'US':'HK'):'crypto'
  if(group==='crypto')ensure(['USDC','USDT'].includes(q.currency),'计价单位不符')
  if(group==='HK')ensure(q.currency==='HKD','计价单位不符')
  const cost=number(q.spend),limits=this.db.get<number[]>('limits/'+group)
  ensure(number(q.maxLoss,true).lte(cost),'预计损失无效')
  if(this.channel.environment==='live')ensure(limits&&cost.lte(limits[0])&&cost.lte(limits[1]),'未保存限额或试单超限')
  return number(q.balance,true).gte(cost)
 }
 private async sequence(steps:Step[],ref:string,q:Readonly<Quote>){
  let qty='0'
  const issued=new Map<string,string>()
  for(const step of steps){
   this.checkBinding()
   if(step==='buy'||step==='post')this.canStart()
   this.persist({phase:'recorded',ref,step})
   this.note(step)
   const r=await this.port.run(step,ref,q)
   ensure(r.step===step&&r.state===state[step]&&/^[A-Za-z0-9_-]{1,72}$/.test(r.id),'试单状态待核对')
   const size=number(r.qty,true)
   if(step==='buy'){ensure(size.gt(0),'未能确认试单成交');qty=r.qty}
   if(step==='post'||step==='protection')issued.set(step,r.id)
   if(['inspect','cancel','cancelled'].includes(step))ensure(r.id===issued.get('post'),'试挂单号不一致')
   if(['inspectProtection','cancelProtection'].includes(step))ensure(r.id===issued.get('protection'),'止损单号不一致')
   ensure(size.eq(step==='flat'?'0':qty),'试单数量不一致')
  }
 }
 private async recover(p:Progress){
  if(!this.port.recover||!p.step||!['post','inspect','cancel','cancelled','buy','protection','inspectProtection','cancelProtection','sell','flat'].includes(p.step))return false
  this.review=undefined
  this.checkBinding()
  try{await this.port.recover(p.ref)}
  catch{
   this.persist({...p,phase:'attention'})
   const row=this.db.get<{intent:{qty:string}}>('trial-order/'+this.id+'/ETH/'+p.ref+'/2')
   throw Error('紧急：'+this.channel.platform+' ETH 买入 '+(row?.intent.qty??'数量待核对')+'，试单收尾未确认，请再次处理或到平台核对')
  }
  this.persist({phase:'waiting',ref:randomUUID()})
  return true
 }
 async resumeCleanup(){
  const p=this.progress
  if(['attention','recorded'].includes(p.phase))await this.recover(p)
 }
 private async serial<T>(f:()=>Promise<T>){
  ensure(!this.busy,'试单进行中')
  this.busy=true
  try{return await f()}catch(e){
   const p=this.progress
   if(p.phase==='recorded'){
    this.persist({...p,phase:'attention'})
    if(await this.recover(p))throw Error('试单未通过，已撤单并确认空仓，请重新试一单')
   }
   throw e
  }finally{this.busy=false}
 }
 prepare(){
  return this.serial(async()=>{
   await this.resumeCleanup()
   this.canStart()
   const p=this.progress
   ensure(['start','waiting','review'].includes(p.phase),'已有试单记录，请先核对')
   await this.port.check()
   if(this.channel.platform==='fund'){
    ensure(this.db.get('limits/fund'),'请先保存限额')
    this.persist({...p,phase:'done'})
    return {done:true,message:'首笔申购需要你确认'}
   }
   if(p.phase==='start'){
    const first=Object.freeze({...await this.port.quote()})
    if(!this.validate(first))return {done:false,message:'余额不足，入金后再试'}
    await this.sequence(['post','inspect','cancel','cancelled'],p.ref,first)
    this.persist({...p,phase:'waiting'})
   }
   if(this.channel.platform==='futu'){
    this.persist({...p,phase:'done'})
    return {done:true,message:'试挂及撤单已核对。第一笔真实买入由你在确认卡上决定'}
   }
   this.review=undefined
   const q=Object.freeze({...await this.port.quote()})
   if(!this.validate(q))return {done:false,message:'余额不足，入金后再试'}
   const hash=createHash('sha256').update(JSON.stringify([this.id,p.ref,q,randomUUID()])).digest('hex')
   this.review={q,hash};this.persist({...p,phase:'review'})
   return {done:false,review:{symbol:q.symbol,cost:q.spend+' '+q.currency,loss:q.maxLoss+' '+q.currency,hash,
    platform:this.channel.platform,environment:this.channel.environment,summary:this.channel.environment==='live'?'使用真实资金买入约 '+q.spend+' '+q.currency+'，预计几秒内卖出，可能损失手续费和差价':'按平台最小金额买入，核对止损后卖出',stop:'挂出并核实后撤下'}}
  })
 }
 confirm(hash:string){
  return this.serial(async()=>{
   this.canStart()
   const r=this.review,p=this.progress
   ensure(r&&p.phase==='review'&&r.hash===hash,'试单确认已失效')
   this.review=undefined
   await this.port.check()
   ensure(this.validate(r.q),'余额不足，入金后再试')
   await this.sequence(['buy','protection','inspectProtection','cancelProtection','sell','flat'],p.ref,r.q)
   this.persist({...p,phase:'done'})
  })
 }
 verified(){
  this.canStart()
  ensure(this.progress.phase==='done','尚未通过平台试单')
  return this.channel
 }
}
