import {ensure} from '../../market/metrics.js'
import {initial,number,type Grant,type Intent,type Order,type Receipt} from '../types.js'
import {route,BoundVenue,type Wire,type Context} from './transport.js'

const base='https://trade.5ifund.com'
const paths={
 init:'/openapi/ai/subscribe/init',check:'/openapi/ai/sign_contract/v1/check_before_trade',record:'/openapi/record/trade',
 buy:'/openapi/ai/buy',render:'/openapi/ai/redemption/v1/render',redeem:'/openapi/ai/redemption/v2/redeem',revoke:'/openapi/ai/revoke',
 list:'/openapi/order/v2/ai/orderlist',detail:'/openapi/order/v2/ai/detail'
}
export type Evidence={code:string;account:string;product:string;verified:boolean;risk:number;rating:number;
 minimum:string;available:string;canRedeem:boolean;fee:string;expected:string;agreements:{title:string;agreementUrl:string}[];
 kind:'subscribe'|'redeem'|'revoke';amount:string;mode:'0'|'1';hash:string;expires:number;serial?:string}
export function checkFund(e:Evidence,now:number){
 ensure(/^\d{6}$/.test(e.code)&&/^\d+$/.test(e.account)&&e.verified===true&&e.expires>now,'请重新扫码并完成实名与风险测评')
 ensure(/^\d{4}$/.test(e.product)&&!['0105','0107'].includes(e.product),'暂不支持该产品')
 if(e.kind==='revoke'){ensure(e.serial&&/^\d+$/.test(e.serial),'缺少原始订单');return}
 ensure(e.expected&&e.fee&&['0','1'].includes(e.mode),'没有读取到确认日期或费率')
 if(e.kind==='subscribe'){
  ensure(Number.isInteger(e.risk)&&Number.isInteger(e.rating)&&e.rating>=e.risk,'产品风险高于你的测评等级')
  ensure(number(e.amount).gte(number(e.minimum)),'未达到起购金额')
 }else ensure(e.kind==='redeem'&&e.canRedeem&&number(e.amount).lte(number(e.available,true)),'不在可赎回期或可用份额不足')
 if(e.kind==='subscribe'||e.mode==='1'){
  const a=e.agreements
  ensure(a.length<=40&&a.every(x=>{const u=new URL(x.agreementUrl);return x.title&&u.protocol==='https:'&&!u.username&&!u.password})&&
   (e.kind==='redeem'?a.length>=1:['合同','资料概要','风险揭示'].every(title=>a.some(x=>x.title.includes(title)))),'缺少协议')
 }
}
export function revokeFields(detail:any,serial:string){
 ensure(/^\d+$/.test(serial)&&detail.appSheetSerialNo===serial&&typeof detail.transactionAccountId==='string'&&/^\d+$/.test(detail.transactionAccountId)&&
  (detail.cancelFlag==='0'||detail.cancelFlag===0),'该笔订单无法撤销')
 ensure(['0','1','2',0,1,2].includes(detail.feeSource)&&typeof detail.businessCode==='string'&&/^\d{3}$/.test(detail.businessCode),'退款路径不明')
 return {revokeAppSheetNo:serial,transActionAccountId:detail.transactionAccountId,
  refundSource:['020','022','039'].includes(detail.businessCode)&&String(detail.feeSource)==='0'?'1':'0'}
}
const phases=['已受理','已撤销','部分确认','已确认','确认失败','认购已受理','订单作废'] as const
export function fundStatus(detail:Record<string,unknown>,serial:string){
 ensure(/^\d+$/.test(serial)&&detail.appSheetSerialNo===serial&&/^[0-6]$/.test(String(detail.confirmFlag)),'基金确认结果不明，请到同花顺核对')
 const flag=Number(detail.confirmFlag)
 const decimal=(value:unknown)=>value==null?null:number(String(value),true).toFixed()
 return {status:phases[flag],pending:[0,5].includes(flag),canRevoke:String(detail.cancelFlag)==='0'&&[0,5].includes(flag),
  shares:decimal(detail.confirmShare??detail.confirmVol),nav:decimal(detail.netValue??detail.nav),flag}
}
export class Fund extends BoundVenue{
 private consumed=false
 private facts:Evidence
 constructor(ctx:Context,private token:Buffer,e:Evidence,wire?:Wire){
  super(ctx,wire)
  checkFund(e,ctx.time());this.facts=structuredClone(e)
 }
 private async request(op:keyof typeof paths|'rules'|'agreements',args:object={},signal=AbortSignal.timeout(8000)){
  const code=this.facts.code
  const read={rules:'/openapi/interface/fund/tradeRule/'+code,agreements:'/openapi/interface/fund/detail/'+code+'_tradeInitTreaty'}
  const get=op==='rules'||op==='agreements'
  const path=get?read[op]:paths[op]
  const url=route(base,path,get?'GET':'POST',[...Object.values(paths).map(x=>'POST '+x),...Object.values(read).map(x=>'GET '+x)])
  const res=await this.wire({method:get?'GET':'POST',url:op==='init'?url+'?fundCode='+code:url,
   headers:{Authorization:'Bearer '+this.token.toString(),'Content-Type':'application/json'},
   body:get||op==='init'?undefined:JSON.stringify(args)},signal)
  ensure(res.status===200&&(String(res.body?.code)==='0'||res.body?.status_code==='0000'||res.body?.error?.id===0)&&res.body?.data,'请到同花顺核对，不能自动重试')
  return res.body.data
 }
 verifyFundExit(g:Grant,i:Intent){
  const f=this.facts
  checkFund(f,this.ctx.time())
  ensure(f.kind===g.kind&&g.hash===f.hash&&g.symbol===f.code&&i.side==='sell'&&i.attempt===0,'需要本笔确认')
  ensure(f.kind==='redeem'?i.purpose==='reduce'&&number(i.qty).eq(f.amount)&&number(i.qty).lte(f.available):
    f.kind==='revoke'&&i.purpose==='cancel'&&i.target===f.serial,'可赎回份额或原交易流水不符')
 }
 async preflight(){
  const {code:fundCode,account:transactionAccountId,amount:applicationAmount,kind,serial}=this.facts
  if(kind==='revoke')return this.request('detail',{appSheetSerialNo:serial})
  if(kind==='redeem')return this.request('render',{fundCode,transactionAccountId})
  return Promise.all([this.request('init'),this.request('check',{fundCode,transactionAccountId,applicationAmount}),
   this.request('rules'),this.request('agreements')])
 }
 async place(g:Grant,row:Order,signal:AbortSignal):Promise<Receipt>{
  const f=this.facts
  checkFund(f,this.ctx.time())
  ensure(g.platform==='fund'&&g.environment==='live'&&g.market==='fund'&&g.symbol===f.code&&g.kind===f.kind&&f.hash===g.hash&&!this.consumed&&row.intent.attempt===0,'必须逐笔确认')
  ensure((f.kind==='subscribe'&&row.intent.purpose==='open'&&number(row.intent.price).mul(row.intent.qty).eq(f.amount))||
    (f.kind==='redeem'&&row.intent.purpose==='reduce'&&number(row.intent.qty).eq(f.amount))||
    (f.kind==='revoke'&&row.intent.purpose==='cancel'),'交易与授权不一致')
  if(f.kind!=='subscribe')this.verifyFundExit(g,row.intent)
  this.consumed=true
  if(f.kind==='revoke'){
   const detail=await this.request('detail',{appSheetSerialNo:f.serial},signal)
   ensure(detail.transactionAccountId===f.account&&(!detail.fundCode||detail.fundCode===f.code),'账户不匹配')
   await this.request('revoke',revokeFields(detail,f.serial!),signal)
   return initial('unknown')
  }
  let extAttr
  if(f.kind==='subscribe'||f.mode==='1'){
   const r=await this.request('record',{agreements:f.agreements,sourceType:f.kind==='subscribe'?'BUY':'REDEEM'},signal)
   ensure(typeof r.agreementRecordId==='string'&&r.agreementRecordId,'无法确认协议')
   extAttr={AgreementRecord:r.agreementRecordId}
  }
  const out=f.kind==='subscribe'?await this.request('buy',{fundCode:f.code,money:f.amount,buyType:f.mode,transactionAccountId:f.account,tradeId:f.account,extAttr},signal):
   await this.request('redeem',{fundCode:f.code,shareVol:f.amount,redemptionType:f.mode,transActionAccountId:f.account,extAttr},signal)
  ensure(typeof out.appSheetSerialNo==='string'&&/^\d+$/.test(out.appSheetSerialNo),'请在同花顺核对')
  return {...initial('pending'),external:out.appSheetSerialNo}
 }
 async lookup(g:Grant,row:Order){
  const id=row.response.external||this.facts.serial
  if(!id)return null
  const detail=await this.request('detail',{appSheetSerialNo:id})
  ensure(detail.appSheetSerialNo===id)
  ensure(detail.transactionAccountId===this.facts.account&&(!detail.fundCode||detail.fundCode===g.symbol),'账户或基金不符')
  const status=fundStatus(detail,id)
  if(status.pending)return row.response
  if(status.flag===1)return {...row.response,state:'cancelled' as const}
  if(status.flag===4||status.flag===6)return {...row.response,state:'rejected' as const}
  ensure(status.shares&&status.nav&&number(status.shares).gt(0)&&number(status.nav).gt(0),'缺少确认份额或净值，请到同花顺核对')
  return {...row.response,state:status.flag===2?'partial' as const:'filled' as const,filled:status.shares,avg:status.nav}
 }
 destroy(){this.token.fill(0);this.consumed=true}
}
