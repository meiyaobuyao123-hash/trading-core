import {AllMarkets} from './all.js';
import {Cache} from '../common.js';
import {check} from './policy.js';
import {num,fmt,rawPrice,time,candles} from '../metrics.js';
import {identify,choose,label,type Pair} from './catalog.js';
import {pct} from './format.js';
import {session,possibleSplit} from './session.js';
import {list,empty} from './quotes.js';

type Request={symbol:string,market:'spot'|'perp',metric?:string,window?:string,regularHoursOnly?:boolean,created?:number};
export class Monitor extends AllMarkets{
 private frames=new Cache();
 async lookup(f:Request,s:AbortSignal){
  check(['spot','perp'].includes(f.market),'只支持币安永续和现货');
  const table=await this.catalog.get(f.market==='spot'?'spot':'usdm',s,true);check(!table.stale,'品种表过期');
  const name=label(f.symbol).toUpperCase();
  const exact=table.rows.find(p=>p.symbol===name&&p.market===f.market);
  if(exact)return exact;
  if(f.market==='spot'&&name.endsWith('USDT')){
   // symbolStatus=TRADING intentionally omits suspended pairs.
   const candidates=await this.wire.get('spot','exchangeInfo',{permissions:'TRD_GRP_261',showPermissionSets:'false'},empty,s,true);
   if(list(candidates.symbols).some(p=>p.symbol===name&&p.status==='BREAK'))throw Error('股票代币暂停交易')
  }
  return choose(table.rows,name,f.market)
 }
 async paperDepth(f:Request,s:AbortSignal){
   const p=await this.lookup(f,s)
   check(p.kind==='crypto'&&p.status==='TRADING'&&p.paper&&p.symbol===f.symbol+'USDT','规格不可用')
   const levels=await this.load(p,'depth',{symbol:p.symbol,limit:500},s,true)
   const side=(r:any)=>list(r).slice(0,30).map(v=>{check(Array.isArray(v)&&v.length>=2&&num(v[0]).gt(0)&&num(v[1]).gt(0));return [String(v[0]),String(v[1])]})
   return {identity:identify(p),source:'binance',bids:side(levels.bids),asks:side(levels.asks)}
 }
 async sample(f:Request,s=AbortSignal.timeout(8500)){
  let p:Pair;
  try{p=await this.lookup(f,s)}catch(e){
    const reason=(e as Error).message;
    if(reason.includes('暂停交易'))return {status:'已暂停',source:'binance'};
    if(reason.includes('未找到'))return {status:'品种下线或更名',source:'binance'};
    throw e
  }
  const source='binance',symbol=p.symbol,identity=identify(p);
  if(p.status!=='TRADING')return {source,status:/SETTL|DELIST|EXPIR|DELIVER/.test(p.status)?'结算或下线':'已暂停'};
  const spot=p.market==='spot';
  const [clock,row,tick,oi,interval]=await Promise.all([
   p.region?this.schedule(s).catch(()=>undefined):null,
   spot?this.frames.get('last',5000,s,async x=>list(await this.load(p,'ticker/price',{},x,true))).then(rows=>rows.find((r:any)=>r.symbol===symbol)):this.mark(p,s,true),
   f.metric==='change_24h'?this.load(p,'ticker/24hr',{},s,true).then(rows=>list(rows).find(r=>r.symbol===symbol)):null,
   f.metric==='open_interest_1h'?this.frames.get('interest:'+symbol,60000,s,x=>this.load(p,'openInterest',{symbol},x,true)):null,
   !spot&&(f.metric==='funding_hourly'||f.metric==='simulation')?this.period(p,s,true):null
  ]);
  check(row&&row.symbol===symbol,'缺少最新价格');
  const mark=rawPrice(spot?row.price:row.markPrice);
  const at=spot?Date.now():time(row.time);
  const now=Date.now(),hours=session(clock??undefined,p.region,now);
  check(Math.abs(now-at)<15000,'本机时间与行情时间不符');
  let exRight=false;
  if(f.created&&p.kind==='stock'){
    const daily=await this.bars(p,'1d',Math.min(94,Math.ceil((now-f.created)/86400000)+2),s,{},true);
    exRight=possibleSplit(daily)||daily[0].start>f.created;
  }
  return {source,symbol,kind:p.kind,region:p.region,identity,mark,at,size:0,...(f.metric==='simulation'?p.paper:{}),session:hours.session,
   sampleAt:spot?this.sequence(row):at,exRight,
   ...(tick?{change24hPct:fmt(num(tick.priceChangePercent))}:{}),...(oi?{oi:fmt(num(oi.openInterest))}:{}),
   ...(interval?{hourlyPct:pct(num(row.lastFundingRate).div(interval.hours))}:{})}
 }
 private samples=new WeakMap<object,number>();
 private sequence(r:object){if(!this.samples.has(r))this.samples.set(r,Date.now());return this.samples.get(r)!}
 async historical(f:Request,minute:boolean,s=AbortSignal.timeout(8000)){
  const p=await this.lookup(f,s);
  const interval=minute?'1m':f.window??'1h',limit=minute?302:300;
  const data=await this.frames.get('bars:'+p.venue+':'+p.symbol+':'+interval,10000,s,x=>this.bars(p,interval,limit,x,{},true));
  const now=Date.now(),value=candles(data,now,limit);
  if(f.regularHoursOnly&&minute){
    const clock=await this.schedule(s);
    return {bars:data.filter((r:any)=>session(clock,p.region,r.start).session==='regular'&&session(clock,p.region,r.end).session==='regular'),indicators:value.indicators}
  }
  return {bars:data,indicators:value.indicators,asOf:value.asOf}
 }
}
