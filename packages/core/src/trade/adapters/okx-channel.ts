import {parseFunding} from '../funding.js'
import {sharedAllowance} from './allowance.js'
import {readingWindow} from './read-window.js'
import {exitSummary,ReversedPosition} from './exit.js'
import {createHash} from 'node:crypto'
import D from 'decimal.js'
import {ensure} from '../../market/metrics.js'
import {number,shape,type Grant,type Order,type Venue} from '../types.js'
import type {Ledger} from '../ledger.js'
import type {Channel} from '../session.js'
import {demoTrial} from './demo-trial.js'
import {Okx} from './okx.js'
import {route,type Wire} from './transport.js'

// Public quotes use a separate fixed reader. It has no reference to the authenticated adapter.
async function publicRows(wire:Wire,kind:'time'|'instruments'|'tickers',instType?:string,instId?:string){
 const path=kind==='tickers'?'/api/v5/market/tickers':'/api/v5/public/'+kind
 const url=route('https://www.okx.com',path,'GET',['GET /api/v5/public/time','GET /api/v5/public/instruments','GET /api/v5/market/tickers'])
 const qs=instType?'?'+new URLSearchParams({instType,...(instId?{instId}:{})}):''
 const r=await wire({method:'GET',url:url+qs,headers:{'x-simulated-trading':'1'}},AbortSignal.timeout(4500))
 ensure(r.status===200&&r.body?.code==='0'&&Array.isArray(r.body.data),'未取得平台行情')
 return r.body.data as any[]
}
export function okxChannel(input:Record<string,string>,db:Ledger,transport:Wire,environment:'demo'|'live'='demo',bound?:string){
 ensure(['demo','live'].includes(environment))
 shape(input,'api secret passphrase')
 for(const v of [input.api,input.secret,input.passphrase])ensure(typeof v==='string'&&/^[!-~]{8,4096}$/.test(v),'请检查模拟账户凭证')
 const identity={platform:'okx',environment,account:bound??createHash('sha256').update('okx/'+environment+'/'+input.api).digest('hex').slice(0,32)} as const
 const allowance=sharedAllowance('okx',environment)
 transport=readingWindow(allowance.observe(transport))
 const last='last-auth/'+environment+'/'+identity.account
 const seed=Buffer.from(input.secret)
 let api=input.api,pass=input.passphrase,until=0
 const trials=new Map<string,Order>()
 const wire:Wire=async(req,signal)=>{
  ensure(Date.now()>=until,'平台限流中')
  if(environment==='live')delete req.headers['x-simulated-trading']
  const r=await transport(req,signal)
  if(r.status===429||['50011','50061'].includes(r.body?.code)){
   const delay=Number(r.headers.get('retry-after'))
   until=Date.now()+1000*(Number.isFinite(delay)&&delay>=1?delay:2)
   throw Error('平台限流中')
  }
  if(req.headers['OK-ACCESS-SIGN']&&r.status===200&&r.body?.code==='0'){
   const t=Date.now()
   if(t-(db.get<number>(last)??0)>60000)db.set(last,t)
  }
  return r
 }
 const cache=new Map<string,ReturnType<typeof make>>()
 async function make(instId:string,perp:boolean){
  const instType=perp?'SWAP':'SPOT'
  const meta=(await publicRows(wire,'instruments',instType,instId)).find(x=>x.instId===instId)
  const coin=instId.split('-')[0],at=Date.now()
  ensure(meta?.state==='live'&&meta.instType===instType&&(perp?
    meta.ctType==='linear'&&meta.ctValCcy===coin&&meta.settleCcy==='USDT':meta.quoteCcy==='USDT'&&meta.baseCcy===coin),'不支持该标的')
  const ct=number(perp?meta.ctVal:'1'),tick=number(meta.tickSz).toFixed()
  const step=ct.times(number(meta.lotSz)).toFixed(),min=ct.times(number(meta.minSz))
  const balance=async()=>{
   const data=await c.request('GET','/api/v5/account/balance',{ccy:'USDT,'+coin})
   ensure(Array.isArray(data.details))
   const asset=(k:string)=>data.details.find((x:any)=>x.ccy===k)
   return {cash:number(asset('USDT')?.availBal??'0',true).toFixed(),held:number(asset(coin)?.cashBal??'0',true).toFixed()}
  }
  const c:Okx=new Okx({
   time:Date.now,target:id=>{const o=trials.get(id)??db.find(id);ensure(o);return o},
   position:async g=>{
    if(!perp)return (await balance()).held
    const rows=await c.request('GET','/api/v5/account/positions',{instId},undefined,undefined,true)
    ensure(rows.length<=1&&rows.every((r:any)=>r.instId===instId&&r.posSide==='net'&&r.mgnMode==='isolated'),'持仓模式不匹配')
    const q=new D(rows[0]?.pos??0)
    ensure(q.isFinite());if(g.side==='buy'?q.lt(0):q.gt(0))throw new ReversedPosition(q.abs().mul(ct).toFixed(),rows[0]?.avgPx)
    return q.abs().mul(ct).toFixed()
   },
   snapshot:async()=>{
    const [time,rows,w]=await Promise.all([publicRows(wire,'time'),publicRows(wire,'tickers',instType),balance()])
    const t=rows.find(r=>r.instId===instId)
    ensure(t&&Math.abs(Date.now()-Number(t.ts))<=10000,'平台行情已过期')
    const px=number(t.last)
    return {...identity,symbol:coin,market:perp?'perp':'spot',tick,step,minimum:min.mul(px).toFixed(),tradable:true,
     at:Math.min(Date.now(),Number(t.ts)),rulesAt:at,serverTime:Number(time[0]?.ts),price:px.toFixed(),authorized:true,available:w.cash,
     volume:number(t.volCcy24h).mul(perp?px:1).toFixed()}
   }
  },{symbol:instId,live:environment==='live',api,secret:Buffer.from(seed),pass,ctVal:ct.toFixed(),min:meta.minSz,lot:meta.lotSz,ipBound:false,lastUse:0},wire)
  try{await c.verify();return {c,at,min,ct,instId}}catch(e){c.destroy();throw e}
 }
 async function client(g:Grant){
  ensure(g.platform==='okx'&&g.environment===environment&&g.account===identity.account&&['spot','perp'].includes(g.market)&&/^[A-Z0-9]{1,22}$/.test(g.symbol))
  const id=g.symbol+'-USDT'+(g.market==='perp'?'-SWAP':'')
  const existing=cache.get(id)
  if(existing){
   const item=await existing
   if(Date.now()>=item.at&&Date.now()-item.at<60000)return item
   if(cache.get(id)!==existing)return client(g)
   item.c.destroy()
  }
  const p=make(id,g.market==='perp');cache.set(id,p)
  try{return await p}catch(e){cache.delete(id);throw e}
 }
 const venue:Venue={
  funding:async(g,from,to)=>{
   const {c,instId}=await client(g)
   const rows=await c.request('GET','/api/v5/account/bills',{instType:'SWAP',instId,type:'8',begin:String(from),end:String(to),limit:'100'},undefined,undefined,true)
   return parseFunding(g.platform,g.symbol,rows)
  },
  inventory:async g=>{
   const {instId,c}=await client(g)
   const [orders,guards]=await Promise.all(['orders-pending','orders-algo-pending'].map(name=>
    c.request('GET','/api/v5/trade/'+name,{instId,...(name==='orders-pending'?{}:{ordType:'conditional'})},undefined,undefined,true)))
   ensure(Array.isArray(orders)&&Array.isArray(guards)&&orders.length<100&&guards.length<100,'委托列表需要分页，请核对')
   const out:(string|{ref:string})[]=[]
   for(const x of [...orders,...guards]){
    const id=x.algoClOrdId||x.clOrdId
    if(x.instId!==instId||!/^ma[a-f0-9]{28}$/.test(id)||trials.has(id))continue
    const opening=!x.algoClOrdId&&x.ordType==='limit'&&![true,'true'].includes(x.reduceOnly)&&(g.market==='perp'||x.side==='buy')
    out.push(opening&&(!db.find(id)||x.state==='live'&&+x.accFillSz===0)?id:{ref:id})
   }
   return out
  },
  cancelOrphan:async(g,id)=>{
   const {instId,c}=await client(g)
   ensure(/^ma[a-f0-9]{28}$/.test(id)&&!db.find(id))
   const res=await c.cancelBoundOrder(instId,id)
   ensure(res?.sCode==='0','平台未确认撤销')
  },
  snapshot:async g=>(await client(g)).c.snapshot(g),
  liquidationPrice:async g=>{
   const {c,instId}=await client(g)
   const rows=await c.request('GET','/api/v5/account/positions',{instId},undefined,undefined,true)
   if(rows.length===1&&rows[0].instId===instId&&rows[0].posSide==='net')return rows[0].liqPx
  },
  position:async g=>(await client(g)).c.position(g),
  recentExit:async(g,qty,since)=>{
   const {c,ct,instId}=await client(g)
   const rows=await c.request('GET','/api/v5/trade/fills',{instType:'SWAP',instId},undefined,undefined,true)
   const out=[]
   for(const f of rows){
    if(f.instId!==instId||f.side===g.side||Number(f.ts)<since)continue
    if(out.length>=10)return
    const order=await c.executedOrder(instId,String(f.ordId))
    ensure(order?.instId===instId&&String(order?.ordId)===String(f.ordId),'平仓成交与委托不一致')
    out.push({at:Number(f.fillTime||f.ts),qty:number(f.fillSz).mul(ct).toFixed(),price:f.fillPx,fee:f.fee,
     liquidated:['full_liquidation','partial_liquidation','adl','liquidation'].includes(order?.category)})
   }
   return exitSummary(out,qty,since)
  },
  isolate:async g=>(await client(g)).c.isolate(g),
  lookup:async(g,r)=>(await client(g)).c.lookup(g,r),
  place:async(g,r,s)=>{
   const {c,min}=await client(g)
   if(r.intent.purpose!=='cancel')ensure(number(r.intent.qty).gte(min),'小于最小数量')
   return c.place(g,r,s)
  }
 }
 const channel:Channel={...identity,canSchedule:allowance.canSchedule,api:venue,async ownerProof(){
  const {c}=await client({...identity,symbol:'ETH',side:'buy',market:'spot'} as Grant)
  const x=await c.request('GET','/api/v5/account/config',{})
  ensure(typeof x.uid==='string'&&/^[0-9]{1,32}$/.test(x.uid),'无法确认同一账户')
  return x.uid
 },credentialDays(){
  const t=db.get<number>(last)
  return t&&Date.now()>=t?Math.floor((Date.now()-t)/86400000):undefined
 },destroy(){api=pass='';seed.fill(0);for(const p of cache.values())void p.then(x=>x.c.destroy(),()=>{});cache.clear()}}
 return demoTrial(channel,trials,db)
}
