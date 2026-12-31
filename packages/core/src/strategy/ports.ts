import D from 'decimal.js'
import {ensure} from '../market/metrics.js'
import {allocate,type Depth,type ExecutionPort} from './execution.js'
import type {Fields} from './evidence.js'
import type {Intent, Receipt} from '../trade/types.js'

export type Match={side:1|-1, size:D, mark:D, leverage:number, fee:D, scale:number, slip:number, limit?:D, bound?:D, exitOnly:boolean}
export class PaperPort {
 constructor(private readonly market:ExecutionPort,private depth?:Depth){}
 match(i:Match,account:Fields,permitted:(n:number)=>boolean,record:(price:D,size:D,fill:Fields)=>void){
  const {side,size,mark,limit,scale,slip,exitOnly}=i
  if(!limit)ensure(this.depth,'盘口中断')
  const hits=limit?[{size,price:limit}]:this.market.simulate(side,size,mark,this.depth!,slip)
  for(const h of hits){
   if(i.bound&&h.price.sub(i.bound).mul(side).gt(0))break
   const position=new D(account.qty),cap=new D(account.cap).mul(i.leverage)
   const opposing=position.mul(side).lt(0)
   const room=cap.minus(position.abs().mul(account.avg))
   const capacity=opposing?position.abs().add(cap.div(h.price)):D.max(0,room.div(h.price))
   const qty=D.min(capacity,h.size).toDP(scale,D.ROUND_DOWN)
   if(limit)ensure(qty.gte(h.size),'模拟单会超出确认本金')
   if(qty.isZero())break
   ensure(permitted(qty.toNumber()),'授权到期，仅可减少原有模拟仓位')
   if(exitOnly)ensure(opposing&&qty.lte(position.abs()),'保护操作不能增加仓位')
   record(h.price,qty,allocate(account,side,qty,h.price,i.fee))
   if(!limit){
    const levels=side>0?this.depth!.asks:this.depth!.bids
    levels[0][1]=new D(levels[0][1]).minus(qty).toString()
    if(new D(levels[0][1]).isZero())levels.shift()
    else break
   }
  }
 }
}
// The strategy never receives an account credential, a host grant or a request URL.
export class LivePort {
 constructor(private readonly forward:(intent:Readonly<Intent>)=>Promise<Receipt>){}
 submit(intent:Intent){return this.forward(Object.freeze({...intent}))}
}
