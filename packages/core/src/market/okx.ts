import {Cache,Budget,json,intervals,type Args,type Method,type Transport} from './common.js'
import {book,candles,ensure,fmt,funding,num,rawPrice,time,type Rate} from './metrics.js'

const routes=['public/time','public/instruments','public/mark-price','public/funding-rate','public/funding-rate-history','public/open-interest','market/ticker','market/books','market/candles','market/history-candles'] as const
type Route=typeof routes[number]
type Target={symbol:string,market:string}
const bars:Record<string,string>={'1m':'1m','5m':'5m','15m':'15m','1h':'1H','4h':'4H','1d':'1Dutc'}
const timestamp=(s:unknown)=>{ensure(typeof s==='string'&&/^\d{13}$/.test(s));return time(Number(s))}
const spotNote='现货没有资金费率'
export class OkxMarket {
 private readonly cache=new Cache()
 private readonly quota=new Budget(60,2000)
 private readonly limits=new Map<Route,Budget>()
 constructor(private readonly send:Transport=fetch){}
 private async get(route:Route,params:Record<string,string>,signal:AbortSignal){
  ensure(routes.includes(route))
  const budget=this.limits.get(route)??new Budget(route.includes('funding-rate')?9:18,2000)
  this.limits.set(route,budget)
  this.quota.take(1);budget.take(1)
  const url=new URL('/api/v5/'+route,'https://www.okx.com')
  url.search=new URLSearchParams(params).toString()
  const r=await this.send(url.href,{signal,method:'GET',credentials:'omit',redirect:'error'})
  if(r.status===429){this.quota.wait(3000);throw Error('欧易公开行情限流，请稍后再试')}
  const x=await json(r)
  if(x?.code==='50011'){this.quota.wait(3000);throw Error('欧易公开行情限流，请稍后再试')}
  ensure(x?.code==='0'&&Array.isArray(x.data),'欧易未返回有效行情')
  return x.data as any[]
 }
 private async resolve(t:Target,s:AbortSignal){
  const {symbol,market}=t,spot=market==='spot',instType=spot?'SPOT':'SWAP'
  ensure(/^[A-Z0-9]{1,16}$/.test(symbol)&&(spot||market==='perp'),'欧易仅支持 USDT 现货与永续')
  const instId=symbol+'-USDT'+(spot?'':'-SWAP')
  return this.cache.get('i/'+instId,60000,s,async signal=>{
   const rows=await this.get('public/instruments',{instType,instId},signal)
   const m=rows[0]
   ensure(rows.length===1&&m.instType===instType&&m.instId===instId&&m.state==='live'&&
    (spot?m.baseCcy===symbol&&m.quoteCcy==='USDT':m.ctType==='linear'&&m.settleCcy==='USDT'&&m.ctValCcy===symbol),'欧易没有可用的 '+instId)
   const unit=spot?num('1'):num(m.ctVal).mul(num(m.ctMult||'1'))
   const lot=unit.mul(num(m.lotSz)),min=unit.mul(num(m.minSz)),tick=num(m.tickSz)
   ensure(unit.gt(0)&&lot.gt(0)&&min.gt(0)&&tick.gt(0)&&lot.dp()<=12)
   return {instId,instType,unit,lot,min,tick,identity:['okx',instId,lot,min,tick].join('/'),max:spot?1:Number(m.lever)||1}
  })
 }
 private async one(route:Route,instId:string,signal:AbortSignal,params:Record<string,string>={}){
  const rows=await this.get(route,{...params,instId},signal)
  ensure(rows.length===1&&rows[0]?.instId===instId,'欧易返回了其他交易对')
  return rows[0]
 }
 private async current(id:string,s:AbortSignal){
  const f=await this.one('public/funding-rate',id,s)
  const hours=(timestamp(f.nextFundingTime)-timestamp(f.fundingTime))/3600000
  ensure(Number.isInteger(hours)&&hours>=1&&hours<=24)
  return {hours,rate:num(f.fundingRate)}
 }
 private async quote(t:Target,s:AbortSignal){
  const i=await this.resolve(t,s),symbol=i.instId
  const r=await this.one('market/ticker',symbol,s)
  const lastPrice=rawPrice(r.last),change24h=fmt(num(lastPrice).div(rawPrice(r.open24h)).minus(1))
  const common={symbol,change24h,lastPrice,oraclePrice:null,asOf:timestamp(r.ts)}
  const vol=num(r.volCcy24h)
  ensure(vol.gte(0))
  if(t.market==='spot')return {...common,turnover:fmt(vol),markPrice:null,openInterest:null,openInterestUSD:null,rate:null,hours:null,hourly:null,annualized:null,note:spotNote}
  const [m,oi,f]=await Promise.all([this.one('public/mark-price',symbol,s,{instType:i.instType}),
   this.one('public/open-interest',symbol,s,{instType:i.instType}),this.current(symbol,s)])
  const markPrice=rawPrice(m.markPx),n=num(oi.oiCcy)
  ensure(n.gte(0))
  // SWAP ticker's volCcy24h is denominated in base currency. Don't pass it off as quote volume.
  return {...common,markPrice,asOf:Math.min(common.asOf,timestamp(m.ts),timestamp(oi.ts)),turnover:fmt(vol.mul(lastPrice)),
   turnoverNote:'以最新价估算 USDT 成交额',openInterest:fmt(n),openInterestUSD:fmt(n.mul(markPrice)),notionalNote:'按标记价估算',
   rate:fmt(f.rate),hours:f.hours,hourly:fmt(f.rate.div(f.hours)),annualized:fmt(f.rate.mul(8760).div(f.hours))}
 }
 async frame(t:Target){
  const s=AbortSignal.timeout(7000),i=await this.resolve(t,s)
  const r=await this.cache.get('t/'+i.instId,1500,s,signal=>this.quote(t,signal))
  ensure(r.asOf<=Date.now()+1000&&Date.now()-r.asOf<=10000,'欧易行情已过期')
  const mark=r.markPrice??r.lastPrice
  return {symbol:t.symbol,coin:i.instId,source:'okx',market:t.market,identity:i.identity,mark,at:r.asOf,kind:'crypto',
   size:i.lot.dp(),max:i.max,step:i.tick.toFixed(),quantityStep:i.lot.toFixed(),minimum:i.min.mul(mark).toFixed(),oi:r.openInterest,
   hourlyPct:r.hourly===null?null:fmt(num(r.hourly).mul(100)),change24hPct:fmt(num(r.change24h).mul(100))}
 }
 async depth(t:Target,s=AbortSignal.timeout(6000)){
  const i=await this.resolve(t,s)
  const [r]=await this.get('market/books',{instId:i.instId,sz:'400'},s)
  const side=(rows:string[][])=>rows.map(([p,q])=>[rawPrice(p),fmt(num(q).mul(i.unit))])
  const bids=side(r.bids),asks=side(r.asks),at=timestamp(r.ts)
  const snapshot=book(bids,asks,at)
  return {at,bids,asks,source:'okx',symbol:t.symbol,market:t.market,coin:i.instId,snapshot}
 }
 // Completed UTC days only. Pagination must be contiguous to avoid silently smoothing a missing day.
 async planDays(symbol:string,s:AbortSignal){
  const day=86400000,end=Math.floor(Date.now()/day)*day
  const {instId}=await this.resolve({symbol,market:'spot'},s)
  return this.cache.get('plan/'+instId+'/'+end,3600000,s,async signal=>{
   const out:number[]=[]
   while(out.length<1096){
    const after=end-out.length*day
    const data=await this.get('market/history-candles',{instId,bar:'1Dutc',limit:String(Math.min(100,1096-out.length)),after:String(after)},signal)
    ensure(data.length>0&&data.length<=100)
    for(const bar of data){
     ensure(bar[8]==='1'&&timestamp(bar[0])===end-(out.length+1)*day)
     const price=Number(rawPrice(bar[4]))
     ensure(Number.isFinite(price)&&price>0)
     out.push(price)
    }
   }
   return out.reverse()
  })
 }
 async history(t:Target,interval:string,n=300,s=AbortSignal.timeout(6000),closed=true){
  const {instId}=await this.resolve(t,s),bar=bars[interval],step=interval==='1m'?60000:intervals[interval as keyof typeof intervals]
  ensure(typeof bar==='string'&&step>0&&n>0&&n<=300)
  const data=await this.get('market/candles',{instId,bar,limit:String(n)},s)
  const rows=data.slice().reverse().filter(row=>!closed||row[8]==='1').map(row=>{
   const start=timestamp(row[0])
   return {start,end:start+step-1,open:row[1],high:row[2],low:row[3],close:row[4],volume:t.market==='spot'?row[5]:row[6]}
  })
  ensure(rows.length>0&&rows.every((v,k)=>!k||v.start===rows[k-1].end+1),'欧易 K 线不连续')
  const now=Date.now()
  if(closed)ensure(rows.at(-1)!.end===Math.floor(now/step)*step-1,'欧易收盘数据不完整')
  return {rows,metrics:candles(rows,now,n)}
 }
 async query(method:Method,a:Args,s:AbortSignal){
  const t={market:a.market,symbol:a.coins[0]}
  if(method==='overview'){
   const all=await Promise.allSettled(a.coins.map(symbol=>this.quote({...t,symbol},s)))
   s.throwIfAborted()
   const items=all.flatMap(v=>v.status==='fulfilled'?[v.value]:[])
   if(!items.length){const first=all[0];if(first.status==='rejected')throw first.reason;throw Error('欧易现在访问不到')}
   const missing=all.flatMap((v,k)=>v.status==='rejected'?[{coin:a.coins[k],reason:'欧易行情未取得'}]:[])
   return {items,asOf:Math.min(...items.map(i=>i.asOf)),...(missing.length?{missing}:{} )}
  }
  if(method==='orderbook')return (await this.depth(t,s)).snapshot
  if(method==='candles')return (await this.history(t,a.interval,a.limit,s,false)).metrics
  ensure(method==='funding')
  if(a.market==='spot')return {...funding([],8),hours:null,declaredHours:null,note:spotNote}
  const {instId}=await this.resolve(t,s),{hours}=await this.current(instId,s)
  const rates:Rate[]=[],cut=Date.now()-a.days*86400000
  let after=''
  for(let i=0;i<8;i++){
   const page=await this.get('public/funding-rate-history',{instId,limit:'100',...(after?{after}:{})},s)
   for(const x of page){
    const ts=timestamp(x.fundingTime)
    ensure(x.instId===instId&&(!rates.length||ts<rates.at(-1)!.time))
    if(ts>=cut)rates.push({time:ts,kind:'Regular',rate:x.realizedRate||x.fundingRate})
   }
   if(page.length<100||timestamp(page.at(-1).fundingTime)<=cut)break
   after=page.at(-1).fundingTime
  }
  return funding(rates.reverse(),hours)
 }
}
