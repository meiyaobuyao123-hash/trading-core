import D from 'decimal.js'
import {ensure} from '../market/metrics.js'
import type {Tick} from './program.js'
import type {Watch,Sample} from './watch.js'
type Field=Record<string,any>
export type Clause={above?:boolean;price?:number;time?:number;metric?:string;window?:string}
export type Reading={at:number;value:string;close?:number;average?:string}
const windows:Record<string,number>={'5m':300000,'15m':900000,'1h':3600000,'4h':14400000,'1d':86400000}
const bars=['change_window','rsi14','ema20_cross','ema50_cross','volume_ratio']
const decimal=(v:unknown)=>{
 ensure((typeof v==='number'||typeof v==='string')&&String(v).length<=64&&Number.isFinite(Number(v))&&/^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(String(v)),'指标数据缺失')
 return new D(v)
}
export function clause(c:Field,f:Field):Clause {
 const {metric,compare}=c
 ensure(!c.source&&(!c.symbol||c.symbol===f.symbol)&&(!c.market||c.market===f.market),'执行信号仅限本平台本标的')
 if(metric==='time'){const time=Date.parse(c.time);ensure(Number.isFinite(time),'时间无效');return {time}}
 ensure(['above','below'].includes(compare)&&['price','funding_hourly','change_24h','open_interest_1h','position_pnl','liquidation_distance',...bars].includes(metric),'信号指标或比较方向无效')
 ensure(f.market!=='spot'||!['funding_hourly','liquidation_distance','open_interest_1h'].includes(metric),'现货没有这项指标')
 const price=c.value,above=compare==='above'
 if(!metric.startsWith('ema'))ensure(Number.isFinite(price)&&(metric!=='price'||price>0),'比较数值无效')
 if(metric==='price')return {price,above}
 const window=c.window??'1h'
 if(bars.includes(metric))ensure(Object.hasOwn(windows,window),'指标周期无效')
 return {metric,above,...(metric.startsWith('ema')?{}:{price}),...(bars.includes(metric)?{window}:{})}
}
const oi=new Map<string,{at:number;v:string}[]>()
export async function observe(t:Tick,source:{feed:(f:Field)=>Promise<Sample>;watch:Pick<Watch,'history'>}):Promise<Reading[]|null>{
 try{
  const f={symbol:t.symbol,market:t.market,source:t.platform}
  // A quote alone does not contain optional funding, ticker or OI columns on Binance.
  // Group equal requests, never infer a missing column from another venue.
  const samples=new Map<string,Promise<Sample>>()
  function sample(m:string){
   const metric=['funding_hourly','change_24h','open_interest_1h'].includes(m)?m:'price'
   if(!samples.has(metric))samples.set(metric,source.feed({...f,metric}))
   return samples.get(metric)!
  }
  const series=new Map<string,ReturnType<Watch['history']>>()
  return await Promise.all(t.program.terms!.map(async c=>{
   const m=c.metric
   if(!m||m==='position_pnl'||m==='liquidation_distance'){
    const v=c.time!=null?t.at:!m?t.price:m==='position_pnl'?t.positionPnl:t.distance
    return {at:t.at,value:decimal(v).toFixed()}
   }
   const q=await sample(m),at=q.at
   ensure(q.source===t.platform&&Math.abs(at-t.at)<60000,'数据来源或时间不符')
   if(m==='funding_hourly'||m==='change_24h')return {at,value:decimal(m==='funding_hourly'?q.hourlyPct:q.change24hPct).toFixed()}
   if(m==='open_interest_1h'){
    const key=[f.source,f.market,f.symbol].join('/'),v=decimal(q.oi)
    const list=(oi.get(key)??[]).filter(a=>at-a.at<=3660000&&at>=a.at)
    if(!list.length||at-list.at(-1)!.at>=15000)list.push({at,v:v.toFixed()})
    oi.set(key,list)
    const old=list.find(a=>at-a.at>=3600000)
    ensure(old&&decimal(old.v).gt(0),'正在积累一小时持仓量')
    return {at,value:v.div(old.v).minus(1).mul(100).toFixed()}
   }
   const step=m==='change_window'?(c.window==='1d'?300000:60000):windows[c.window!]
   const interval=m==='change_window'?(step===60000?'1m':'5m'):c.window!
   if(!series.has(interval))series.set(interval,source.watch.history({...f,metric:m,window:interval},q,interval==='1m'))
   const history=await series.get(interval)!
   const {bars:b,indicators:ind}=history
   const done=b.filter(a=>a.end<t.at)
   const last=done.at(-1)!
   ensure(last&&last.end<t.at&&last.end>=t.at-step&&last.end-last.start+1===step,'缺少最近收盘价')
   const base={at,close:last.end}
   if(m==='change_window'){
    const prior=done.find(a=>a.end===last.end-windows[c.window!])
    ensure(prior,'行情有缺口')
    return {...base,value:decimal(last.close).div(decimal(prior.close)).minus(1).mul(100).toFixed()}
   }
   const computedAt='asOf' in history?history.asOf:b.at(-1)?.end
   ensure(computedAt===last.end&&ind,'指标尚未收盘')
   if(m.startsWith('ema'))return {...base,value:decimal(last.close).toFixed(),average:decimal(ind[m.split('_')[0]]).toFixed()}
   return {...base,value:decimal(ind[m==='rsi14'?'rsi14':'volumeRatio']).toFixed()}
  }))
 }catch{return null}
}
// Price, time, position data and order terms come from the immutable offer.
export function compare(t:Tick,readings:Reading[],now:number){
 const terms=t.program.terms!
 ensure(Array.isArray(readings)&&terms.length===readings.length,'缺少条件数据')
 const hits=terms.map((c,i)=>{
  const r=readings[i],m=c.metric
  ensure(r&&Number.isSafeInteger(r.at)&&r.at<=now&&now-r.at<=60000&&Math.abs(t.at-r.at)<=60000,'条件数据已过期')
  const v=decimal(r.value)
  if(!m||m==='position_pnl'||m==='liquidation_distance'){
   const expected=c.time!=null?t.at:!m?t.price:m==='position_pnl'?t.positionPnl:t.distance
   ensure(r.at===t.at&&v.eq(decimal(expected)),'价格、时间或持仓指标不匹配')
  }
  if(c.time!=null)return t.at>=c.time
  if(m&&bars.includes(m)){
   const size=m==='change_window'?(c.window==='1d'?300000:60000):windows[c.window!]
   ensure(r.close!=null&&Number.isSafeInteger(r.close)&&r.close<t.at&&r.close>=t.at-size&&(r.close+1)%size===0,'K 线未收盘或已过期')
  }
  const threshold=m?.startsWith('ema')?decimal(r.average):decimal(c.price)
  return c.above?v.gt(threshold):v.lt(threshold)
 })
 return t.program.any?hits.some(Boolean):hits.every(Boolean)
}
