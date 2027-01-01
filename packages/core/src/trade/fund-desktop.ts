import {createHash,randomUUID} from 'node:crypto'
import {ensure} from '../market/metrics.js'
import {fundCard} from '../data/fund.js'
import type {Ledger} from './ledger.js'
import {checkFund,Fund,fundStatus,type Evidence} from './adapters/fund.js'
import {type Wire} from './adapters/transport.js'
import {number,shape,type Order,type Grant} from './types.js'

type Kind=Evidence['kind']
type Request={kind:Kind;amount:string;code:string;ref:string}
type Entry=Request & {hash:string;owner:string;serial?:string;status:string;at:number;shares?:string|null;nav?:string|null;pending:boolean;revocable:boolean;revoking?:boolean}
type Caps={single:string;total:string}
type Ticket=<T>(work:(token:Buffer,scopes:string[])=>Promise<T>)=>Promise<T>
const pending='结果不明，请到同花顺核对'
const digest=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
const never=():never=>{throw Error('基金请求越界')}
const host='https://trade.5ifund.com/openapi/'
export class FundDesktop{
 private busy=false
 private next=0
 private offer?:{req:Request;hash:string;nonce:string;expires:number}
 constructor(private db:Pick<Ledger,'get'|'set'>,private allowed:()=>boolean,private ticket:Ticket,private wire:Wire,private now=Date.now){}
 private entries(){return this.db.get<Entry[]>('fund/events')??[]}
 private state(){
  return {caps:this.db.get<Caps>('fund/caps'),items:this.entries().slice(-50).reverse().map(({code,kind,amount,ref,status,shares,nav,at,revocable,revoking})=>({code,kind,amount,ref,status,shares,nav,at,revocable:revocable&&!revoking}))}
 }
 private scope(scopes:string[]){
  ensure([['subscribe','buy','purchase'],['redeem','redemption'],['cancel','revoke']].every(names=>names.some(k=>scopes.includes(k))),'请重新扫码并勾选申购、赎回和撤单权限')
 }
 private async read(token:Buffer,path:string,body?:object){
  const response=await this.wire({url:host+path,method:body?'POST':'GET',headers:{Authorization:'Bearer '+token.toString(),'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined},AbortSignal.timeout(8000))
  const r=response.body
  ensure(response.status===200&&r?.data&&(String(r.code)==='0'||r.status_code==='0000'||r.error?.id===0),'请核对基金数据和授权')
  return r.data
 }
 private guard(req:Request){
  const caps=this.db.get<Caps>('fund/caps')
  ensure(caps&&this.allowed(),'请先在设置中开通基金并确认限额')
  if(req.kind!=='subscribe')return
  ensure(!this.db.get('halt'),'已暂停新申购')
  const amount=number(req.amount)
  ensure(amount.lte(caps.single),'超过单笔限额')
  // Reserve pending and unknown debits too. Never free principal from an estimate.
  const used=this.entries().filter(r=>r.kind==='subscribe'&&!['已撤销','确认失败','订单作废'].includes(r.status))
    .reduce((v,r)=>v.plus(r.amount),amount)
  ensure(used.lte(caps.total),'超过累计申购上限')
 }
 private async facts(req:Request,token:Buffer){
  this.guard(req)
  const {code,amount,kind,ref}=req
  const read=this.read.bind(this,token)
  const init=await read('ai/subscribe/init?fundCode='+code,{})
  const raw=init.paramOpenFundAccBean??init.fundInfo??{}
  const account=init.selectedTransAccountId
  ensure(typeof account==='string'&&/^\d+$/.test(account)&&init.verified===true,'请核对实名和基金账户')
  const owner=digest(account)
  const product=String(raw.productType??init.productType)
  const e:Evidence={code,amount,account,product,verified:true,kind,minimum:'',available:'',canRedeem:false,fee:'',risk:0,rating:0,expected:'',agreements:[],mode:'0',expires:0,hash:''}
  let name=''
  if(kind==='revoke'){
   const old=this.entries().find(r=>r.ref===ref)
   ensure(old?.serial&&old.owner===owner&&!old.revoking&&old.revocable&&old.code===code&&old.amount===amount,'该笔订单无法撤销')
   const d=await read('order/v2/ai/detail',{appSheetSerialNo:old.serial})
   ensure(d.transactionAccountId===account&&d.fundCode===code&&fundStatus(d,old.serial).canRevoke,'该笔订单无法撤销')
   e.serial=old.serial
  }else{
   const buy=kind==='subscribe'
   const info=buy?init:await read('ai/redemption/v1/render',{fundCode:code,transactionAccountId:account})
   const rule=await read('interface/fund/tradeRule/'+code)
   const doc=await read('interface/fund/detail/'+code+'_tradeInitTreaty')
   const c=fundCard(code,info,buy?rule:{rateInfo:{sg:{qd:rule.rateInfo?.sh?.qd}}},doc)
   ensure(!c.reason&&c.name&&c.fees?.length,'基金资料或费用不完整')
   name=c.name
   e.mode=buy?init.buyType:info.redemptionType
   ensure(['0','1'].includes(e.mode),'无法确定付款或到账方式')
   if(buy||e.mode==='1'){
    ensure(c.complete,'协议不完整，不能确认')
    e.agreements=c.agreements!.map(({title,url})=>({title,agreementUrl:url}))
   }
   e.expected=(buy?c.expected:c.arrival)??''
   e.fee=c.fees.join('、')
   if(buy){
    e.risk=Number(c.risk?.replace(/^R/,''));e.rating=Number(c.assessment?.replace(/^C/,''))
    ensure(e.risk>0&&e.rating>0,'缺少风险等级或测评')
    e.minimum=c.minimum??''
    const check=await read('ai/sign_contract/v1/check_before_trade',{fundCode:code,transactionAccountId:account,applicationAmount:amount})
    ensure(check.result===true,'请到同花顺核对签约和申购资格')
   }else{
    e.available=c.available??''
    e.canRedeem=info.canRedeem===true&&String(info.transactionAccountId)===account
   }
  }
  e.hash=digest([e,name,ref,this.db.get('fund/caps')])
  e.expires=this.now()+60000
  checkFund(e,this.now())
  return {e,owner,name}
 }
 async action(x:any){
  if(x.step==='state')return this.state()
  ensure(!this.busy,'正在核对基金')
  this.busy=true
  try{
   if(x.step==='disable'){this.offer=undefined;this.db.set('fund/caps',null);return this.state()}
   ensure(this.allowed(),'软件授权未生效')
   return await this.ticket(async(token,scopes)=>{
    this.scope(scopes)
    if(x.step==='enable'){
     shape(x,'step single total')
     ensure(number(x.single).lte(number(x.total)),'单笔不能超过总投入')
     this.offer=undefined
     this.db.set('fund/caps',{single:x.single,total:x.total});return this.state()
    }
    if(x.step==='preview'){
     shape(x,'step code amount kind ref')
     ensure(typeof x.code==='string'&&/^\d{6}$/.test(x.code)&&['subscribe','redeem','revoke'].includes(x.kind)&&typeof x.ref==='string'&&/^[\w:-]{1,120}$/.test(x.ref),'请核对基金和草稿')
     const req:Request={code:x.code,amount:number(x.amount).toFixed(),kind:x.kind,ref:x.ref}
     ensure(req.kind==='revoke'||!this.entries().some(r=>r.ref===req.ref),'这份草稿已提交，请核对记录')
     const {e,name}=await this.facts(req,token)
     this.offer={req,nonce:randomUUID(),hash:e.hash,expires:e.expires}
     const {account,hash,serial,verified,product,mode,...card}=e
     return {card:{...card,nonce:this.offer.nonce,name}}
    }
    shape(x,'step nonce')
    const o=this.offer
    ensure(x.step==='confirm'&&o&&o.nonce===x.nonce&&this.now()<o.expires,'确认已失效，请重新核对')
    this.offer=undefined
    const {e,owner}=await this.facts(o.req,token)
    ensure(e.hash===o.hash&&this.now()<o.expires,'资料已改变，请重新核对')
    this.guard(o.req)
    const rows=this.entries(),cancel=e.kind==='revoke'
    const row:Entry=cancel?rows.find(r=>r.ref===o.req.ref)!:{...o.req,at:this.now(),hash:e.hash,owner,pending:true,status:pending,revocable:false}
    if(cancel){row.revoking=true;row.status=pending}else rows.push(row)
    this.db.set('fund/events',rows)
    const api=new Fund({time:this.now,position:never,snapshot:never,target:never},token,e,this.wire)
    try{
     const receipt=await api.place({platform:'fund',environment:'live',market:'fund',kind:e.kind,symbol:e.code,hash:e.hash} as Grant,
      {intent:{attempt:0,side:e.kind==='subscribe'?'buy':'sell',purpose:cancel?'cancel':e.kind==='subscribe'?'open':'reduce',qty:e.amount,price:'1',target:e.serial}} as Order,AbortSignal.timeout(10000))
     if(!cancel&&receipt.external){row.serial=receipt.external;row.status='已受理'}
     this.db.set('fund/events',rows)
    }catch{/* Durable unknown state blocks retries, including after a process restart. */}
    finally{api.destroy()}
    this.next=0
    return this.state()
   })
  }finally{this.busy=false}
 }
 async poll(){
  if(this.busy||this.next>this.now())return
  this.next=this.now()+600000
  const rows=this.entries(),open=rows.filter(r=>r.pending&&r.serial)
  if(!open.length||!this.db.get('fund/caps'))return
  this.busy=true
  try{await this.ticket(async token=>{
   for(const r of open)try{
    const d=await this.read(token,'order/v2/ai/detail',{appSheetSerialNo:r.serial})
    ensure(r.owner===digest(d.transactionAccountId)&&d.fundCode===r.code)
    const s=fundStatus(d,r.serial!)
    Object.assign(r,{shares:s.shares,nav:s.nav,pending:s.pending,status:r.revoking&&s.pending?pending:s.status,revocable:s.canRevoke})
    this.db.set('fund/events',rows)
   }catch{/* Keep the last confirmed response; do not infer a cancellation. */}
  })}finally{this.busy=false}
 }
}
