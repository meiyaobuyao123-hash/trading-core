import {trialJournal} from './trial-recovery.js'
import {ensure} from '../../market/metrics.js'
import {initial,number,identifiers,type Grant,type Order,type Rules,type Intent} from '../types.js'
import type {Channel} from '../session.js'
import type {TrialPort} from '../activation.js'
import {quantize} from './transport.js'

type Step=Parameters<TrialPort['run']>[0]
function minimum(s:Rules,px:string){return number(s.minimum).div(px).div(s.step).ceil().mul(s.step).toFixed()}
export function demoTrial(channel:Channel,trialOrders:Map<string,Order>,db:import('../ledger.js').Ledger,currency='USDT',nextNonce=Date.now){
 const {api:venue,platform,environment,account}=channel
 const identity={platform,environment,account}
 const g:Grant={...identity,market:'perp',strategy:'trial',side:'buy',version:1,hash:'0'.repeat(64),symbol:'ETH',
  leverage:1,kind:'single',capital:'0',single:'0',deviation:'0',purpose:['open','reduce','cancel','protect'],expires:0}
 let sample:{qty:string;entry:string;stop:string;away:string}|undefined,held='0'
 let post:Order|undefined,protection:Order|undefined
 const journal=trialJournal(db,g,venue,trialOrders,nextNonce)
 const port:TrialPort={recover:journal.recover,
  account:identity,check:async()=>{await venue.snapshot(g);ensure(number(await venue.position(g),true).eq(0),'请先清理试单标的的持仓')},
  quote:async()=>{
   const s=await venue.snapshot(g)
   const px=number(s.price),away=quantize(px.times('.96').toFixed(),s.tick),entry=quantize(px.times('1.005').toFixed(),s.tick,true)
   const qty=minimum(s,entry)
   sample={entry,stop:quantize(px.times('.97').toFixed(),s.tick),away,qty}
   const spend=number(qty).mul(entry).toFixed()
   return {symbol:g.symbol,currency,spend,maxLoss:spend,balance:s.available,at:s.at,validUntil:s.at+10000}
  },
  run:async(step:Step,ref,q)=>{
   ensure(sample&&q.symbol===g.symbol)

   const grant={...g,strategy:ref}
   const reply=(id:string,state:'resting'|'cancelled'|'filled'|'flat',qty=held)=>({step,id,state,qty})
   const put=async(i:Partial<Intent>,leg:number)=>{
    const intent:Intent={strategy:ref,symbol:g.symbol,version:1,level:leg,round:0,attempt:0,purpose:'open',price:sample!.entry,qty:sample!.qty,side:'buy',...i}
    const row:Order={intent,...identifiers(grant,intent),stamp:Date.now(),nonce:nextNonce(),response:initial('sent')}
    return journal.submit(grant,row)
   }
   if(step==='post'){
    if(venue.leverage)await venue.leverage(g,nextNonce());else await venue.isolate!(g)
    const qty=minimum(await venue.snapshot(g),sample.away)
    post=await put({price:sample.away,qty,orderType:'limit',tif:'GTC'},1)
    ensure(post.response.state==='pending','试挂状态异常，请核对')
    return reply(post.id,'resting')
   }
   if(step==='buy'){
    if(venue.leverage)await venue.leverage(g,nextNonce());else await venue.isolate!(g)
    const buy=await put({orderType:'market',tif:'IOC'},2)
    held=buy.response.filled
    ensure(number(held).gt(0)&&['filled','cancelled','expired'].includes(buy.response.state),'试单成交未确认')
    return reply(buy.id,'filled')
   }
   if(step==='protection'){
    protection=await put({purpose:'protect',side:'sell',qty:held,price:sample.stop,orderType:'stop',tif:'GTC'},3)
    ensure(protection.response.state==='pending','紧急：请核对试单保护')
    return reply(protection.id,'resting')
   }
   if(step==='sell'){
    const quote=await venue.snapshot(g)
    const sell=await put({purpose:'reduce',side:'sell',qty:held,price:quantize(number(quote.price).mul('.995').toFixed(),quote.tick),orderType:'market',tif:'IOC'},4)
    ensure(sell.response.state==='filled'&&sell.response.filled===held,'试单平仓待核对')
    return reply(sell.id,'filled')
   }
   if(step==='flat'){
    ensure(number(await venue.position(g),true).isZero(),'尚有持仓')
    held='0';return reply(ref,'flat')
   }
   const target=step==='inspectProtection'||step==='cancelProtection'?protection:post
   ensure(target,'试单未找到')
   const cancel=step==='cancel'||step==='cancelProtection'
   if(cancel)await put({purpose:'cancel',target:target.id,price:target.intent.price,qty:target.intent.qty},step==='cancel'?5:6)
   const res=await venue.lookup(grant,target)
   const gone=cancel||step==='cancelled'
   ensure(res?.state===(gone?'cancelled':'pending'),'试单状态待核对')
   return reply(target.id,gone?'cancelled':'resting')
  }
 }
 return {channel,port}
}
