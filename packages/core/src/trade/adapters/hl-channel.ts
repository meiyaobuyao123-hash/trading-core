import {exitSummary,ReversedPosition} from './exit.js'
import {createHash} from 'node:crypto'
import D from 'decimal.js'
import {ensure} from '../../market/metrics.js'
import {number,shape,type Grant,type Order,type Venue} from '../types.js'
import type {Ledger} from '../ledger.js'
import type {Channel} from '../session.js'
import {demoTrial} from './demo-trial.js'
import {Hyperliquid,address} from './hyperliquid.js'
import {route,AccountUnavailable,type Wire} from './transport.js'

export function hlTick(price:string,sz:number,spot:boolean){
 const p=number(price)
 ensure(Number.isInteger(sz)&&sz>=0&&sz<=(spot?8:6))
 return new D(10).pow(-Math.max(0,Math.min((spot?8:6)-sz,4-p.e!))).toFixed()
}
export function hyperliquidChannel(input:Record<string,string>,db:Ledger,transport:Wire){
 shape(input,'owner seed')
 const owner=input.owner.toLowerCase(),key=Buffer.from(input.seed,'base64')
 ensure(key.length===32&&/^0x[\da-f]{40}$/.test(owner)&&address(key)!==owner,'仅允许独立的 API 钱包')
 const identity={platform:'hyperliquid',environment:'demo',account:createHash('sha256').update('hyperliquid/demo/'+owner+'/'+address(key)).digest('hex').slice(0,32)} as const
 let until=0
 const wire:Wire=async(r,s)=>{
  ensure(Date.now()>=until,'平台限流中')
  const ans=await transport(r,s)
  if(ans.status===429){
   const wait=Number(ans.headers.get('retry-after'))
   until=Date.now()+1000*(Number.isFinite(wait)&&wait>=1?wait:2)
   throw Error('平台限流中')
  }
  if(ans.status===401||ans.status===403)throw new AccountUnavailable()
  return ans
 }
 async function info(type:'spotMetaAndAssetCtxs'|'metaAndAssetCtxs'|'clearinghouseState'|'spotClearinghouseState'|'l2Book'|'userFills',coin?:string){
  const req=type==='l2Book'?{type,coin}:type.endsWith('State')||type==='userFills'?{type,user:owner}:{type}
  const r=await wire({url:route('https://api.hyperliquid-testnet.xyz','/info','POST',['POST /info']),method:'POST',
   headers:{'Content-Type':'application/json'},body:JSON.stringify(req)},AbortSignal.timeout(5000))
  ensure(r.status===200,'平台请求失败')
  return r.body
 }
 const trials=new Map<string,Order>()
 const cache=new Map<string,ReturnType<typeof make>>()
 async function resolve(g:Grant){
  const spot=g.market==='spot'
  const [meta,contexts]=await info(spot?'spotMetaAndAssetCtxs':'metaAndAssetCtxs')
  const universe=meta.universe as any[]
  let asset:number,szDecimals:number,token=g.symbol,coin=token,index:number
  if(spot){
   const byId=(n:number)=>meta.tokens.find((t:any)=>t.index===n)
   const pairs=universe.filter(u=>byId(u.tokens[1])?.name==='USDC'&&[g.symbol,'U'+g.symbol].includes(byId(u.tokens[0])?.name))
   ensure(pairs.length===1,'没有唯一的现货交易对')
   const pair=pairs[0],base=byId(pair.tokens[0])
   asset=10000+pair.index;coin=pair.name;token=base.name;szDecimals=base.szDecimals
   index=contexts.findIndex((v:any)=>v.coin===coin)
  }else{
   asset=index=universe.findIndex(u=>u.name===token&&!u.isDelisted)
   szDecimals=universe[index]?.szDecimals
  }
  ensure(index>=0&&Number.isSafeInteger(asset)&&asset>=0&&Number.isInteger(szDecimals),'交易对不存在')
  const price=number(contexts[index].markPx).toFixed()
  return {asset,szDecimals,coin,token,price,tick:hlTick(price,szDecimals,spot)}
 }
 async function make(g:Grant){
  const m=await resolve(g),spot=g.market==='spot',at=Date.now()
  const balance=async()=>{
   if(spot){
    const {balances}=await info('spotClearinghouseState')
    const cash=balances.find((b:any)=>b.coin==='USDC')
    const held=balances.find((b:any)=>b.coin===m.token)
    return {available:cash?number(cash.total,true).sub(number(cash.hold,true)).toFixed():'0',qty:number(held?.total??'0',true).toFixed()}
   }
   const data=await info('clearinghouseState')
   const p=data.assetPositions.find((v:any)=>v.position.coin===m.token)?.position
   const qty=new D(p?.szi??0)
   ensure(qty.isFinite()&&(!p||qty.isZero()||p.leverage?.type==='isolated'),'请先处理非逐仓持仓')
   return {qty:qty.toFixed(),entry:p?.entryPx,available:number(data.withdrawable,true).toFixed()}
  }
  const c=new Hyperliquid({time:Date.now,target:id=>{const r=trials.get(id)??db.find(id);ensure(r);return r},
   position:async h=>{
    const a=await balance(),p=new D(a.qty)
    ensure(p.isFinite());if(!spot&&(h.side==='buy'?p.lt(0):p.gt(0)))throw new ReversedPosition(p.abs().toFixed(),'entry' in a?a.entry:undefined)
    return p.abs().toFixed()
   },snapshot:async h=>{
    const [fresh,book,w]=await Promise.all([resolve(h),info('l2Book',m.coin),balance()])
    ensure(m.asset===fresh.asset&&m.coin===fresh.coin&&fresh.szDecimals===m.szDecimals&&book.coin===m.coin&&Number.isSafeInteger(book.time),'行情或交易规则不符')
    return {...identity,market:h.market,symbol:h.symbol,price:fresh.price,at:Math.min(Date.now(),book.time),serverTime:book.time,
     rulesAt:at,tick:fresh.tick,step:new D(10).pow(-fresh.szDecimals).toFixed(),available:w.available,tradable:true,minimum:'10',authorized:true}
   }
  },owner,Buffer.from(key),false,{asset:m.asset,szDecimals:m.szDecimals,symbol:g.symbol},wire)
  try{await c.verify();return {at,c}}catch(e){c.destroy();throw e}
 }
 async function resolveVenue(g:Grant):Promise<Hyperliquid>{
  ensure(g.platform===identity.platform&&g.environment==='demo'&&g.account===identity.account&&['spot','perp'].includes(g.market))
  const id=g.market+'/'+g.symbol
  const prior=cache.get(id)
  if(prior){
   const {at,c}=await prior
   if(Date.now()>=at&&Date.now()-at<3600000)return c
   if(cache.get(id)!==prior)return resolveVenue(g)
   c.destroy()
  }
  const p=make(g);cache.set(id,p)
  try{return (await p).c}catch(e){cache.delete(id);throw e}
 }
 const api:Venue={
  snapshot:async g=>(await resolveVenue(g)).snapshot(g),position:async g=>(await resolveVenue(g)).position(g),
  place:async(g,r,s)=>(await resolveVenue(g)).place(g,r,s),lookup:async(g,r)=>(await resolveVenue(g)).lookup(g,r),
  recentExit:async(g,qty,since)=>{
   const rows=await info('userFills')
   const fills=rows.filter((f:any)=>f.coin===g.symbol&&f.side===(g.side==='buy'?'A':'B')&&/Close|Liquidat/i.test(f.dir))
   return exitSummary(fills.map((f:any)=>({at:f.time,qty:f.sz,price:f.px,fee:f.fee,
    liquidated:!!f.liquidation||/Liquidat/i.test(f.dir)})),qty,since)
  },
  leverage:async(g,n)=>(await resolveVenue(g)).leverage(g,n)
 }
 const channel:Channel={...identity,api,destroy(){key.fill(0);for(const p of cache.values())void p.then(x=>x.c.destroy(),()=>{});cache.clear()}}
 return demoTrial(channel,trials,'USDC',()=>{
  const k='nonce/hyperliquid/demo/'+identity.account
  const v=Math.max(Date.now(),(db.get<number>(k)??0)+1)
  db.set(k,v);return v
 })
}
