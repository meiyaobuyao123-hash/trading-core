// Deterministic part of platform strategies. No transport, storage, clock or account access.
import {clause,compare,type Clause,type Reading} from './signal.js'
import D from 'decimal.js'
import {ensure} from '../market/metrics.js'
import type {Intent} from '../trade/types.js'
type Fields=Record<string,any>
import {lattice,nearest,restingMove,type Working} from './resting.js'
export type Program={guardOnly?:true;rounds?:number;targetNet?:string;local?:true;upperGuard?:string;resting?:boolean;kind:'grid'|'recurring'|'dca'|'twap'|'trailing'|'rule';size:string;total:string;cap:string;count:number;until:number;
 interval?:number;calendar?:{time:string;weekday?:number;monthDay?:number};maximum?:string;
 low?:string;high?:string;geo?:boolean;take?:number;step?:number;firstSize?:string;
 trail?:number;distance?:number;activation?:number;terms?:Clause[];any?:boolean}
export type Cursor={gap?:boolean;observed?:number;cycle?:number;from?:number;origin?:number;shortfalls?:number;index:number;next:number;lastPrice?:string;best?:string;latched?:boolean;level?:number;finished?:boolean}
export type Tick={guard?:Guard;platform?:string;market?:string;positionPnl?:string;distance?:string;readings?:Reading[]|null;net?:string;single?:string;working?:Working[];insufficient?:true;id:string;rev:number;limitOnly?:true;symbol:string;program:Program;cursor:Cursor;at:number;side:'buy'|'sell';
 price:string;step:string;tick:string;minimum:string;qty:string;stop:string;first?:string;mean?:string;leverage:number;used:string}
