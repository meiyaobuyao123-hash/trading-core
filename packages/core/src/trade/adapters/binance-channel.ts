import {parseFunding} from '../funding.js'
import {sharedAllowance} from './allowance.js'
import {readingWindow} from './read-window.js'
import {trialJournal} from './trial-recovery.js'
import {exitSummary,ReversedPosition} from './exit.js'
import {createHash} from 'node:crypto'
import D from 'decimal.js'
import {ensure} from '../../market/metrics.js'
import {initial,number,identifiers,shape,type Grant,type Order,type Rules,type Venue,type Intent} from '../types.js'
import type {Ledger} from '../ledger.js'
import type {Channel} from '../session.js'
import type {TrialPort} from '../activation.js'
import {spotChannel} from './binance-spot.js'
import {Binance} from './binance.js'
import {direct,quantize,route,type Wire} from './transport.js'

type Contract={symbol:string;tick:string;step:string;floor:string;minQty:string;maxQty:string;at:number;orderTypes:string[];windows:Record<string,number>}
function contract(x:any,symbol:string,at:number):Contract{
 const c=x.symbols.find((v:any)=>v.symbol===symbol)
 ensure(c&&c.status==='TRADING'&&c.contractType==='PERPETUAL'&&c.marginAsset==='USDT'&&c.quoteAsset==='USDT','仅支持在交易的普通 USDT 永续')
 const find=(t:string)=>c.filters.find((f:any)=>f.filterType===t)
 const lot=find('LOT_SIZE'),windows:Record<string,number>={}
 for(const r of x.rateLimits){
  const kind=r.rateLimitType==='ORDERS'?'order-count':r.rateLimitType==='REQUEST_WEIGHT'?'used-weight':''
  if(kind&&Number.isSafeInteger(r.limit)&&r.limit>0)windows[kind+'-'+r.intervalNum+r.interval[0].toLowerCase()]=r.limit
 }
 for(const type of ['LIMIT','MARKET','STOP_MARKET'])ensure(c.orderTypes.includes(type),'缺少所需订单类型')
 return {symbol,tick:number(find('PRICE_FILTER').tickSize).toFixed(),step:number(lot.stepSize).toFixed(),
  floor:number(find('MIN_NOTIONAL').notional).toFixed(),minQty:number(lot.minQty).toFixed(),maxQty:number(lot.maxQty).toFixed(),
  at,orderTypes:c.orderTypes,windows}
}
function minimumQty(c:Contract,price:string){
 const lots=number(c.floor).div(number(price).mul(c.step)).ceil()
 return D.max(c.minQty,lots.mul(c.step)).toFixed()
}
type Step=Parameters<TrialPort['run']>[0]
export function futuresChannel(input:Record<string,string>,db:Ledger,wire:Wire=direct,environment:'demo'|'live'='demo',bound?:string){
 ensure(['demo','live'].includes(environment))
 const allowance=sharedAllowance('binance',environment)
 wire=readingWindow(allowance.observe(wire))
 const demo=environment==='live'?'https://fapi.binance.com':'https://demo-fapi.binance.com'
// Only the public reader sees quotes. It never receives authentication headers.
async function publicData(wire:Wire,path:string,pair?:string){
 const url=route(demo,path,'GET',['GET /fapi/v1/time','GET /fapi/v1/exchangeInfo','GET /fapi/v1/ticker/24hr','GET /fapi/v1/premiumIndex'])
 const r=await wire({url:url+(pair?'?symbol='+pair:''),headers:{},method:'GET'},AbortSignal.timeout(4000))
 ensure(r.status===200&&r.body&&(!pair||r.body.symbol===pair),'行情或交易规则未取得')
 return r.body
}

 shape(input,environment==='demo'?'api secret':'api seed')
 for(const v of [input.api,environment==='demo'?input.secret:input.seed])ensure(typeof v==='string'&&/^[!-~]{8,4096}$/.test(v),'请检查模拟账户凭证')
 const account=bound??createHash('sha256').update('binance/'+environment+'/'+input.api).digest('hex').slice(0,32)
 const identity={platform:'binance',environment,account} as const
 const secret=environment==='live'?Buffer.from(input.seed,'base64'):Buffer.from(input.secret)
 ensure(environment==='demo'||secret.length===32,'签名材料格式错误')
 let api=input.api,table:any,at=0,fetching:Promise<void>|undefined
 const venues=new Map<string,{client:Binance;info:Contract}>()
 const trialOrders=new Map<string,Order>()
 async function client(g:Grant){
  ensure(g.market==='perp'&&g.environment===identity.environment&&g.platform===identity.platform&&g.account===account&&/^[A-Z0-9]{2,20}$/.test(g.symbol),'平台或合约不匹配')
  ensure(api,'已停用')
  const pair=g.symbol+'USDT'
  if(!table||Date.now()-at>=60000||Date.now()<at){
   fetching??=publicData(wire,'/fapi/v1/exchangeInfo').then(x=>{table=x;at=Date.now()}).finally(()=>{fetching=undefined})
   await fetching
  }
  const cached=venues.get(pair)
  if(cached?.info.at===at)return cached
  const info=contract(table,pair,at)
  const win=info.windows
  const config={live:environment==='live',secret:Buffer.from(secret),api,pair,grid:info.tick,orderTypes:info.orderTypes,windows:win,
   maxWeight:win['used-weight-1m'],maxOrders:win['order-count-10s']??win['order-count-1m']}
  const c:Binance=new Binance({
   time:Date.now,target:id=>{const t=trialOrders.get(id)??db.find(id);ensure(t);return t},
   feeRate:async unit=>{ensure(/^[A-Z0-9]{2,20}$/.test(unit));return (await publicData(wire,'/fapi/v1/premiumIndex',unit+'USDT')).markPrice},
   position:async grant=>{
    const x=await c.request('GET','/fapi/v3/positionRisk',{symbol:pair},undefined,true)
    ensure(Array.isArray(x)&&x.every(r=>r.symbol===pair&&r.positionSide==='BOTH')&&x.length<=1,'持仓模式不匹配')
    const n=new D(x[0]?.positionAmt??'0')
    ensure(n.isFinite());if(grant.side==='buy'?n.lt(0):n.gt(0))throw new ReversedPosition(n.abs().toFixed(),x[0]?.entryPrice)
    return n.abs().toFixed()
   },
   snapshot:async grant=>{
    const [clock,ticker,mark,wallet]=await Promise.all([publicData(wire,'/fapi/v1/time'),
     publicData(wire,'/fapi/v1/ticker/24hr',pair),publicData(wire,'/fapi/v1/premiumIndex',pair),c.request('GET','/fapi/v3/account',{},undefined,true)])
    const asset=wallet.assets.find((a:any)=>a.asset==='USDT')
    const age=Date.now()-mark.time
    ensure(Number.isSafeInteger(mark.time)&&age>=-2000&&age<=10000&&Math.abs(Date.now()-ticker.closeTime)<10000,'行情已过期')
    const r:Rules={...identity,market:'perp',symbol:grant.symbol,price:number(mark.markPrice).toFixed(),
     at:Math.min(Date.now(),mark.time),serverTime:clock.serverTime,rulesAt:info.at,tick:info.tick,step:info.step,
     minimum:info.floor,available:number(asset.availableBalance,true).toFixed(),authorized:true,tradable:true,volume:ticker.quoteVolume}
    return r
   }
  },config,wire)
  const price=number((await publicData(wire,'/fapi/v1/premiumIndex',pair)).markPrice)
  const sample=quantize(price.toFixed(),info.tick)
  const quantity=minimumQty(info,sample)
  try{await c.verify({quantity,price:sample},true)}catch(e){c.destroy();throw e}
  ensure(api,'已停用')
  const result={client:c,info}
  venues.set(pair,result)
  return result
 }
 const spot=spotChannel(input,account,db,wire,environment)
 const venue:Venue={
  funding:async(g,from,to)=>{
   const {client:c,info}=await client(g)
   const rows=await c.request('GET','/fapi/v1/income',{incomeType:'FUNDING_FEE',symbol:info.symbol,startTime:String(from),endTime:String(to),limit:'500'})
   return parseFunding(g.platform,g.symbol,rows)
  },
  snapshot:async g=>g.market==='spot'?spot.api.snapshot(g):(await client(g)).client.snapshot(g),
  liquidationPrice:async g=>{
   const {client:c}=await client(g),symbol=g.symbol+'USDT'
   const rows=await c.request('GET','/fapi/v3/positionRisk',{symbol},undefined,true)
   if(rows.length===1&&rows[0].symbol===symbol&&rows[0].positionSide==='BOTH')return rows[0].liquidationPrice
  },
  position:async g=>g.market==='spot'?spot.api.position(g):(await client(g)).client.position(g),
  isolate:async g=>(await client(g)).client.isolate(g),
  place:async(g,row,s)=>{
   if(g.market==='spot')return spot.api.place(g,row,s)
   const c=await client(g)
   if(row.intent.purpose==='open')ensure(number(row.intent.qty).gte(c.info.minQty)&&number(row.intent.qty).lte(c.info.maxQty),'交易数量超过范围')
   return c.client.place(g,row,s)
  },
  lookup:async(g,row)=>g.market==='spot'?spot.api.lookup(g,row):(await client(g)).client.lookup(g,row),
  recentExit:async(g,qty,since)=>{
   const {client:c,info}=await client(g),symbol=info.symbol
   const fills=await c.request('GET','/fapi/v1/userTrades',{symbol},undefined,true)
   const matches=fills.filter((f:any)=>f.symbol===symbol&&f.side===(g.side==='buy'?'SELL':'BUY')&&f.time>=since)
   const ids=new Set<string>()
   for(const f of matches){
    const oid=String(f.orderId)
    if(ids.has(oid))continue
    if(ids.size>=10||!/^\d+$/.test(oid))return
    const order=await c.executedOrder(symbol,oid)
    ids.add(oid)
    for(const item of matches)if(String(item.orderId)===oid)item.exitRef=order?.clientOrderId
   }
   return exitSummary(matches.map((f:any)=>({at:f.time,qty:f.qty,price:f.price,fee:f.commission,
    liquidated:/^(autoclose-|adl_autoclose)/.test(f.exitRef)})),qty,since)
  },
  inventory:async g=>{
   if(g.market==='spot')return []
   const {client:c,info}=await client(g)
   const data=await Promise.all(['openOrders','openAlgoOrders'].map(name=>c.request('GET','/fapi/v1/'+name,{symbol:info.symbol},undefined,true)))
   ensure(data.every(Array.isArray))
   return [...data[0],...data[1]].flatMap((v:any)=>{
    const id=v.clientAlgoId??v.clientOrderId
    if(typeof id!=='string'||trialOrders.has(id))return []
    const opening=!v.clientAlgoId&&v.type==='LIMIT'&&v.reduceOnly===false&&!v.closePosition&&(g.upperGuard||v.side===g.side.toUpperCase())
    return [opening&&(!db.find(id)||+v.executedQty===0)?id:{ref:id}]
   })
  },
  cancelOrphan:async(g,id)=>{
   const {client:c,info}=await client(g)
   ensure(/^ma[a-f0-9]{28}$/.test(id)&&!db.find(id))
   await c.cancelByReference(id)
  }
 }
 const channel:Channel={...identity,canSchedule:allowance.canSchedule,api:venue,async ownerProof(){
  await client(g)
  return spot.ownerProof()
 },destroy(){spot.destroy();secret.fill(0);api='';for(const v of venues.values())v.client.destroy();venues.clear()}}
 const g:Grant={...identity,market:'perp',strategy:'trial',side:'buy',version:1,hash:'0'.repeat(64),symbol:'ETH',
  leverage:1,kind:'single',capital:'0',single:'0',deviation:'0',purpose:['open','reduce','cancel','protect'],expires:0}
 let sample:{qty:string;entry:string;stop:string;away:string}|undefined,held='0'
 let post:Order|undefined,protection:Order|undefined
 const journal=trialJournal(db,g,venue,trialOrders,Date.now)
 const port:TrialPort={recover:journal.recover,
  account:identity,check:async()=>{await client(g);ensure(number(await venue.position(g),true).eq(0),'请先清理试单标的的持仓')},
  quote:async()=>{
   const {info}=await client(g),s=await venue.snapshot(g)
   const px=number(s.price),away=quantize(px.times('.96').toFixed(),s.tick),entry=quantize(px.times('1.005').toFixed(),s.tick,true)
   const qty=minimumQty(info,s.price)
   sample={entry,stop:quantize(px.times('.97').toFixed(),s.tick),away,qty}
   const spend=number(qty).mul(entry).toFixed()
   return {symbol:g.symbol,currency:'USDT',spend,maxLoss:spend,balance:s.available,at:s.at,validUntil:s.at+10000}
  },
  run:async(step:Step,ref,q)=>{
   ensure(sample&&q.symbol===g.symbol)
   const {info}=await client(g)
   const grant={...g,strategy:ref}
   const reply=(id:string,state:'resting'|'cancelled'|'filled'|'flat',qty=held)=>({step,id,state,qty})
   const put=async(i:Partial<Intent>,leg:number)=>{
    const intent:Intent={strategy:ref,symbol:g.symbol,version:1,level:leg,round:0,attempt:0,purpose:'open',price:sample!.entry,qty:sample!.qty,side:'buy',...i}
    const row:Order={intent,...identifiers(grant,intent),stamp:Date.now(),nonce:Date.now(),response:initial('sent')}
    return journal.submit(grant,row)
   }
   if(step==='post'){
    await venue.isolate!(g)
    const qty=minimumQty(info,sample.away)
    post=await put({price:sample.away,qty,orderType:'limit',tif:'GTC'},1)
    ensure(post.response.state==='pending','试挂状态异常，请核对')
    return reply(post.id,'resting')
   }
   if(step==='buy'){
    await venue.isolate!(g)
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
    const sell=await put({purpose:'reduce',side:'sell',qty:held,orderType:'market',tif:'IOC'},4)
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
