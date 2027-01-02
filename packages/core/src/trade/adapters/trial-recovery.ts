import D from 'decimal.js'
import {ensure} from '../../market/metrics.js'
import {number,initial,identifiers,closed,type Grant,type Order,type Venue,type Intent} from '../types.js'
import type {Ledger} from '../ledger.js'
import {quantize} from './transport.js'

// Write before handing a request to the transport. The same reference survives process loss.
export function trialJournal(db:Ledger,g:Grant,api:Venue,orders:Map<string,Order>,nonce:()=>number){
 const prefix=['trial-order',g.platform,g.environment,g.account,g.symbol,''].join('/')
 const save=(r:Order)=>{
  orders.set(r.id,r)
  db.set(prefix+r.intent.strategy+'/'+r.intent.level,r)
 }
 async function submit(grant:Grant,row:Order){
  save(row)
  row.response=await api.place(grant,row,AbortSignal.timeout(4500))
  save(row)
  return row
 }
 async function recover(ref:string){
  const grant={...g,strategy:ref}
  const load=(level:number)=>{
   const row=db.get<Order>(prefix+ref+'/'+level)
   if(row){
    ensure(row.id===identifiers(grant,row.intent).id&&row.intent.strategy===ref&&row.intent.symbol===grant.symbol)
    orders.set(row.id,row)
   }
   return row
  }
  const post=load(1),entry=load(2),stop=load(3)
  // No journal means no request crossed the write-ahead boundary.
  const buy=entry??post
  if(!buy){ensure(!stop&&!load(4),'试单记录不完整');return}
  ensure(buy.intent.purpose==='open'&&buy.intent.side==='buy','未找到已记录的试单')
  const elapsed=(r:Order)=>Date.now()-Math.max(r.stamp,r.nonce)>=16000
  const absent=new Map<string,Order>()
  const query=async(r:Order)=>{
   const answer=await api.lookup(grant,r)
   if(answer){r.response=answer;save(r);absent.delete(r.id);return answer}
   // Missing is not terminal during the validity interval. Never forget a known fill.
   if(!r.response.external&&number(r.response.filled,true).isZero()&&elapsed(r)){
    if(number(await api.position(grant),true).isZero()){
     r.response=initial('expired');save(r);return r.response
    }
    absent.set(r.id,r)
   }
   return null
  }
  const send=async(i:Partial<Intent>,level:number)=>{
   const intent={...buy.intent,...i,level,attempt:level-10}
   return submit(grant,{intent,...identifiers(grant,intent),stamp:Date.now(),nonce:nonce(),response:initial('sent')})
  }
  const cancel=async(r:Order,level:number)=>{
   const answer=await query(r)
   if(!answer||closed(answer.state))return
   await send({purpose:'cancel',target:r.id,qty:r.intent.qty,price:r.intent.price},level)
   const check=await query(r)
   ensure(check&&closed(check.state),'试单撤单未确认')
  }
  await api.snapshot(grant)
  if(!closed(buy.response.state))await cancel(buy,10)
  ensure(closed(buy.response.state),'试挂或买入尚待核对')
  const prior=load(4)
  const bought=number(buy.response.filled,true)
  ensure(bought.lte(buy.intent.qty))
  const checkSize=async()=>{
   let sold=new D(0)
   for(const r of [prior,load(12),load(13),load(14),stop]){
    if(!r)continue
    if(!closed(r.response.state))await query(r)
    if(r.intent.purpose==='reduce')ensure(closed(r.response.state)||absent.has(r.id),'试单平仓回执未确认')
    sold=sold.plus(number(r.response.filled,true))
   }
   const qty=number(await api.position(grant),true)
   ensure(qty.lte(bought.minus(sold)),'持仓大于本次试单，需自行核对')
   return qty
  }
  await checkSize()
  // Never delay closing an unprotected trial position for the absence timer.
  if(stop&&!closed(stop.response.state))await cancel(stop,11)
  for(let level=12;level<=14;level++){
   const qty=await checkSize()
   if(qty.isZero())break
   if(load(level))continue
   const s=await api.snapshot(grant)
   const price=quantize(number(s.price).mul('.995').toFixed(),s.tick)
   try{await send({purpose:'reduce',side:'sell',qty:qty.toFixed(),price,orderType:'market',tif:'IOC'},level)}
   catch{const r=load(level);ensure(r&&await query(r),'请核对试单平仓结果')}
  }
  ensure((await checkSize()).isZero(),'试单仍有持仓')
  for(const r of [...absent.values()]){
   const receipt=await query(r)
   ensure(receipt&&closed(receipt.state),'试单平仓回执未确认')
  }
  ensure(closed(buy.response.state),'试单买入结果不明')
  if(stop&&!closed(stop.response.state)){
   // Flat first, then recheck a possibly delayed stop after its submission window closes.
   let check=await query(stop)
   if(!check&&!stop.response.external&&!elapsed(stop)){
    const ms=Math.max(stop.stamp,stop.nonce)+16001-Date.now()
    ensure(ms>0&&ms<=17000,'试单请求时间异常')
    await new Promise(resolve=>setTimeout(resolve,ms))
    check=await query(stop)
   }
   ensure(check&&closed(check.state),'试单止损状态不明')
  }
 }
 return {recover,submit}
}