export type Move={guardHit?:true;guard?:{state:Cursor;readings:Reading[]|null;fire:boolean};readings?:Reading[]|null;cancelLevel?:number;skipped?:'late'|'funds'|'lot';state:Cursor;order?:Intent;tighten?:string;exit?:boolean}
const positive=(n:number)=>{ensure(Number.isFinite(n)&&n>0,'需要明确的正数');return new D(n)}
const count=(n:number,max:number)=>{ensure(Number.isInteger(n)&&n>=1&&n<=max,'次数超出允许范围');return n}
const text=(n:D)=>n.toDP(14,D.ROUND_DOWN).toFixed()
export function compile(kind:string,f:Fields,now:number):Program {
 const until=f.expiresAt?Date.parse(f.expiresAt):f.until?Date.parse(f.until+'T23:59:59'):now+366*86400000
 ensure(Number.isSafeInteger(until)&&until>now,'请检查策略有效期')
 const p=(kind:Program['kind'],amount:D,n:number,total=amount.mul(n),cap=amount):Program=>
  ({kind,size:text(amount),total:text(total),count:n,until,cap:text(cap)})
 switch(kind){
 case 'recurring':{
  const r=p('recurring',positive(f.amount),count(f.times??366,366))
  if(f.maxPrice)r.maximum=positive(f.maxPrice).toFixed()
  if(f.every==='hours')r.interval=count(f.hours,168)*3600000
  else {
   ensure(['day','week','month'].includes(f.every)&&/^([01]\d|2[0-3]):[0-5]\d$/.test(f.time),'定投周期错误')
   r.calendar={time:f.time,...(f.every==='week'?{weekday:count(f.weekday,7)}:{}),...(f.every==='month'?{monthDay:count(f.monthDay,31)}:{})}
  }
  return r
 }
 case 'twap':{
  const m=count(f.durationMinutes,10080),n=Math.min(100,m),total=positive(f.amount)
  ensure(m>=5,'分批至少五分钟')
  return {...p('twap',total.div(n),n,total),interval:Math.ceil(m*60000/n),until:Math.min(until,now+m*60000)}
 }
 case 'dca':{
  const rounds=count(f.rounds??1,10)
  const first=positive(f.firstAmount),add=positive(f.addAmount??f.firstAmount),n=count(f.maxAdds,20)
  ensure(positive(f.stepPct).mul(n).lt(100)&&positive(f.takeProfitPct).lt(100),'补仓或止盈比例无效')
  return {...p('dca',add,n+1,first.add(add.mul(n)),D.max(first,add)),rounds,firstSize:text(first),step:f.stepPct,take:f.takeProfitPct}
 }
 case 'grid':{
  const lo=positive(f.lower),hi=positive(f.upper),n=count(f.grids,200),total=positive(f.amount)
  ensure(hi.gt(lo)&&n>1&&['short','long','neutral'].includes(f.direction) ,'网格参数无效')
  if(f.direction==='neutral')ensure(f.market!=='spot'&&positive(f.lowerStop).lt(lo)&&positive(f.upperStop).gt(hi),'中性网格需要下限外和上限外两个止损价')
  return {...p('grid',total.div(n),n,total),...(f.takeProfitAmount!=null?{targetNet:positive(f.takeProfitAmount).toFixed()}:{}),low:lo.toFixed(),high:hi.toFixed(),...(f.direction==='neutral'?{upperGuard:text(positive(f.upperStop))}:{}),geo:f.spacing==='geometric'}
 }
 case 'trailing':{
  ensure(!!f.trailDiff!==!!f.trailPct,'请指定一种回撤条件')
  if(f.trailPct)ensure(positive(f.trailPct).lt(100),'回撤比例无效')
  if(f.trailDiff)positive(f.trailDiff)
  if(f.activationPrice)positive(f.activationPrice)
  return {...p('trailing',new D(1),1),...(f.trailDiff?{distance:f.trailDiff}:{trail:f.trailPct}),...(f.activationPrice?{activation:f.activationPrice}:{})}
 }
 case 'rule':{
  ensure(f.action==='open'&&Array.isArray(f.conditions)&&f.conditions.length>0&&f.conditions.length<=3,'需要一到三个条件')
  const terms=f.conditions.map((c:Fields)=>clause(c,f))
  return {...p('rule',positive(f.amount),count(f.times??1,20)),terms,any:f.join==='any'}
 }
 default:throw Error('策略暂不支持')
 }
}
export function calendarAfter(p:Program,at:number){
 if(!p.calendar)return at+(p.interval??0)
 const {time,weekday,monthDay}=p.calendar
 const [h,m]=time.split(':').map(Number),day=new Date(at)
 for(let i=0;i<65;i++){
  const d=new Date(day.getFullYear(),day.getMonth(),day.getDate()+i,h,m)
  if(+d>at&&d.getHours()===h&&(!weekday||weekday===(d.getDay()||7))&&(!monthDay||d.getDate()===Math.min(monthDay,new Date(d.getFullYear(),d.getMonth()+1,0).getDate())))return +d
 }
 throw Error('无法计算下一次日期')
}
export type Guard={target:string;version:number;side:'buy'|'sell';op:'reduce'|'close'|'pause';pct:number;id:string;program:Program;cursor:Cursor}
export function guardTick(t:Tick):Tick{
 const {program,cursor}=t.guard!
 const {guard,readings,...base}=t
 return {...base,program,cursor}
}
export function advance(t:Tick,second?:Reading[]|null):Move{
 if(!t.guard)return primary(t)
 const g=guardTick(t),result=primary({...g,readings:second??null})
 const fire=result.guardHit===true
 return {...(fire?{state:t.cursor}:primary(t)),guard:{state:result.state,readings:second??null,fire}}
}
function primary(t:Tick):Move{
 const p=t.program,c={...t.cursor},now=t.at,px=new D(t.price),long=t.side==='buy',sign=long?1:-1
 const state={state:c}
 if(c.finished||p.until<=now||c.next>now)return state
 if(p.kind==='grid'&&p.targetNet&&t.net!=null&&new D(t.net).gte(p.targetNet))return {state:{...c,finished:true},exit:true}
 if(p.resting&&['grid','dca'].includes(p.kind))return restingMove(t)
 const qty=new D(t.qty)
 if(p.local&&p.kind==='grid'){
  const {lines,q}=lattice(p.low!,p.high!,p.count,p.total,t.leverage,t.step,t.tick,p.geo)
  const start=c.origin??nearest(lines,t.price)
  c.origin=start
  let gap=c.level??start
  while(gap>0&&px.lte(lines[gap-1]))gap--
  while(gap<p.count&&px.gte(lines[gap+1]))gap++
  c.level=gap
  const held=p.upperGuard?qty:qty.mul(sign)
  const target=q.mul(p.upperGuard?start-gap:long?p.count-gap:-gap)
  const delta=target.minus(held)
  if(delta.isZero())return state
  const reduce=held.mul(delta).lt(0),buy=delta.isPositive()
  const amount=reduce?D.min(held.abs(),delta.abs()):delta.abs()
  if(!reduce&&((t.stop&&px.sub(t.stop).mul(sign).lte(0))||(p.upperGuard&&px.gte(p.upperGuard))))return state
  const price=px.mul(buy?'1.005':'0.995').div(t.tick).toDP(0,buy?D.ROUND_UP:D.ROUND_DOWN).mul(t.tick)
  // Partial fills, base-denominated fees and price gaps can change several levels at once.
  const allowance=t.single?new D(t.single):new D(p.total).times(t.leverage)
  const left=new D(p.total).mul(t.leverage).sub(t.used)
  const size=D.min(amount,(reduce?allowance:D.min(left,allowance)).div(price)).div(t.step).floor().mul(t.step)
  if(!size.gt(0)||!reduce&&size.mul(price).lt(t.minimum))return state
  return {state:c,order:{strategy:t.id,version:t.rev,symbol:t.symbol,side:buy?'buy':'sell',purpose:reduce?'reduce':'open',round:c.index++,level:gap+1,attempt:0,orderType:'limit',tif:'IOC',qty:size.toFixed(),price:price.toFixed()}}
 }
 let action:'open'|'reduce'='open',level=0
 if(p.kind==='trailing'){
  if(!qty.gt(0))return state
  if(!c.best&&p.activation&&px.sub(p.activation).mul(sign).lt(0))return state
  const best=long?D.max(c.best??px,px):D.min(c.best??px,px)
  c.best=best.toFixed()
  const trigger=best.minus((p.distance?new D(p.distance):best.mul(p.trail!).div(100)).mul(sign))
  const stop=trigger.div(t.tick).toDP(0,long?D.ROUND_UP:D.ROUND_DOWN).mul(t.tick)
  if(stop.minus(t.stop).mul(sign).lte(0))return state
  if(stop.sub(px).mul(sign).gte(0))return {state:{...c,finished:true},exit:true}
  return {...state,tighten:stop.toFixed()}
 }
 if(p.kind==='dca'){
  // Spot cannot reserve the same coins for independent exit orders. An IOC
  // sale uses the existing guarded reduce path; only its settled fill can rearm.
  if(t.market==='spot'&&(p.rounds??1)>1&&qty.gt(0)&&t.mean&&px.div(t.mean).minus(1).times(100).gte(p.take!)){
   const sell=qty.div(t.step).floor().mul(t.step)
   const price=px.mul('0.995').div(t.tick).floor().mul(t.tick)
   if(sell.lte(0)||sell.times(price).lt(t.minimum))return state
   return {...state,order:{strategy:t.id,version:t.rev,symbol:t.symbol,side:'sell',purpose:'reduce',round:(c.cycle??0)*100000+c.index++,level:20001,attempt:0,orderType:'limit',tif:'IOC',qty:sell.toFixed(),price:price.toFixed()}}
  }
  if((p.rounds??1)===1&&qty.gt(0)&&t.mean&&px.div(t.mean).sub(1).mul(100*sign).gte(p.take!))return {state:{...c,finished:true},exit:true}
  if(c.index>=p.count||c.index>0&&(!t.first||px.div(t.first).sub(1).mul(-100*sign).lt(p.step!*c.index)))return state
 }else if(p.kind==='rule'){
  const extra=p.terms!.some(v=>v.metric)
  if(extra&&t.readings===undefined||t.readings===null)return {state:{...c,gap:true},readings:null}
  const values=t.readings??p.terms!.map(v=>({at:now,value:v.time!=null?String(now):t.price}))
  const hit=compare(t,values,Math.max(now,...values.map(r=>r.at)))
  const prior=c.latched,recover=c.gap||c.observed!=null&&now-c.observed>60000
  c.observed=now;delete c.gap;c.latched=hit
  if(t.readings)Object.assign(state,{readings:t.readings})
  if(!hit||prior||recover||c.index>=p.count)return state
  if(p.guardOnly){
   c.index++;c.finished=c.index>=p.count
   // This decision is internal to advance(). No order leaves the worker for a guard.
   return {...state,guardHit:true}
  }
 }else if(p.kind==='grid'){
  const low=new D(p.low!),high=new D(p.high!)
  if(px.lt(low)||px.gt(high))return state
  const x=p.geo?px.div(low).ln().div(high.div(low).ln()):px.sub(low).div(high.sub(low))
  level=Math.min(p.count,x.mul(p.count).floor().toNumber())
  const before=c.level;c.level=level
  if(before==null||before===level)return state
  if((level-before)*sign>0)action='reduce'
 }else{
  if(c.index>=p.count)return state
  if(p.kind==='recurring'&&now-c.next>1800000){
   c.next=calendarAfter(p,now)
   return {...state,skipped:'late'}
  }
  if(p.maximum&&px.gt(p.maximum)){c.next=calendarAfter(p,now);return state}
  c.next=calendarAfter(p,now)
 }
 const buy=(action==='open')===long
 const price=px.mul(buy?'1.005':'0.995').div(t.tick).toDP(0,buy?D.ROUND_UP:D.ROUND_DOWN).mul(t.tick)
 if(action==='open'&&t.stop&&px.sub(t.stop).mul(sign).lte(0))return state
 const size=new D(c.index===0&&p.firstSize?p.firstSize:p.size).mul(t.leverage)
 const cap=new D(p.total).mul(t.leverage).sub(t.used)
 const units=(action==='open'?D.min(cap,size).div(price):D.min(qty,size.div(price))).div(t.step).floor().mul(t.step)
 if(units.lte(0)&&t.limitOnly&&p.kind==='recurring')return {...state,skipped:'lot'}
 if(units.lte(0)||units.mul(price).lt(t.minimum))return state
 const order:Intent={strategy:t.id,version:t.rev,symbol:t.symbol,side:buy?'buy':'sell',purpose:action,round:(c.cycle??0)*100000+c.index,attempt:0,level,
  orderType:t.limitOnly||p.local?'limit':'market',tif:t.limitOnly?'GTC':'IOC',qty:units.toFixed(),price:price.toFixed()}
 if(p.kind==='recurring'){
  if(t.insufficient){
   c.shortfalls=(c.shortfalls??0)+1
   return {...state,skipped:'funds'}
  }
  c.shortfalls=0
 }
 c.index++
 if((p.kind==='recurring'||p.kind==='twap'||p.kind==='rule')&&c.index>=p.count)c.finished=true
 return {...state,order}
}
