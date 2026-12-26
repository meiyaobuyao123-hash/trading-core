import Decimal from 'decimal.js';
export function ensure(condition: unknown, reason='行情格式异常'): asserts condition {
  if (!condition) throw Error(reason);
}
export const num=(v:unknown)=>{
  ensure((typeof v==='string'||typeof v==='number')&&/^-?\d{1,40}(\.\d{1,40})?$/.test(String(v)));
  return new Decimal(v);
};
export function time(v:unknown) {
  ensure(Number.isSafeInteger(v)&&Number(v)>0);
  return Number(v);
}
export function rawPrice(v:unknown){ensure(num(v).gt(0));return String(v)}
export const fmt=(n:Decimal)=>{ensure(n.isFinite());return n.toSignificantDigits(18).toFixed()};
export const sum=(a:Decimal[])=>a.reduce((x,y)=>x.plus(y),new Decimal(0));
const avg=(a:Decimal[])=>sum(a).div(a.length);
export type Bar={start:number,end:number,open:string,high:string,low:string,close:string,volume:string};
export function candles(raw:Bar[],now:number,limit:number){
  const data=raw.map((b,i)=>{
    ensure(time(b.start)<time(b.end)&&b.start<=now&&(!i||b.start>raw[i-1].end));
    const [o,h,l,c,v]=[b.open,b.high,b.low,b.close,b.volume].map(num);
    ensure(l.gt(0)&&v.gte(0)&&h.gte(Decimal.max(o,c))&&l.lte(Decimal.min(o,c)));
    return {...b,closed:b.end<now};
  }).slice(-limit);
  ensure(data.length,'没拿到 K 线');
  const done=data.filter(b=>b.closed),n=done.length,prices=done.map(b=>num(b.close));
  function ema(period:number){
    if(n<period)return null;
    const seed=avg(prices.slice(0,period));
    return fmt(prices.slice(period).reduce((prev,c)=>prev.plus(c.minus(prev).mul(2).div(period+1)),seed));
  }
  const changes=prices.slice(1).map((c,i)=>c.minus(prices[i]));
  function wilder(a:Decimal[]){
    return a.slice(14).reduce((p,c)=>p.mul(13).plus(c).div(14),avg(a.slice(0,14)));
  }
  const ranges=done.slice(1).map((c,i)=>Decimal.max(num(c.high),prices[i]).minus(Decimal.min(num(c.low),prices[i])));
  let rsi14=null;
  if(n>=15){
    const gain=wilder(changes.map(c=>Decimal.max(0,c))),loss=wilder(changes.map(c=>Decimal.max(0,c.neg())));
    rsi14=gain.plus(loss).isZero()?'50':fmt(gain.mul(100).div(gain.plus(loss)));
  }
  const base=n>=21?avg(done.slice(-21,-1).map(b=>num(b.volume))):null;
  return {asOf:done.at(-1)?.end??null,bars:data.slice(-30),
    indicators:{ema20:ema(20),ema50:ema(50),rsi14,atr14:n>=15?fmt(wilder(ranges)):null,
      high20:n>=20?fmt(Decimal.max(...done.slice(-20).map(c=>num(c.high)))):null,
      low20:n>=20?fmt(Decimal.min(...done.slice(-20).map(c=>num(c.low)))):null,
      volumeRatio:base?.gt(0)?fmt(num(done[n-1].volume).div(base)):null},
    note:n<50?'已收盘 K 线不足，缺失指标为空':base?.isZero()?'前 20 根成交量为零':null};
}
export function book(bids:string[][],asks:string[][],asOf:number|null){
  const parse=(side:string[][],sign:number)=>{
    ensure(Array.isArray(side)&&side.length>0);
    return side.map(([p,q],i)=>{
      const price=num(p),size=num(q);
      ensure(price.gt(0)&&size.gt(0)&&(!i||price.minus(side[i-1][0]).mul(sign).gt(0)));
      return {price,size};
    });
  };
  const buy=parse(bids,-1),sell=parse(asks,1),bid=buy[0].price,ask=sell[0].price;
  ensure(ask.gt(bid));
  const mid=ask.plus(bid).div(2);
  const depth=['0.1','0.5','1'].map(percent=>{
    const distance=mid.mul(percent).div(100);
    function side(rows:typeof buy){
      const within=rows.filter(x=>x.price.minus(mid).abs().lte(distance));
      return {quantity:fmt(sum(within.map(x=>x.size))),notional:fmt(sum(within.map(x=>x.size.mul(x.price)))),
        complete:rows.at(-1)!.price.minus(mid).abs().gte(distance)};
    }
    return {percent,bids:side(buy),asks:side(sell)};
  });
  return {asOf:asOf===null?null:time(asOf),bid:rawPrice(bids[0][0]),ask:rawPrice(asks[0][0]),spreadBps:fmt(ask.minus(bid).mul(10000).div(mid)),depth,
    note:depth.some(d=>!d.bids.complete||!d.asks.complete)?'深度不完整':null};
}
export type Rate={time:number,rate:string,kind:'Regular'|'Special'};
export function funding(rows:Rate[],period:number,check=true){
  ensure(Number.isSafeInteger(period)&&period>0&&period<=24);
  rows.forEach((r,i)=>{
    ensure(time(r.time)&&['Regular','Special'].includes(r.kind)&&(!i||r.time>=rows[i-1].time));
    num(r.rate);
  });
  const regular=rows.filter(r=>r.kind==='Regular'),count=regular.length;
  const gap=count>=2?(regular[count-1].time-regular[count-2].time)/3600000:null;
  const observed=check&&gap!==null&&Math.abs(gap-Math.round(gap))<=1/60&&Math.round(gap)>0?Math.round(gap):null;
  const hours=observed??period;
  const rates=regular.map(r=>num(r.rate));
  const mean=count?avg(rates):null;
  const days=new Map<string,Decimal[]>();
  for(const r of regular){
    const day=new Date(r.time).toISOString().slice(0,10);
    if(!days.has(day))days.set(day,[]);
    days.get(day)!.push(num(r.rate));
  }
  return {hours,declaredHours:period,observedHours:observed,asOf:rows.at(-1)?.time??null,
    note:count===0?'没有常规结算数据':hours!==period?'结算间隔与配置不一致，采用最近两次常规结算间隔':null,
    count,mean:mean&&fmt(mean),max:count?fmt(Decimal.max(...rates)):null,min:count?fmt(Decimal.min(...rates)):null,
    positive:count?fmt(new Decimal(rates.filter(r=>r.gt(0)).length).div(count)):null,
    negative:count?fmt(new Decimal(rates.filter(r=>r.lt(0)).length).div(count)):null,
    hourly:mean&&fmt(mean.div(hours)),annualized:mean&&fmt(mean.mul(8760).div(hours)),
    daily:[...days].map(([day,v])=>({day,count:v.length,mean:fmt(avg(v)),total:fmt(sum(v))})),
    special:rows.filter(r=>r.kind==='Special')};
}
