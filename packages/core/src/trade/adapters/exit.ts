import D from 'decimal.js'
import {number} from '../types.js'

export interface ExitFill {at:number;qty:string;price:string;fee:string;liquidated:boolean}
// Consume only matching closes from the newest end. Never invent a price or a fee.
export function exitSummary(fills:ExitFill[],expected:string,since:number){
 let cost=new D(0),qty=new D(0),fee=new D(0),liquidated=false
 for(const f of fills.filter(f=>Number.isSafeInteger(f.at)&&f.at>=since).sort((a,b)=>b.at-a.at)){
  qty=qty.add(number(f.qty));fee=fee.add(new D(f.fee).abs())
  cost=cost.add(number(f.price).mul(f.qty))
  liquidated||=f.liquidated
  if(qty.gt(expected)||!fee.isFinite())break
  if(qty.eq(expected))return {avg:cost.div(qty).toFixed(),fee:fee.toFixed(),liquidated}
 }
}
export class ReversedPosition extends Error{
 constructor(readonly opposite:string,readonly entry?:string){super('持仓方向与确认时相反，请核对')}
}
