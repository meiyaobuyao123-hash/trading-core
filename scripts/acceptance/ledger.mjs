// Independent observer. Input: public price events and raw executions, never engine balances.
import Decimal from 'decimal.js';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {createInterface} from 'node:readline';
const D=Decimal.clone({precision:20}), zero=()=>new D(0);
export class Ledger {
 constructor(){this.lots=new Map();this.ids=new Set();this.n=0;this.skippedFunding=0}
 apply(e){
  const key=e.market+'/'+e.coin;
  const h=Math.floor(e.at/3600000);
  const p=this.lots.get(key)??{qty:zero(),avg:zero(),fees:zero(),funding:zero(),realized:zero(),hour:h};
  if(e.type==='quote'){
   const px=new D(e.mark);
   if(e.market==='perp'&&h>p.hour&&e.hourlyPct!=null){
    if(h===p.hour+1)p.funding=p.funding.sub(p.qty.times(px).times(e.hourlyPct).div(100));
    else if(!p.qty.isZero())this.skippedFunding++;
    p.hour=h;
   }
   p.mark=px;this.lots.set(key,p);return;
  }
  assert.ok(p.mark&&e.type==='fill'&&e.id&&!this.ids.has(e.id));
  assert.ok(['买入','卖出'].includes(e.side));
  this.ids.add(e.id);this.n++;
  const buy=e.side==='买入',spot=e.market==='spot';
  const rate=new D(spot?(e.maker?'0.0004':'0.0007'):(e.maker?'0.00015':'0.00045'));
  const size=new D(e.gross),price=new D(e.price);
  const charge=size.mul(price).times(rate);
  const netSize=spot&&buy?size.minus(size.mul(rate)):size;
  const delta=buy?netSize:netSize.negated();
  const prior=p.qty,after=prior.plus(delta);
  assert.ok(!spot||after.gte(0),'spot overdraft');
  let profit=zero();
  if(!prior.isZero()&&prior.isNegative()!==delta.isNegative()){
   const matched=D.min(prior.abs(),netSize);
   profit=(prior.gt(0)?price.minus(p.avg):p.avg.minus(price)).times(matched);
   if(after.isZero())p.avg=zero();
   else if(after.isNegative()!==prior.isNegative())p.avg=price;
  }else{
   const basis=p.avg.mul(prior.abs()).plus(netSize.times(price));
   p.avg=basis.div(after.abs()).toSD(16,D.ROUND_FLOOR);
  }
  p.qty=after;p.realized=p.realized.plus(profit);p.fees=p.fees.plus(charge);
  return {qty:netSize.toString(),fee:charge.toString(),delta:profit.toString(),...this.totals()};
 }
 totals(){
  let cash=new D(10000),floating=zero(),fees=zero(),funding=zero(),realized=zero();
  const positions={};
  for(const [name,p] of this.lots){
   cash=cash.plus(p.realized.plus(p.funding).minus(p.fees));
   floating=floating.add(p.qty.mul(p.mark.minus(p.avg)));
   fees=fees.add(p.fees);funding=funding.add(p.funding);realized=realized.add(p.realized);
   positions[name]=[p.qty.toString(),p.avg.toString()];
  }
  return {positions,cash:cash.toFixed(6),floating:floating.toFixed(6),fees:fees.toString(),funding:funding.toString(),realized:realized.toString(),net:realized.plus(funding).minus(fees).plus(floating).toFixed(6)};
 }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const l=new Ledger();
 for await(const row of createInterface({input:process.stdin})){
  const result=l.apply(JSON.parse(row));if(result)console.log(JSON.stringify(result));
 }
}
