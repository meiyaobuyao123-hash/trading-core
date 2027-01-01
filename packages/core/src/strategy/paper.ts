import {PaperPort} from './ports.js';
import type {Entitlement} from './entitlement.js';
import {paperObservation,crossedStop} from './venue.js';
import {rejectExternal} from './validate.js';
import {localId,Receipts} from './replay.js';
import D from 'decimal.js';
import type {Fields as R} from './evidence.js';
import {Book} from './book.js';
import {Watch,watching,meets,current} from './watch.js';
import {level,preview} from './preview.js';
import {ensure} from '../market/metrics.js';
import {allocate,checkLimits,limits,onceThrough,PaperDepth,rebuild,schedule,verifyGrid,type Depth,type Limits,type ExecutionPort} from './execution.js';

type Sign=1|-1;
type Frame={step?:string;minimum?:string;symbol?:string;identity?:string;kind?:string;mark:string,at:number,source:string,size:number,max?:number,depth?:Depth,hourlyPct?:string,coin?:string};
const num=(x:any)=>new D(x??0);
const pairs=(m:string)=>m==='spot'||m==='perp';
const zone=()=>Intl.DateTimeFormat().resolvedOptions().timeZone;
const date=(now:number)=>new Date(now).toDateString();
const hold=(s:R)=>num(s.qty).abs().times(s.avg).div(s.leverage);
const open=(r:R)=>!r.archived&&r.paper&&(r.state!=='已结束'||!num(r.paper.qty).isZero());
const pnl=(s:R)=>num(s.realized).add(s.funding).minus(s.fees);
const unreal=(s:R)=>num(s.mark).sub(s.avg).times(s.qty);
export function prepare(d:R,t:Frame,now:number){
 const f=d.fields,spot=f.market==='spot';
 if(f.source==='binance'&&(!d.preview?.identity||d.preview.source!=='binance'))rejectExternal(f)
 rejectExternal(f.source==='binance'||f.source==='okx'?{...f,source:undefined}:f);
 ensure(pairs(f.market)&&t.source===(f.source??'hyperliquid')&&num(t.mark).gt(0),'模拟盘行情来源不符');
 const route=paperObservation(f,t);
 const setup=preview(d.kind,f,t);
 const previous=d.preview;
 if(t.source==='okx')ensure(t.identity&&t.kind==='crypto'&&t.step&&previous?.identity===t.identity&&previous.step===t.step&&previous.precision===t.size,'欧易规格已变化');
 if(t.source==='binance')ensure(previous?.identity===t.identity&&previous?.step===t.step&&previous?.minimum===t.minimum&&previous?.precision===t.size,'交易规格变更，需重新确认');
 ensure(previous&&previous.source===t.source,'没有符合要求的预估');
 const p:R={route,qty:'0',avg:'0',funding:'0',fees:'0',realized:'0',leverage:f.leverage??1,spot,
   mark:t.mark,cap:previous.capital,orders:[],index:0,round:1,fails:0,starts:[],last:0,zone:zone(),initial:now,
   interval:Math.floor(now/3600000),seq:0,threshold:0};
 if(d.kind==='grid'){
   ensure(previous.grids===setup.grids&&previous.buyCount===setup.buyCount,'网格起点已变化，请刷新');
   p.unit=String(previous.quantity);p.blank=previous.buyCount;
   p.points=previous.points;
   p.orders=rebuild(p.points,p.blank,p.unit);
   p.startLots=spot?String(previous.first):num(p.unit).times(f.direction==='long'?previous.sellCount:f.direction==='short'?previous.buyCount:0).toString()
 }
 if(d.kind==='recurring')p.due=schedule(f,now);
 if(d.kind==='rule')p.matched=undefined;
 return p
}
export class Paper{
 private readonly checked=new Set<string>();
 access?:Entitlement;
 private busy=false;
 private receipts:Receipts;
 constructor(readonly book:Book,private watch:Watch,private feed:(v:R)=>Promise<Frame>,
   private depth:(v:R,t:Frame)=>Promise<Depth>=async()=>{throw Error('需要真实公开盘口')},
   private exchange:ExecutionPort=new PaperDepth()){
  this.receipts=new Receipts(book);
  book.db.exec(`
    CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY,strategy TEXT,stamp INTEGER,detail TEXT);
    CREATE TABLE IF NOT EXISTS fills(id TEXT PRIMARY KEY,strategy TEXT,stamp INTEGER,detail TEXT);
    CREATE TABLE IF NOT EXISTS cursors(id TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE IF NOT EXISTS paper_curve(stamp INTEGER PRIMARY KEY,total TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS paper_settings(id INTEGER PRIMARY KEY,value TEXT);`)
 }
 rows(){return this.book.list('strategies').filter(d=>!!d.paper&&!d.archived&&!d.testData)}
 private setting(n:number){return JSON.parse(String(this.book.db.prepare('SELECT value FROM paper_settings WHERE id=?').get(n)?.value??'null'))}
 private set(n:number,v:R){this.book.db.prepare('INSERT OR REPLACE INTO paper_settings VALUES(?,?)').run(n,JSON.stringify(v))}
 // Only the aggregate simulated USDC balance is sampled. No trades or market
 // prices are reconstructed for a sleeping machine.
 private nextSample=0;
 sample(now:number){
  if(now<this.nextSample)return;
  const db=this.book.db;
  const interval=1200000;
  const last=Number(db.prepare('SELECT max(stamp) AS stamp FROM paper_curve').get()?.stamp??0);
  if(last&&now<last+interval){this.nextSample=last+interval;return}
  const rows=this.rows();
  this.book.tx(()=>{
   db.prepare('DELETE FROM paper_curve WHERE stamp<?').run(now-90*86400000);
   if(rows.length&&rows.every(d=>!open(d)||(!d.paper.lost&&d.paper.mark!=null))){
    const b=this.balance(),sum=num(b.cash).add(b.floating).sub(10000);
    db.prepare('INSERT OR IGNORE INTO paper_curve(stamp,total) VALUES(?,?)').run(now,sum.toString())
   }
  })
  this.nextSample=now+(rows.length?interval:60000)
 }
 curve(){
  return this.book.db.prepare('SELECT stamp,total FROM paper_curve WHERE stamp>=? AND stamp>COALESCE((SELECT stamp FROM migration_v9 WHERE name=\'unverifiedCurve\'),-1) ORDER BY stamp').all(Date.now()-90*86400000)
 }
 preferences(){return this.setting(1) as Limits|undefined}
 positions(){
  // A stopped strategy may retain a real simulated balance until it is handed over.
  return this.rows().filter(r=>open(r)&&!num(r.paper.qty).isZero()).map(r=>{
   const p=r.paper, priced=!p.lost && num(p.mark).gt(0)
   return {id:r.id,symbol:r.fields.symbol,source:r.fields.source??r.preview?.source,
    market:p.spot?'spot':'perp',qty:p.qty,value:priced?num(p.qty).abs().mul(p.mark).toFixed(6):null,
    floating:priced?unreal(p).toFixed(6):null,stopped:r.state==='已结束'}
  })
 }
 balance(){
  const rows=this.rows();
  let cash=num(10000),locked=num(0),floating=num(0);
  for(const d of rows){
   const p=d.paper;
   cash=cash.plus(pnl(p));floating=floating.plus(unreal(p));
   if(open(d))locked=locked.plus(d.state==='已结束'?hold(p):D.max(p.cap,hold(p)))
  }
  const opening=this.setting(2)
  const today=opening?.date===date(Date.now())?cash.add(floating).sub(opening.open).toFixed(6):undefined
  return {today,cash:cash.toFixed(6),floating:floating.toFixed(6),locked:locked.toFixed(6),available:cash.sub(locked).add(D.min(0,floating)).toFixed(6)}
 }
 private budget(d:R){
  const live=this.rows().filter(open),daily=this.setting(2);
  const value=this.balance(),p=d.preview;
  return checkLimits(this.preferences(),{
   single:Number(p.orderMax??(p.rows?.[0]?.quantity*num(p.rows?.[0]?.price).toNumber()||p.notional)),
   gross:Number(value.locked)+Number(p.capital),count:live.length+1,leverage:d.fields.leverage??1,
   loss:Math.max(0,Number(daily?.open??10000)-Number(value.cash)-Number(value.floating))})
 }
 warning(d:R){
  if(!d.preview||watching(d))return;
  const bad=this.budget(d);
  if(bad.length)d.warnings.push('按你的实盘限额会被拒绝（'+bad.join('、')+'），这次只模拟。')
 }
 private save(d:R){
  d.rev++;
  const s=d.paper;
  s.floating=unreal(s).toString();s.net=pnl(s).add(s.floating).toString();
  if(s.openDate===date(Date.now()))s.today=num(s.net).sub(s.openNet).toString();
  this.book.save(d,'strategies')
 }
 private previewing=false
 async resumePreview(id:string,rev:number){
  const prior=this.book.get(id,'strategies')
  const t={...await this.feed(prior.fields)}
  const depth=await this.depth(prior.fields,t)
  const d=structuredClone(this.book.get(id,'strategies'))
  ensure(!d.testData&&d.rev===rev&&d.paper&&!d.pending&&!d.deviceReview&&t.source===d.preview.source,'请先核对暂停的策略')
  const now=Date.now()
  ensure(t.at<=now&&now-t.at<=10000,'行情已过期')
  const p=d.paper
  paperObservation(d.fields,t,depth,p.route)
  const fills=this.book.db.prepare('SELECT detail FROM fills WHERE strategy=? ORDER BY rowid').all(id)
  let qty=num(p.initialQty??0),fees=num(0)
  for(const x of fills){const f=JSON.parse(String(x.detail));qty=qty.add(num(f.qty).mul(f.side==='买入'?1:-1));fees=fees.add(f.fee)}
  ensure(qty.eq(p.qty)&&fees.eq(p.fees),'请核对成交记录')
  // Match a detached row through the same paper exchange. No receipt, balance or event escapes.
  this.book.db.exec('SAVEPOINT resume_check')
  this.previewing=true
  try{
   this.command(d,'resume')
   const n=this.book.db.prepare('SELECT coalesce(max(rowid),0) n FROM fills').get()!.n
   delete p.lost
   this.execute(d,{...t,depth},now)
   const rows=this.book.db.prepare('SELECT detail FROM fills WHERE strategy=? AND rowid>?').all(id,n)
   return {mark:t.mark,count:rows.length,qty:rows.reduce((v,x)=>v.add(JSON.parse(String(x.detail)).qty),num(0)).toFixed(),at:t.at,conditional:d.kind==='rule'}
  }finally{
   this.previewing=false
   this.book.db.exec('ROLLBACK TO resume_check; RELEASE resume_check')
  }
 }
 private alert(d:R,msg:string){if(!this.previewing)this.watch.notify(d,Date.now(),'模拟盘 · '+d.fields.symbol+' · '+msg)}
 activate(d:R,t:Frame,via:string){
  const now=Date.now(),f=d.fields;
  const s=prepare(d,t,now);
  if(d.replaces){
   const old=this.book.get(d.replaces,'strategies');
   ensure(old.rev===d.previousRev&&old.paper&&num(old.paper.qty).isZero(),'已有模拟仓位，请先明确处理再修改');
   old.state='已结束';old.next='已由新策略替代';old.paper.orders=[];this.save(old)
  }
  const same=this.rows().find(r=>open(r)&&r.fields.market===f.market&&r.fields.symbol===f.symbol);
  const attach=['trailing','protect'].includes(f.kind)||['close','sell','reduce'].includes(f.action);
  if(attach){
   ensure(same&&same.session===d.session&&same.state==='已结束'&&!num(same.paper.qty).isZero(),'没有本会话可管理的模拟持仓，请先停止原策略并保留持仓');
   ensure((same.fields.source??'hyperliquid')===t.source&&same.preview?.source===t.source,'持仓来源不符，不能跨平台接管');
   paperObservation(f,t,undefined,same.paper.route);
   const src=same.paper;
   Object.assign(s,{qty:src.qty,avg:src.avg,leverage:src.leverage,cap:src.cap,attached:true,initialQty:src.qty,stop:f.kind==='protect'&&(f.stopLossPrice!=null||f.stopLossPct!=null)?null:src.stop});
   Object.assign(src,{qty:'0',avg:'0',stop:null});same.next='持仓已交接给 '+d.id;this.save(same);
  }else{
   ensure(!same,'同币种同市场已有模拟策略或持仓');
   ensure(num(this.balance().available).gte(s.cap),'模拟资金不足，请降低本金')
  }
  const item:R={...d,rev:0,paper:{...s,openNet:"0",openDate:date(now)},created:now,state:'运行中',next:'仅模拟盘，真实成交可能更差',environment:'paper',
   until:f.expiresAt?Date.parse(f.expiresAt):null};
  this.save(item);
  this.book.log(item.id,'用户确认模拟',JSON.stringify({via,revision:d.rev,kind:d.kind,market:f.market,source:f.source}));
  d.state=item.state;d.next=item.next;
 }
 settings(v:Limits,approved:boolean){
  const n=limits(v),p=this.preferences();
  const raising=!!p&&Object.keys(n).some(k=>n[k as keyof Limits]>p[k as keyof Limits]);
  ensure(!raising||approved,'提高限额前请先确认新旧数值');
  this.book.tx(()=>{this.set(1,n);this.book.log('paper','用户修改参考限额',JSON.stringify({before:p,after:n}))});
  return {ok:true}
 }
 reset(confirmed:boolean){
  ensure(confirmed,'请先确认结束所有模拟策略');
  this.book.tx(()=>{
   for(const d of this.rows()){
    d.state='已结束';d.archived=true;d.next='已重置，保留历史';d.paper.orders=[];this.save(d)
   }
   this.set(2,{date:date(Date.now()),open:10000});
   this.book.log('paper','模拟盘重置','10000 USDC')
  });return {ok:true}
 }
 command(d:R,op:string){
  const s=d.paper;
  ensure(s&&!d.archived,'请检查模拟策略状态');
  if(op==='cancelPending'){delete d.pending;this.save(d);return}
  if(op==='resume'){
   ensure(!s.disputed,'请先核对成交记录');ensure(['已暂停','需要你处理'].includes(d.state)&&(!d.until||d.until>Date.now()),'现在不能恢复');
   d.state='运行中';s.lost=true;s.zone=zone();s.threshold=Date.now();s.fails=0;d.next='已恢复模拟盘，请查看最近的事件';
   if(d.kind==='grid')s.orders=rebuild(s.points,s.blank,s.unit)
   if(d.kind==='dca'&&s.first&&s.index>0&&!s.orders.length)s.rebuildDca=true
  }else{
   ensure(['pause','stop','flatten'].includes(op),'操作无效');
   if(op==='pause')ensure(d.state==='运行中','仅运行中的策略可以暂停');
   d.state=op==='pause'?'已暂停':op==='flatten'?'正在停止':'已结束';
   if(op==='flatten')ensure(!num(s.qty).isZero(),'模拟仓位为空');
   if(op!=='pause'){s.orders=[];if(s.spot&&op==='stop')delete s.stop;}else s.pausedAt=Date.now();
   d.next=op==='flatten'?'等待可用的 Hyperliquid 模拟盘口':num(s.qty).isZero()?'已取消剩余模拟委托':(op==='stop'?'未托管持仓':'模拟持仓保留')+(s.stop?'，保留本机止损':'，没有止损')
  }
  if(s.spot&&op==='stop')d.next=num(s.qty).isZero()?'已取消剩余模拟委托':'未托管持仓，模拟现货已停止，这些币不再有止损保护';
  delete d.pending;this.save(d);this.alert(d,d.next)
 }
 private events(d:R,reason:string,fill:R,stamp:number,exitOnly:boolean){
   const p=d.paper;
   const ref=localId(d.id,reason,p.index,p.round,++p.seq);
   ensure(this.receipts.add(ref,stamp,fill),'模拟回报已处理');
   if(!exitOnly&&!/网格起始|补仓第/.test(reason)){
    p.starts=p.starts.filter((t:number)=>t>stamp-60000);
    if(p.lastFill!==stamp)p.starts.push(stamp);
    ensure(p.starts.length<=30,'模拟发单过快，已暂停')
   }
   const record:R={...fill,source:d.fields.source??d.preview.source,reason,coin:d.fields.symbol,market:d.fields.market};
   this.book.db.prepare('INSERT INTO orders VALUES(?,?,?,?)').run(ref,d.id,stamp,JSON.stringify({reason,side:record.side}));
   this.book.db.prepare('INSERT INTO fills VALUES(?,?,?,?)').run(ref,d.id,stamp,JSON.stringify(record));
   this.book.log(d.id,'模拟成交',ref+' · '+reason)
 }
 recent(list:R[],mode:string,n=50){
  const ids=list.map(d=>d.id);
  if(!ids.length)return [];
  const events=mode==='events',table=events?'events':'fills';
  return this.book.db.prepare(`SELECT * FROM ${table} WHERE ${events?'id':'strategy'} IN (${ids.map(()=>'?').join(',')}) ORDER BY rowid DESC LIMIT ?`).all(...ids,n).map(r=>events?r:{...r,detail:JSON.parse(String(r.detail))})
 }
 private execute(d:R,t:Frame,now:number,rule?:boolean){
   const p=d.paper,f=d.fields,spot=p.spot;
   const mark=num(t.mark),prev=num(p.mark),n=t.size;
   const side:Sign=f.direction==='short'||f.action==='open_short'?-1:1;
   const end=(text:string)=>{
     // A spot fee can leave a fraction below the market lot. Keep it on the book.
     if(spot&&!num(p.qty).isZero()&&num(p.qty).abs().toDP(n,D.ROUND_DOWN).isZero()){
       delete p.stop;
       text+='，保留不足一个交易单位的现货零头 '+p.qty+' '+f.symbol
     }
     p.orders=[];d.state='已结束';d.next=text;this.alert(d,text)
   };
   let depth=t.depth&&{bids:t.depth.bids.map(x=>[...x]),asks:t.depth.asks.map(x=>[...x])};
   const port=new PaperPort(this.exchange,depth);
   const position=()=>num(p.qty);
   // Keep the VWAP of this order separate from prior spot dust in the account.
   let filledValue=num(0);
   const trade=(dir:Sign,amount:D,reason:string,limit?:D,slip=.005,exitOnly=false,priceBound?:D)=>{
    filledValue=num(0);
    const wanted=(dir<0&&spot?D.min(amount,position()):amount).toDP(n,D.ROUND_DOWN);
    ensure(wanted.gt(0),'可成交数量不足');
    if(t.source==='okx'&&!exitOnly)ensure(wanted.mul(limit??mark).gte(t.minimum!),'低于欧易最小成交量');
    if(t.source==='binance'&&!exitOnly)ensure(wanted.mul(limit??mark).gte(t.minimum!),'名义金额低于币安最小金额');
    const fee=num(limit?d.preview.makerFeePct:d.preview.takerFeePct).div(100);
    let count=num(0);
    port.match({side:dir,size:wanted,mark,leverage:p.leverage,fee,scale:n,slip,limit,bound:priceBound,exitOnly},p,
     qty=>!this.access||this.access.permits(position().toNumber(),dir,qty),
     (price,size,fill)=>{
      filledValue=filledValue.add(price.mul(size));
      this.events(d,reason,fill,now,exitOnly);count=count.plus(size);
     });
    if(count.gt(0)){p.fails=0;p.lastFill=now}
    else if(!priceBound&&++p.fails>=5){d.state='已暂停';d.next='连续 5 次模拟未成交，请检查深度';this.alert(d,d.next)}
    if(!priceBound&&count.lt(wanted))this.alert(d,'市场深度不足，模拟成交 '+count.toString()+'，计划 '+wanted);
    return count
   };
   const reduce=(qty:D,reason:string)=>{
    let rest=D.min(qty,position().abs()).toDP(n,D.ROUND_DOWN);
    if(spot&&rest.mul(mark).lt(10)){
     d.state='需要你处理';d.next='未完成模拟平仓，保留不足 10 USDC 的现货零头';p.orders=[];this.alert(d,d.next);return false
    }
    for(const slip of [.005,.01,.02,.05]){
     if(rest.isZero())break;
     const got=trade(position().gt(0)?-1:1,rest,reason,undefined,slip,true);
     rest=rest.sub(got)
    }
    if(rest.gt(0)){d.state='需要你处理';p.orders=[];d.next='深度不足，模拟平仓未完成，请核对剩余数量';this.alert(d,d.next);return false}
    return true
   };
   const before=p.last;if(now-t.at>2000&&!p.clockWarning){this.alert(d,"行情时间相差超过 2 秒");p.clockWarning=true}p.last=t.at;p.mark=mark.toString();
   if(!spot&&t.hourlyPct!=null&&p.interval<Math.floor(t.at/3600000)){
    if(p.interval+1===Math.floor(t.at/3600000))p.funding=num(p.funding).minus(position().mul(mark).mul(t.hourlyPct).div(100)).toString();
    else this.alert(d,'中断期间资金费未知，合计不完整');
    p.interval=Math.floor(t.at/3600000)
   }
   if(d.state==='正在停止'){
     if(reduce(position().abs(),'用户确认平仓'))end('已停止并模拟平仓');return
   }
   const protect=()=>{
     if(position().isZero())return false;
     // Dust from the previous take-profit cannot trigger a second exit before a new first fill.
     if(spot&&d.kind==='dca'&&p.round>1&&!p.index&&!p.first&&position().toDP(n,D.ROUND_DOWN).isZero())return false;
     const sign=D.sign(position()),entry=num(p.first??p.avg),avg=num(p.avg);
     const move=(pct:number)=>entry.mul(num(1).minus(num(pct).mul(sign).div(100)));
     if(!p.stop&&(!spot||d.state!=='已结束'))p.stop=f.stopLossPrice??(f.stopLossPct?move(f.stopLossPct).toString():sign>0?f.lowerStop:f.upperStop);
     if(f.kind==='trailing'&&(d.state==='运行中'||this.access&&!this.access.continuing())){
       if(!f.activationPrice||mark.sub(f.activationPrice).mul(sign).gte(0)||p.best){
        p.best=(sign>0?D.max(mark,p.best??mark):D.min(mark,p.best??mark)).toString();
        const trail=num(p.best).minus(num(f.trailDiff??num(p.best).mul(f.trailPct).div(100)).mul(sign));
        p.stop=(sign>0?D.max(trail,p.stop??trail):D.min(trail,p.stop??trail)).toString()
       }
     }
     const maintenance=spot?null:position().abs().mul(mark).div(2*(t.max??p.leverage));
     const liquidation=maintenance&&hold(p).plus(unreal(p)).plus(pnl(p)).lte(maintenance);
     const stop=p.stop&&crossedStop(sign>0?'long':'short',mark,p.stop);
     const target=f.takeProfitPct?avg.times(num(1).add(num(f.takeProfitPct).times(sign).div(100))):f.takeProfitPrice?num(f.takeProfitPrice):null;
     const take=d.state==='运行中'&&(target&&mark.sub(target).times(sign).gt(0)||f.takeProfitAmount&&unreal(p).add(pnl(p)).gte(f.takeProfitAmount));
     if(!(take||stop||liquidation))return false;
     p.orders=[];
     if(!reduce(position().abs(),liquidation?'模拟强平':stop?'保护止损':'止盈'))return true;
     if(d.kind==='dca'&&take&&!stop&&!liquidation&&p.round<f.rounds){
       Object.assign(p,{round:p.round+1,due:now+60000,index:0,first:null,stop:null});this.alert(d,'止盈完成，下一轮等待 1 分钟')
     }else end(liquidation?'已触发模拟强平':stop?'已按止损退出':'达到目标已模拟止盈');
     return true
   };
   if(protect()||this.access&&!this.access.continuing()||d.state!=='运行中'||now<p.threshold)return;
   if(d.until&&d.until<=now){end('到期，未完成部分取消，已有持仓保留');return}
   if(f.kind==='trailing'||f.kind==='protect')return;
   const touched=(price:D,dir:Sign)=>onceThrough(prev,mark,price,dir===1);
   if(d.kind==='grid'){
    const unit=num(p.unit);
    if(!p.started){
      if(num(p.startLots).gt(0)){
       const got=trade(side,num(p.startLots),'网格起始仓位');
       if(got.gt(0)&&protect())return;
       if(got.lt(p.startLots)){p.startLots=num(p.startLots).minus(got).toString();d.state='需要你处理';p.orders=[];d.next='初始成交不足，不继续铺网';return}
      }
      p.started=true;return
    }
    const outside=mark.lt(f.lower)||mark.gt(f.upper);
    if(outside&&!p.outside)this.alert(d,'价格已离开区间，不追价');
    p.outside=outside;
    let filled=0;
    while(true){
      const i=p.blank+(mark.lt(prev)?-1:1);
      if(i<0||i>=p.points.length)break;
      const price=num(p.points[i]),dir:Sign=i<p.blank?1:-1;
      if(!touched(price,dir))break;
      ensure(!spot||dir===1||position().gte(unit),'手续费备用币不足');
      trade(dir,unit,'网格第 '+i+' 线',price);
      p.blank=i;filled++;
    }
    if(filled&&f.direction==='neutral'){
      // 方向变化时，止损跟随新的净持仓。回到零仓时移除原方向的阈值。
      p.stop=position().isZero()?undefined:position().gt(0)?f.lowerStop:f.upperStop;
    }
    if(filled)p.orders=rebuild(p.points,p.blank,p.unit);
    ensure(verifyGrid(p.orders,p.points.length-1,p.blank),'网格需要核对');
    protect();return
   }
   if(d.kind==='dca'){
     if(now<(p.due??0))return;
     if(!p.index){
       const qty=num(f.firstAmount).times(p.leverage).div(mark);
       const got=trade(side,qty,'首单');
       if(got.isZero())return;
       p.first=filledValue.div(got).toString();p.index=1;
       p.rebuildDca=true
     }
     if(p.rebuildDca){
       delete p.rebuildDca
       p.orders=Array.from({length:f.maxAdds},(_,i)=>{
        const price=level(num(p.first).mul(num(1).minus(num(f.stepPct).times(side*(i+1)).div(100))),n,spot,side>0,t.step);
        return {price:price.toString(),size:num(f.addAmount).times(p.leverage).div(price).toDP(n,D.ROUND_DOWN).toString(),i:i+1,side}
       }).slice(p.index-1);
     }
     while(p.orders.length&&touched(num(p.orders[0].price),side)){
       const o=p.orders.shift();trade(side,num(o.size),'补仓第 '+o.i+' 档',num(o.price));p.index++
     }
     protect();return
   }
   if(d.kind==='recurring'){
     if(p.zone!==zone()){d.state='已暂停';d.next='时区已变，原计划 '+p.zone+'，请核对';this.alert(d,d.next);return}
     if(now<p.due)return;
     if(f.until&&date(now)!==date(Date.parse(f.until))&&now>Date.parse(f.until)){end('定投到期，持仓保留');return}
     if(f.maxPrice&&mark.gt(f.maxPrice))this.alert(d,'超过定投最高价，本次跳过');
     else if(now-p.due<=1800000){
       const remaining=num(p.remaining??f.amount);
       const spentBefore=hold(p);
       trade(1,remaining.mul(p.leverage).div(mark),'定投第 '+(p.index+1)+' 次');
       p.remaining=D.max(0,remaining.sub(hold(p).sub(spentBefore))).toString();
       if(num(p.remaining).gte(11)&&(p.tries??0)<2&&now-p.due<600000){
        p.tries=(p.tries??0)+1;p.threshold=now+60000;return
       }
     }else this.alert(d,'错过超过 30 分钟，本次定投跳过');
     p.index++;p.remaining=null;p.tries=0;p.due=schedule(f,now);
     if(f.times&&p.index>=f.times)end('定投结束，模拟持仓不再托管');
     return
   }
   if(d.kind==='rule'){
     if(rule===undefined||p.index>=(f.times??1))return;
     const hit=p.matched===false&&rule;
     p.matched=rule;
     if(!hit)return;
     if(before&&now-before>15000){this.alert(d,'中断期间条件曾满足，没有补执行');return}
     if(f.action==='pause_strategy'){
       const target=this.book.get(f.strategyId,'strategies');
       ensure(target.session===d.session&&target.kind!=='rule'&&target.paper,'目标不存在或不能联动');
       if(target.state!=='运行中'){end('联动目标已不在运行，未改变状态');return}
       this.command(target,'pause');end('已暂停指定模拟策略');return
     }
   }
   if(['close','reduce','sell'].includes(f.action)){
     if(f.orderType==='limit'&&(position().isPositive()?mark.lt(f.limitPrice):mark.gt(f.limitPrice)))return;
     const part=f.closePct??f.reducePct;
     const qty=part?position().abs().mul(part).div(100):f.amount?num(f.amount).div(mark):position().abs();
     if(f.kind==='twap'){
      const duration=f.durationMinutes*60000;
      if(now>=p.initial+duration){end('分批到期，未完成部分取消');return}
      p.reduceTarget??=D.min(qty,position().abs()).toString()
      const count=Math.max(1,Math.min(Math.floor(f.durationMinutes*2),Math.floor(+p.reduceTarget*mark.toNumber()/11)))
      const slot=Math.floor((now-p.initial)*count/duration)
      if(slot<p.index)return
      const remaining=num(p.reduceTarget).minus(p.reduced??0)
      const due=D.min(remaining,num(p.reduceTarget).mul(slot+1).div(count).minus(p.reduced??0),num(p.reduceTarget).mul(3).div(count))
      const before=position().abs()
      const ok=reduce(due,'分批减仓')
      p.reduced=num(p.reduced??0).add(before.sub(position().abs())).toString()
      p.index=slot+1
      if(ok&&(position().isZero()||p.index>=count))end('分批减仓结束')
      return
     }
     if(f.orderType==='limit'){
      const wanted=num(p.limitRemaining??D.min(qty,position().abs())).toDP(n,D.ROUND_DOWN)
      if(spot&&wanted.mul(mark).lt(10)){d.state='需要你处理';d.next='不足 10 USDC，保留现货零头';this.alert(d,d.next);return}
      const got=trade(position().gt(0)?-1:1,wanted,'限价只减仓',undefined,.005,true,num(f.limitPrice))
      p.limitRemaining=wanted.sub(got).toString()
      if(got.eq(wanted))end('模拟限价减仓完成，剩余持仓保留')
      else d.next='等待限价内可成交的盘口，剩余 '+p.limitRemaining
      return
     }
     if(reduce(qty,'只减仓'))end('模拟减仓完成，剩余持仓保留');return
   }
   if(f.kind==='twap'){
     const count=Math.max(1,Math.min(Math.floor(f.durationMinutes*2),Math.floor(Number(d.preview.notional)/11)));
     const start=p.initial;
     if(now>=start+f.durationMinutes*60000){end('分批到期，未完成部分取消');return}
     const slot=Math.floor((now-start)/(f.durationMinutes*60000/count));
     if(slot<p.index)return;
     const slice=num(d.preview.notional).div(count),remaining=num(d.preview.notional).minus(p.paid??0);
     const piece=D.min(remaining,slice.times(3),slice.times(slot+1).minus(p.paid??0));
     if(piece.gt(0)){const old=hold(p);trade(side,piece.div(mark),'分批第 '+(slot+1)+' 次',undefined,.03);p.paid=num(p.paid).plus(hold(p).sub(old).mul(p.leverage)).toString()}
     p.index=slot+1;
     if(p.index>=count&&!f.stopLossPct&&!f.stopLossPrice)end('已完成分批，未成交部分取消');protect();return
   }
   if(d.kind==='order'&&p.index)return;
   const limit=f.orderType==='limit'?num(f.limitPrice):undefined;
   if(limit&&!touched(limit,side)&&!(p.index===0&&mark.sub(limit).mul(side).lt(0)))return;
   const filled=trade(side,num(d.preview.quantity),'第 '+(p.index+1)+' 次模拟成交',limit);
   if(filled.isZero()&&d.kind!=='rule'){end('未成交，已取消');return}
   p.index++;
   if(!protect()&&!f.stopLossPrice&&!f.stopLossPct&&!f.takeProfitPrice&&!f.takeProfitPct&&p.index>=(f.times??1))end('模拟成交完成，持仓未托管')
 }
 async cycle(){
  if(this.busy)return;
  this.busy=true;
  try{
   this.book.daily();
   const now=Date.now(),pref=this.setting(2);
   if(pref?.date!==date(now)){
     const val=this.balance();this.set(2,{date:date(now),open:Number(val.cash)+Number(val.floating)})
   }
   for(const d of this.rows().filter(open)){
    const f=d.fields,s=d.paper;
    // Snapshot before repricing. The financial revision must never count as a parameter edit.
    if(s.openDate!==date(now)){
     s.openDate=date(now)
     s.openNet=date(d.created)===s.openDate?'0':pnl(s).add(unreal(s)).toString()
     this.book.tx(()=>this.save(d))
    }
    if(now<s.threshold&&num(s.qty).isZero())continue;
    let pricing=false;
    try{
     rejectExternal(f.source==='binance'||f.source==='okx'?{...f,source:undefined}:f);
     pricing=true;
     const t={...await this.feed(f)};
     s.route=paperObservation(f,t,undefined,s.route);
     ensure(num(t.mark).isFinite()&&num(t.mark).gt(0),'无效标记价');
     if(t.source==='okx')ensure(t.identity&&t.identity===d.preview.identity&&t.step===d.preview.step&&t.size===d.preview.precision&&t.kind==='crypto','欧易规格不符');
     if(t.source==='binance')ensure(t.symbol===f.symbol+'USDT'&&t.identity&&t.identity===d.preview.identity&&t.step===d.preview.step&&t.minimum===d.preview.minimum&&t.size===d.preview.precision&&t.kind==='crypto','币安规格不符');
     ensure(t.source===d.preview.source&&t.source===(f.source??'hyperliquid')&&t.at<=Date.now()&&Date.now()-t.at<=10000,'行情不新鲜');
     if(t.at<=s.last || (s.lost&&t.at<=s.lost))continue;
     pricing=false;
     let rule:boolean|undefined;
     if(d.kind==='rule'&&d.state==='运行中'&&s.index<(f.times??1)){
      try{
      const tests=await Promise.all(f.conditions.map(async(c:R)=>{
        if(c.metric==='time')return now>=Date.parse(c.time);
        const q=c.symbol&&c.symbol!==f.symbol?await this.feed({...f,symbol:c.symbol}):t;
        ensure(q.source===t.source&&Math.abs(t.at-q.at)<=10000,'条件行情无效');
        paperObservation({...f,symbol:c.symbol??f.symbol},q);
        return this.watch.evaluate({...f,...c},q)
      }));
      if(tests.every(v=>v!==undefined))rule=f.join==='any'?tests.some(Boolean):tests.every(Boolean)
      }catch{
       // 辅助条件不可用只暂停开仓判断，保护和退出按当前标记价、盘口单独执行。
       rule=undefined;s.matched=undefined
      }
     }
     if(d.state==='运行中'||d.state==='正在停止'||s.stop||s.qty!=='0'&&!s.spot){pricing=true;t.depth=await this.depth(f,t);pricing=false}
     this.book.tx(()=>{
       if(this.book.get(d.id,'strategies').rev!==d.rev)return;
       pricing=true;
       ensure(Date.now()-t.at<=10000,'行情已过期');
       paperObservation(f,t,t.depth,s.route);
       pricing=false;
       if(s.lost||!this.checked.has(d.id)){
        const fills=this.book.db.prepare('SELECT detail FROM fills WHERE strategy=? ORDER BY rowid').all(d.id);
        let qty=num(s.initialQty??0),fees=num(0)
        for(const x of fills){const f=JSON.parse(String(x.detail));qty=qty.add(num(f.qty).mul(f.side==='买入'?1:-1));fees=fees.add(f.fee)}
        if(!qty.eq(s.qty)||!fees.eq(s.fees)){
         d.state='需要你处理';d.next='持仓或手续费与成交不一致，禁止新增风险';s.orders=[];s.disputed=true;
         this.alert(d,d.next)
        }else if(s.lost)this.alert(d,'行情恢复，已核对成交数量和手续费')
        delete s.lost
       }
       this.execute(d,t,now,rule);
       this.save(d)
     });this.checked.add(d.id)
    }catch(e){
     this.book.tx(()=>{
      const row=this.book.get(d.id,'strategies');if(row.rev!==d.rev)return;
      const message=e instanceof Error?e.message:'';
      if(!pricing&&!/模拟发单过快|超出确认本金|备用币不足|网格需要核对/.test(message)){
       if(row.state==='需要你处理'&&row.next==='程序错误，已暂停')return;
       row.state='需要你处理';row.next='程序错误，已暂停';row.paper.orders=[];row.paper.disputed=true;
       this.book.log(row.id,'模拟盘','程序错误，已暂停');
       this.alert(row,row.next);this.save(row);return
      }
      if(!row.paper.lost){
       row.paper.lost=now;row.next='模拟盘数据不可用，暂停判断';
       if(/模拟发单过快|超出确认本金|备用币不足|网格需要核对/.test(message)){row.state='需要你处理';row.next=message}
       this.alert(row,row.next);this.save(row)
      }
     })
    }
   }
   this.sample(now)
  }finally{this.busy=false}
 }
}
