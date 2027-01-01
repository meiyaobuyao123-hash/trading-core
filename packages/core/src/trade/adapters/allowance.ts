import type {Wire} from './transport.js'

// A broker owns one meter per platform origin, independent of the user identity.
// Only the scheduler consults the meter. Safety orders, probes and reconciliation
// must never be delayed or dropped by this local admission decision.
export class TradeAllowance {
 private windows=new Map<string,{at:number;amount:number}[]>()
 private ceilings=new Map<string,number>()
 private used=new Map<string,number>()
 private remoteUntil=0
 constructor(private venue:'okx'|'hyperliquid'|'binance',private now=()=>performance.now()){}
 private charge(bucket:string,n:number,ceiling:number){
  const at=this.now()
  const q=this.windows.get(bucket)??[]
  this.ceilings.set(bucket,ceiling)
  let total=this.used.get(bucket)??0
  while(q.length&&at-q[0].at>=(this.venue==='okx'?2000:60000))total-=q.shift()!.amount
  if(n){q.push({at,amount:n});total+=n}
  this.windows.set(bucket,q)
  this.used.set(bucket,total)
  return total
 }
 canSchedule=()=>{
  if(this.now()<this.remoteUntil)return false
  for(const [k,limit] of this.ceilings)if(this.charge(k,0,limit)>=limit)return false
  return true
 }
 observe(send:Wire):Wire{
  return async(r,s)=>{
   const path=new URL(r.url).pathname
   let fills=false
   if(this.venue==='hyperliquid'){
    const type=path==='/info'?JSON.parse(r.body??'{}').type:'exchange'
    fills=type==='userFillsByTime'||type==='userFunding'
    this.charge('ip',type==='exchange'?1:type==='userRole'?60:
      ['l2Book','allMids','clearinghouseState','spotClearinghouseState','exchangeStatus','orderStatus'].includes(type)?2:20,600)
   }else if(this.venue==='binance'){
    const futures=path.startsWith('/fapi/')
    const weight=path==='/fapi/v1/income'?30:futures?(/\/(account|positionRisk|userTrades)$/.test(path)?5:1):
     (/\/(time|orderList)$/.test(path)?4:/\/order$/.test(path)?4:20)
    this.charge(futures?'fapi':'spot',weight,futures?1200:3000)
   }else{
    const key=path.slice('/api/v5/'.length)
    const half:Record<string,number>={'account/balance':5,'account/positions':5,'trade/order':30,'trade/order-algo':10,'trade/orders-pending':30,'trade/orders-algo-pending':10,'trade/fills':30,'market/tickers':10,'market/ticker':10,'public/time':5,'public/instruments':10}
    this.charge(r.method+key,1,half[key]??5)
   }
   const rep=await send(r,s)
   if(fills&&Array.isArray(rep.body))this.charge('ip',Math.ceil(rep.body.length/20),600)
   if(this.venue==='binance'&&Number(rep.headers.get('x-mbx-used-weight-1m'))>=(path.startsWith('/fapi/')?1200:3000))
    this.remoteUntil=this.now()+60000
   return rep
  }
 }
}
const budget=new Map<string,TradeAllowance>()
export function sharedAllowance(venue:'okx'|'hyperliquid'|'binance',environment:'demo'|'live'){
 const key=venue+'/'+environment
 if(!budget.has(key))budget.set(key,new TradeAllowance(venue))
 return budget.get(key)!
}
