import D from 'decimal.js';
import {ensure} from '../market/metrics.js';
import type {Fields} from './evidence.js';
export type Tick={step?:string;minimum?:string;kind?:string,region?:string,session?:string|null,identity?:string,symbol?:string,mark:string;at:number;source:string;size:number;max?:number;asset?:string;coin?:string;oi?:string;hourlyPct?:string;change24hPct?:string};
const down=(x:D,n:number)=>x.toDecimalPlaces(n,D.ROUND_DOWN);
const sum=(xs:D[])=>xs.reduce((v,n)=>v.plus(n),new D(0));
const cash=(v:D)=>v.toFixed(2);
export function level(v:D,n:number,spot:boolean,buy:boolean,step?:string){
  if(step){const tick=new D(step);ensure(tick.gt(0),'价格单位无效');return v.div(tick).toDP(0,buy?D.ROUND_FLOOR:D.ROUND_CEIL).mul(tick)}
  const places=Math.max(0,Math.min((spot?8:6)-n,4-v.e));
  return v.toDecimalPlaces(places,buy?D.ROUND_FLOOR:D.ROUND_CEIL);
}
export function preview(kind:string,f:Fields,t:Tick):Fields{
  const price=new D(t.mark),n=t.size,spot=f.market==='spot',short=f.direction==='short'||f.action==='open_short';
  const side=short?-1:1,lev=new D(f.leverage??1);
  const alert=kind==='alert'||kind==='rule'&&f.action==='alert';
  const fee=new D(spot?'0.0004':'0.00015'),taker=new D(spot?'0.0007':'0.00045');
  const result:Fields={mark:price.toString(),time:new Date(t.at).toISOString(),source:t.source,asset:t.asset,ratePct:t.hourlyPct};
  if(alert)return t.source==='binance'?{...result,kind:t.kind,region:t.region,session:t.session,identity:t.identity,symbol:t.symbol}:result;
  ensure(t.source===(f.source??'hyperliquid'),'模拟行情来源不一致');
  if(t.source==='富途'&&['us_stock','hk_stock'].includes(f.market)){
    const basis=new D(f.limitPrice??t.mark)
    ensure(basis.gt(0)&&lev.eq(1),'请核对股价和杠杆')
    const quantity=new D(f.amount??0).div(basis).floor()
    return {...result,currency:f.market==='us_stock'?'USD':'HKD',quantity:quantity.toFixed(),amount:quantity.mul(basis).toFixed()}
  }
  const minimum=D.max(11,t.minimum??11)
  if(t.source==='okx'){
    ensure(t.step&&t.minimum&&t.identity&&t.kind==='crypto'&&t.symbol===f.symbol&&n>=0&&n<=12&&Number.isInteger(n),'欧易交易规格不完整')
    Object.assign(result,{step:t.step,minimum:t.minimum,identity:t.identity,symbol:t.symbol,kind:t.kind,precision:n})
    if(f.limitPrice)ensure(new D(f.limitPrice).mod(t.step).isZero(),'限价不符合欧易价格单位')
  }else if(t.source==='binance'){
    ensure(t.step&&t.minimum&&t.kind==='crypto'&&t.identity&&t.symbol===f.symbol+'USDT'&&Number.isInteger(n)&&n>=0&&n<=12,'币安交易规格不完整');
    Object.assign(result,{step:t.step,minimum:t.minimum,identity:t.identity,symbol:t.symbol,kind:t.kind,precision:n});
    if(f.limitPrice)ensure(new D(f.limitPrice).mod(t.step).isZero(),'限价不符合币安价格单位')
  }else ensure(t.source==='hyperliquid','不支持此行情来源');
  ensure(lev.gte(1)&&lev.isInteger()&&lev.lte(spot?1:t.max??1),'杠杆超限或缺少交易对上限');
  const total=kind==='rule'?new D(f.amount??0).mul(f.times??1):kind==='recurring'?new D(f.amount).times(f.times??(Math.ceil((Date.parse(f.until)-t.at)/3600000/(f.every==='hours'?f.hours:24))+1)):kind==='dca'?new D(f.firstAmount).plus(new D(f.addAmount??f.firstAmount).times(f.maxAdds)):new D(f.amount??0);
  const capital=f.amountType==='position'?total.div(lev):total,notional=capital.mul(lev);
  Object.assign(result,{capital:capital.toString(),notional:notional.toString(),worst:cash(capital),slippagePct:'0.5',makerFeePct:fee.mul(100).toString(),takerFeePct:taker.mul(100).toString()});
  if(kind==='order'&&f.orderType==='limit'&&f.limitPrice!=null){
    const value=new D(f.limitPrice);
    const distance=value.div(price).sub(1).abs();
    ensure(distance.lte('.5'),'限价偏离标记价超过 50%，请重新说明价格');
    result.farLimit=distance.gt('.1');
    result.crosses=(short||f.action==='sell')?value.lt(price):value.gt(price);
  }
  if(f.stopLossPct!=null){
    const basis=new D(f.limitPrice??price);
    result.stopBasis=basis.toString();
    result.stopPrice=basis.mul(new D(100).sub(new D(f.stopLossPct).mul(side))).div(100).toString()
  }
  if(f.kind==='twap'&&f.durationMinutes!=null){
    const n=Math.max(1,Math.min(f.durationMinutes*2,notional.div(11).floor().toNumber()));
    Object.assign(result,{slices:n,sliceAmount:notional.div(n).toSD(8).toString(),intervalSeconds:f.durationMinutes*60/n})
  }
  if(kind==='recurring'&&!spot&&t.hourlyPct!=null){
    result.monthlyFunding=notional.mul(t.hourlyPct).times(720).div(100).toFixed(2)
  }
  if(!spot&&lev.gt(1)&&t.max){
    const maintenance=new D(1).div(2*t.max),entry=new D(f.limitPrice??price);
    const liq=entry.minus(entry.times(side).times(new D(1).div(lev).minus(maintenance)).div(new D(1).minus(maintenance.times(side))));
    result.liquidation=liq.toString();
    const stop=f.stopLossPrice??(short?f.upperStop:f.lowerStop)??(f.stopLossPct?entry.times(new D(1).minus(new D(f.stopLossPct).mul(side).div(100))):null);
    if(stop)ensure(new D(stop).minus(liq).mul(side).gte(price.mul('0.01')),'止损与预估强平价之间须至少相差现价的 1%');
  }
  if(kind==='grid'){
    const a=new D(f.lower),b=new D(f.upper),g=f.grids;
    ensure(a.gt(0)&&b.gt(a),'上限必须高于下限');
    const gap=b.sub(a).div(g),ratio=b.div(a).pow(new D(1).div(g));
    const lines=Array.from({length:g+1},(_,i)=>level(i===g?b:f.spacing==='geometric'?a.mul(ratio.pow(i)):a.add(gap.mul(i)),n,spot,true,t.step));
    const empty=lines.reduce((i,x,j)=>x.minus(price).abs().lt(lines[i].minus(price).abs())?j:i,0);
    const rents=lines.slice(1).map((x,i)=>x.sub(lines[i]).div(lines[i]).minus(fee.mul(new D(1).add(x.div(lines[i])))).mul(100));
    ensure(D.min(...rents).gt(0),'格距过小，扣费后没有正收益，请减少格数');
    let q=down(notional.div(g).div(b),n);
    if(q.mul(a).lt(minimum)&&g>2)return preview(kind,{...f,grids:g-1},t) as Fields;
    ensure(q.mul(a).gte(minimum),'最低一格不足 11 美元，请增加本金');
    const lower=sum(lines.slice(0,empty)).mul(q),upper=sum(lines.slice(empty+1)).mul(q);
    const buys=q.mul(empty),sells=q.mul(g-empty);
    const losses:D[]=[];
    const stopLoss=(stop:D,qty:D,paid:D,sign:number)=>{
      const exit=stop.mul(qty).mul(sign===1?'0.995':'1.005');
      return paid.sub(exit).mul(sign).add(paid.mul(fee)).add(exit.mul(taker));
    };
    if(f.lowerStop)ensure(a.gt(f.lowerStop),'下方止损必须在网格下限之外');
    if(f.upperStop)ensure(!spot&&b.lt(f.upperStop),'上方止损仅适用于永续且必须在网格上限之外');
    if(spot){
      const reserve=D.max(q.div(10).toDP(n,D.ROUND_CEIL),new D(3).div(new D(10).pow(n)));
      const first=sells.plus(reserve).div(new D(1).minus(taker)).toDP(n,D.ROUND_CEIL),initial=first.mul(price);
      ensure(initial.plus(lower).lte(capital),'初始买入和预留买单超出本金，请调整区间');
      Object.assign(result,{reserve,first,initial:cash(initial),locked:cash(lower.add(initial))});
      if(f.lowerStop){
        const exit=buys.add(first.mul(new D(1).minus(taker))).mul(f.lowerStop).mul('0.995');
        result.onlineLoss=cash(initial.add(lower).add(lower.mul(fee)).sub(exit.mul(new D(1).sub(taker))));
      }
    }else{
      if(f.lowerStop)losses.push(stopLoss(new D(f.lowerStop),buys,lower,1));
      if(f.upperStop)losses.push(stopLoss(new D(f.upperStop),sells,upper,-1));
      result.losses=losses.map(cash);
      if(losses.length===2&&f.direction==='neutral')result.worst=cash(D.max(...losses));
    }
    return {...result,points:lines.map(v=>v.toString()),quantity:q,spacing:f.spacing==='geometric'?ratio:gap,grids:g,empty:lines[empty],buyCount:empty,sellCount:g-empty,buyReserve:cash(lower),
      orderMin:cash(q.mul(a)),orderMax:cash(q.mul(b)),netPct:[D.min(...rents).toFixed(3),D.max(...rents).toFixed(3)]};
  }
  if(kind==='dca'){
    let size=new D(0),cost=new D(0),fees=new D(0);
    const stop=f.stopLossPrice?new D(f.stopLossPrice):price.mul(new D(1).minus(new D(f.stopLossPct).times(side).div(100)));
    result.rows=Array.from({length:f.maxAdds+1},(_,i)=>{
      const p=level(price.mul(new D(1).sub(new D(f.stepPct).times(i*side).div(100))),n,spot,!short,t.step);
      ensure(p.gt(0)&&p.sub(stop).times(side).gt(0),'止损必须在最后一档之外，第 '+i+' 档无法执行');
      const qty=down(new D(i===0?f.firstAmount:f.addAmount??f.firstAmount).mul(lev).div(p),n),value=qty.mul(p);
      ensure(value.gte(minimum),'补仓每档至少需要 11 美元');
      size=size.plus(qty);cost=cost.add(value);fees=fees.add(value.mul(i?fee:taker));
      const avg=cost.div(size);
      return {price:p,quantity:qty,avg:cash(avg),takeProfit:level(avg.mul(new D(1).plus(new D(f.takeProfitPct).times(side).div(100))),n,spot,short,t.step)};
    });
    const exit=size.times(stop).mul(short?'1.005':'0.995');
    result.onlineLoss=cash(cost.sub(exit).times(side).add(fees).add(exit.mul(taker)));
    if(!spot)result.worst=result.onlineLoss;
  }else if(f.amount){
    const entry=new D(f.limitPrice??price),value=kind==='recurring'?new D(f.amount).mul(lev):kind==='rule'?notional.div(f.times??1):notional;
    const qty=down(value.div(entry),n);
    ensure(qty.mul(entry).gte(minimum),'精度取整后每笔至少需要 11 美元');
    result.quantity=qty.toString();
    if(f.stopLossPrice||f.stopLossPct){
      const stop=f.stopLossPrice?new D(f.stopLossPrice):entry.mul(new D(1).sub(new D(f.stopLossPct).times(side).div(100)));
      ensure(entry.sub(stop).mul(side).gt(0),'止损方向与仓位不符');
      const exit=qty.mul(stop).mul(short?'1.005':'0.995');
      result.onlineLoss=cash(entry.mul(qty).sub(exit).mul(side).plus(qty.mul(entry).plus(exit).times(taker)));
      if(!spot)result.worst=result.onlineLoss;
    }
  }
  return result;
}
