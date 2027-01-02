import D from 'decimal.js'
import {ensure} from '../../market/metrics.js'
import {number,type Grant,type Venue} from '../types.js'
import type {Ledger} from '../ledger.js'
import {Binance} from './binance.js'
import {route,type Wire} from './transport.js'

// This reader never receives a signature. The account reader always uses the signed transport.
export function spotChannel(input:Record<string,string>,account:string,db:Ledger,wire:Wire,environment:'demo'|'live'='demo'){
 const origin=environment==='live'?'https://api.binance.com':'https://demo-api.binance.com'
async function read(wire:Wire,name:string,pair?:string){
 const url=route(origin,'/api/v3/'+name,'GET',['GET /api/v3/time','GET /api/v3/exchangeInfo','GET /api/v3/ticker/24hr'])
 const res=await wire({method:'GET',url:url+(pair?'?symbol='+pair:''),headers:{}},AbortSignal.timeout(4000))
 ensure(res.status===200&&res.body,'现货行情或规格未确认')
 return res.body
}

 let api=input.api
 const secret=environment==='live'?Buffer.from(input.seed,'base64'):Buffer.from(input.secret)
 ensure(environment==='demo'||secret.length===32,'签名材料格式错误')
 const entries=new Map<string,Promise<{venue:Binance;at:number;min:string;max:string}>>()
 const symbol=(g:Grant)=>{
  ensure(api&&g.account===account&&g.platform==='binance'&&g.environment===environment&&g.market==='spot'&&g.side==='buy'&&/^[A-Z0-9]{2,20}$/.test(g.symbol),'请核对现货市场和模拟账户')
  return g.symbol+'USDT'
 }
 const make=async(g:Grant,pair:string)=>{
  const rules=await read(wire,'exchangeInfo',pair)
  const row=rules.symbols.find((x:any)=>x.symbol===pair)
  ensure(row?.baseAsset===g.symbol&&row.quoteAsset==='USDT'&&row.status==='TRADING'&&row.isSpotTradingAllowed,'暂不支持这个现货交易对')
  const types:string[]=row.orderTypes
  ensure(types.includes('LIMIT')&&types.includes('MARKET')&&(types.includes('STOP_LOSS')||types.includes('STOP_LOSS_LIMIT')),'缺少现货保护委托类型')
  const filter=(t:string)=>row.filters.find((f:any)=>f.filterType===t)
  const lot=filter('LOT_SIZE'),tick=number(filter('PRICE_FILTER').tickSize).toFixed()
  const step=number(lot.stepSize).toFixed(),minimum=number((filter('NOTIONAL')??filter('MIN_NOTIONAL')).minNotional).toFixed()
  const at=Date.now(),windows:Record<string,number>={}
  for(const rate of rules.rateLimits){
   const kind=rate.rateLimitType==='ORDERS'?'order-count':rate.rateLimitType==='REQUEST_WEIGHT'?'used-weight':null
   if(kind&&rate.limit>0)windows[kind+'-'+rate.intervalNum+rate.interval[0].toLowerCase()]=rate.limit
  }
  const balances=async()=>{
   const {balances,canTrade}=await c.request('GET','/api/v3/account',{},undefined,true)
   ensure(canTrade===true&&Array.isArray(balances),'请核对现货账户交易权限')
   const asset=(name:string)=>balances.find((b:any)=>b.asset===name)??{free:'0',locked:'0'}
   const base=asset(g.symbol)
   return {available:number(asset('USDT').free,true).toFixed(),held:number(base.free,true).add(number(base.locked,true)).toFixed()}
  }
  const c:Binance=new Binance({
   time:Date.now,target:id=>{const t=db.find(id);ensure(t);return t},
   position:async()=> (await balances()).held,
   feeRate:async unit=>{ensure(/^[A-Z0-9]{2,20}$/.test(unit));return (await read(wire,'ticker/24hr',unit+'USDT')).lastPrice},
   snapshot:async()=>{
    const [t,m,w]=await Promise.all([read(wire,'time'),read(wire,'ticker/24hr',pair),balances()])
    ensure(m.symbol===pair&&Number.isSafeInteger(m.closeTime)&&Math.abs(Date.now()-m.closeTime)<10000,'现货行情已过期')
    return {account,platform:'binance',market:'spot',environment,symbol:g.symbol,authorized:true,tradable:true,serverTime:t.serverTime,
     at:Math.min(Date.now(),m.closeTime),rulesAt:at,tick,step,minimum,price:number(m.lastPrice).toFixed(),available:w.available,volume:m.quoteVolume}
   }
  },{pair,live:environment==='live',secret:Buffer.from(secret),api,grid:tick,orderTypes:types,oco:row.ocoAllowed===true,
   windows,maxWeight:windows['used-weight-1m'],maxOrders:windows['order-count-10s']},wire)
  try{
   const m=await read(wire,'ticker/24hr',pair)
   ensure(m.symbol===pair)
   const price=number(m.lastPrice).div(tick).floor().mul(tick)
   const quantity=D.max(number(lot.minQty),number(minimum).div(price).div(step).ceil().mul(step))
   await c.verifySpot({price:price.toFixed(),quantity:quantity.toFixed()})
   return {venue:c,at,min:lot.minQty,max:lot.maxQty}
  }catch(e){c.destroy();throw e}
 }
 async function get(g:Grant){
  const pair=symbol(g)
  const old=entries.get(pair)
  if(old){
   const value=await old
   if(value.at<=Date.now()&&Date.now()-value.at<3600000)return value
   if(entries.get(pair)!==old)return get(g)
   value.venue.destroy()
  }
  const current=make(g,pair);entries.set(pair,current)
  try{return await current}catch(e){if(entries.get(pair)===current)entries.delete(pair);throw e}
 }
 const apiPort:Venue={
  snapshot:async g=>(await get(g)).venue.snapshot(g),
  position:async g=>(await get(g)).venue.position(g),
  lookup:async(g,r)=>(await get(g)).venue.lookup(g,r),
  place:async(g,r,s)=>{
   const {venue,min,max}=await get(g)
   if(r.intent.purpose!=='cancel')ensure(number(r.intent.qty).gte(min)&&number(r.intent.qty).lte(max),'委托数量超出现货规格')
   return venue.place(g,r,s)
  }
 }
 return {api:apiPort,async ownerProof(){
  const {venue}=await get({account,platform:'binance',environment,symbol:'ETH',side:'buy',market:'spot'} as Grant)
  const {uid}=await venue.request('GET','/api/v3/account',{},undefined,true)
  ensure(Number.isSafeInteger(uid)&&uid>0||typeof uid==='string'&&/^[0-9]{1,32}$/.test(uid),'无法确认同一账户')
  return String(uid)
 },destroy(){api='';secret.fill(0);for(const p of entries.values())void p.then(v=>v.venue.destroy(),()=>{});entries.clear()}}
}
