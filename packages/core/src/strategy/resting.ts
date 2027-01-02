import Decimal from 'decimal.js'
import {ensure} from '../market/metrics.js'
import type {Intent} from '../trade/types.js'
import type {Tick,Move} from './program.js'

const D=Decimal.clone({precision:36})
const down=(n:Decimal,s:string)=>n.div(s).floor().mul(s)
export function lattice(low:string,high:string,n:number,total:string,lev:number,step:string,tick:string,geo=false){
 const lo=new D(low),hi=new D(high)
 ensure(lo.gt(0)&&hi.gt(lo)&&Number.isInteger(n)&&n>=2&&n<=200,'请检查网格区间和格数')
 const q=down(new D(total).mul(lev).div(n).div(hi),step)
 const lines=Array.from({length:n+1},(_,i)=>down(i===n?hi:geo?lo.mul(hi.div(lo).pow(new D(i).div(n))):lo.add(hi.sub(lo).mul(i).div(n)),tick))
 ensure(q.times(lines[0]).gte(11),'网格每格金额过小，请减少格数')
 ensure(lines.every((x,i)=>!i||x.gt(lines[i-1])),'价格取整后网格线重合')
 return {q,lines}
}
export function nearest(lines:Decimal[],px:string){
 return lines.reduce((a,x,i)=>x.sub(px).abs().lt(lines[a].sub(px).abs())?i:a,0)
}
// Reconstruct the gap from the verified position, not from the order in which replies arrived.
export function gridSides(lines:Decimal[],q:Decimal,start:number,initial:string,held:string){
 const gap=new D(start).sub(new D(held).sub(initial).div(q))
 ensure(gap.isInteger()&&gap.gte(0)&&gap.lt(lines.length),'持仓无法与网格空线对应，请核对未完成的成交')
 return lines.map((price,i)=>({price,level:i+1,side:i<gap.toNumber()?'buy' as const:i>gap.toNumber()?'sell' as const:null})).filter(x=>x.side)
}
export function addLines(first:string,count:number,stepPct:number,amount:string,lev:number,side:string,step:string,tick:string){
 const sign=side==='buy'?-1:1
 return Array.from({length:count},(_,i)=>{
  const px=down(new D(first).mul(new D(1).add(new D(stepPct).times((i+1)*sign).div(100))),tick)
  ensure(px.gt(0),'补仓价格无效')
  return {price:px,qty:down(new D(amount).mul(lev).div(px),step),level:i+1}
 })
}
export type Working={level:number,side:string,price:string,qty:string,filled:string,state:string,purpose:string}
export function restingMove(t:Tick):Move{
 const {program:p,cursor:c,working:w=[],side}=t
 const state={...c},buy=side==='buy'
 const send=(purpose:'open'|'reduce',price:Decimal,qty:Decimal,level:number,market=false):Move=>{
  ensure(qty.gt(0)&&qty.mul(price).gte(t.minimum),'该档委托低于平台最小金额')
  const order:Intent={strategy:t.id,version:t.rev,symbol:t.symbol,level,round:(c.cycle??0)*100000+c.index,attempt:0,price:price.toFixed(),qty:qty.toFixed(),
   side:purpose==='open'?side:buy?'sell':'buy',purpose,orderType:market?'market':'limit',tif:market?'IOC':'GTC'}
  return {state:{...state,index:c.index+1},order}
 }
 const initial=down(new D(t.price).mul(buy?'1.005':'0.995'),t.tick)
 if(p.kind==='dca'){
  if(!t.first){
   if(c.index||w.length)return {state}
   return send('open',initial,down(new D(p.firstSize!).times(t.leverage).div(initial),t.step),0,true)
  }
  if(!new D(t.qty).gt(0))return {state}
  for(const r of addLines(t.first,p.count-1,p.step!,p.size,t.leverage,side,t.step,t.tick)){
   ensure(!t.stop||(buy?r.price.gt(t.stop):r.price.lt(t.stop)),'止损不能位于补仓档位之内')
   const prior=w.filter(x=>x.level===r.level&&x.purpose==='open')
   if(prior.some(x=>x.state==='pending'||x.state==='partial'))continue
   const left=r.qty.sub(prior.reduce((a,x)=>a.add(x.filled),new D(0)))
   if(left.gt(0))return send('open',r.price,left,r.level)
  }
  return {state}
 }
 const {lines,q}=lattice(p.low!,p.high!,p.count,p.total,t.leverage,t.step,t.tick,p.geo)
 const gap=c.origin??nearest(lines,t.price)
 state.origin=gap
 const need=p.upperGuard?0:buy?p.count-gap:gap
 if(!c.index&&need>0){
  if(!w.length)return send('open',initial,q.mul(need),0,true)
  return {state}
 }
 if(w.some(x=>x.state==='partial'||x.level===0&&x.state==='pending'))return {state}
 const sign=buy?1:-1
 const desired=gridSides(lines,q,gap,q.mul(need*sign).toFixed(),new D(t.qty).mul(sign).toFixed())
 const pending=w.filter(r=>r.state==='pending')
 const stale=pending.find(x=>!desired.some(y=>x.level===y.level&&x.side===y.side&&y.price.eq(x.price)&&q.eq(x.qty)))
 if(stale)return {state,cancelLevel:stale.level}
 for(const r of desired){
  if(pending.some(x=>x.level===r.level))continue
  // Passive orders can reduce then reopen after another fill while the host sleeps.
  // Submit normal limits. Account for the reducing part at fill time against signed net size.
  if(p.upperGuard){
   const next=send('open',r.price,q,r.level)
   next.order!.side=r.side!
   return next
  }
  return send(r.side===side?'open':'reduce',r.price,q,r.level)
 }
 return {state}
}
