import Decimal from 'decimal.js'
import {ensure} from '../market/metrics.js'
import type {Fields} from './evidence.js'

export type Stamp = {
  source:string; symbol:string; market:string; at:number; coin?:string
}
export type Binding = Readonly<Pick<Stamp,'source'|'symbol'|'market'|'coin'>>
export function executionVenue(source:string,symbol:string,market:string,coin=symbol):Binding {
  ensure(source==='hyperliquid' && /^[a-zA-Z0-9_.-]{1,24}$/.test(symbol),'不能更换执行平台或品种')
  ensure(market==='perp' ? coin===symbol : market==='spot' && /^@\d{1,9}$/.test(coin),'交易对与市场不匹配')
  return Object.freeze({source,symbol,market,coin})
}
export function assertStamp(binding:Binding,frame:Stamp,now:number){
  ensure(frame.source===binding.source && frame.symbol===binding.symbol && frame.market===binding.market &&
    (frame.coin??frame.symbol)===binding.coin,'交易对或行情来源不符')
  ensure(Number.isSafeInteger(frame.at)&&frame.at<=now&&now-frame.at<=10000,'行情已过期')
}
export function assertQuote(binding:Binding,quote:Stamp&{mark:string},now:number){
  assertStamp(binding,quote,now)
  ensure(typeof quote.mark==='string'&&Number.isFinite(+quote.mark)&&+quote.mark>0,'标记价无效')
}

// Recheck the whole observation after the last await, before stop or fill logic.
// Only the exchange adapter resolves the actual instrument (e.g. @151).
export function assertObservation(binding:Binding,quote:Stamp&{mark:string},depth:Stamp|undefined,now:number){
  assertQuote(binding,quote,now)
  if(depth)assertStamp(binding,depth,now)
}
export function paperObservation(fields:Fields,quote:Fields,depth?:Fields,pinned?:Binding){
  if(pinned)ensure(pinned.source===quote.source&&pinned.symbol===fields.symbol&&pinned.market===fields.market,'已确认的行情来源不能更改')
  if(quote.source==='okx'){
    ensure(fields.source==='okx'&&['perp','spot'].includes(fields.market),'欧易纸面成交不支持此来源')
    const b=pinned??{source:'okx',market:fields.market,symbol:fields.symbol,coin:fields.symbol+'-USDT'+(fields.market==='spot'?'':'-SWAP')}
    assertObservation(b,quote as Stamp&{mark:string},depth as Stamp|undefined,Date.now())
    return b
  }
  if(quote.source!=='hyperliquid')return
  // Untagged historical paper-only snapshots carry no venue instrument ID.
  // Never synthesize a missing tag for a tagged snapshot or its book.
  if(!pinned && !('symbol' in quote) && !('market' in quote) && !depth?.source && !depth?.coin && !depth?.market && depth?.at==null)return
  const b=pinned??executionVenue(fields.source??'hyperliquid',fields.symbol,fields.market,quote.coin)
  const book=depth&&{source:depth.source,symbol:depth.symbol??(b.market==='perp'?depth.coin:undefined),market:depth.market,coin:depth.coin,at:depth.at}
  assertObservation(b,quote as Stamp&{mark:string},book,Date.now())
  return b
}

export function crossedStop(side:'long'|'short',price:Decimal.Value,stop:Decimal.Value){
  return side==='long'?new Decimal(price).lte(stop):new Decimal(price).gte(stop)
}

// Host-owned, venue-bound decisions. No IPC route, user-supplied quote or
// network order client. The settlement side must independently check limits.
export interface VenueFeed {
  readonly source:'hyperliquid'
  quote(binding:Binding):Promise<Stamp&{mark:string}>
  depth(binding:Binding):Promise<Stamp>
}
export class BoundExecution {
  readonly binding:Binding
  private generation=0
  private last=-1
  private disconnected=false
  constructor(private feed:VenueFeed, symbol:string, market:string, coin:string,
    private readonly reconcile:()=>Promise<boolean>) {
    this.binding=executionVenue(feed.source,symbol,market,coin)
  }
  interrupt(){
    this.generation++
    this.disconnected=true
    this.last=Math.max(this.last,Date.now())
  }
  private async observe(){
    const generation=++this.generation
    const b=this.binding
    try{
      ensure(this.feed.source===b.source,'执行平台已变化')
      const q=Object.freeze({...await this.feed.quote(b)})
      assertQuote(b,q,Date.now())
      ensure(q.at>this.last && generation===this.generation,'行情已失效')
      const book=Object.freeze({...await this.feed.depth(b)})
      if(this.disconnected)ensure(await this.reconcile(),'中断后尚未对账')
      ensure(generation===this.generation && this.feed.source===b.source,'行情中断')
      assertObservation(b,q,book,Date.now())
      this.disconnected=false
      this.last=q.at
      return {quote:q,book,generation}
    }catch(e){
      if(generation===this.generation)this.interrupt()
      throw e
    }
  }
  async protect<T>(side:'long'|'short',stop:string,reduce:(q:Readonly<Stamp&{mark:string}>)=>T){
    ensure((side==='long'||side==='short')&&Number.isFinite(+stop)&&+stop>0,'止损条件无效')
    return this.decide(q=>{
      if(crossedStop(side,q.mark,stop))return reduce(q)
    })
  }
  async decide<T>(apply:(q:Readonly<Stamp&{mark:string}>)=>T){
    const {quote,book,generation}=await this.observe()
    ensure(!this.disconnected && generation===this.generation,'行情中断')
    assertObservation(this.binding,quote,book,Date.now())
    return apply(quote)
  }
}

