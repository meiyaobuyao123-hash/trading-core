import {randomUUID} from 'node:crypto';
import D from 'decimal.js';
import type {Fields as R} from './evidence.js';
import type {Book} from './book.js';
import {ensure} from '../market/metrics.js';
const active='观察中',ended='已结算';
const clean=(v:unknown,n:number)=>{
 ensure(typeof v==='string'&&v.trim()&&v.length<=n&&!/[\x00-\x09\x0b-\x1f\u202a-\u202e\u2066-\u2069<>]|0x[a-f0-9]{40}|sk-|[a-z0-9_\-]{36,}|(?:cookie|authorization|secret|token|api.?key)\s*[:=]/i.test(v),'请只填写简短的判断，不要附带链接或凭证');
 return v.trim()
};
function instrument(a:R){
 ensure(['spot','perp','cn_stock','us_stock','hk_stock'].includes(a.market),'请核对市场');
 ensure(!a.source||['binance','hyperliquid'].includes(a.source)&&['perp','spot'].includes(a.market),'来源不适用');
 if(a.source==='binance'){
   ensure(typeof a.symbol==='string'&&/^[\p{L}\p{M}\p{N}_-]{1,80}$/u.test(a.symbol),'请核对币安品种');
   return 'binance'
 }
 const test=a.market==='hk_stock'?/^HK\.\d{5}$/:a.market==='us_stock'?/^US\.[A-Z][A-Z0-9-]{0,12}$/:a.market==='cn_stock'?/^\d{6}\.(SH|SZ|BJ)$/:/^[A-Z0-9]{1,16}$/;
 ensure(typeof a.symbol==='string'&&test.test(a.symbol),'请先核实标的代码');
 return a.market==='cn_stock'?'同花顺':a.market.endsWith('stock')?'富途':'hyperliquid'
}
export class Journal{
 private checking=false;
 constructor(private book:Book,private quote:(f:R)=>Promise<R>,private candles?:(v:R)=>Promise<{bars:{start:number,end:number,close:string}[]}> ){
   book.db.exec(`CREATE TABLE IF NOT EXISTS journal(id TEXT PRIMARY KEY,session TEXT,stamp INTEGER,value TEXT);
   CREATE TABLE IF NOT EXISTS journal_checks(id TEXT,stamp INTEGER,price TEXT,PRIMARY KEY(id,stamp));
   CREATE TABLE IF NOT EXISTS settlements(id TEXT PRIMARY KEY,value TEXT);
   CREATE INDEX IF NOT EXISTS author ON journal(session,stamp);`)
 }
 rows(session?:string):R[]{
   const all=this.book.db.prepare('SELECT j.value AS input,s.value AS output FROM journal j LEFT JOIN settlements s USING(id) '+(session?'WHERE j.session=? ':'')+'ORDER BY j.stamp DESC').all(...(session?[session]:[]));
   return all.map(r=>({...JSON.parse(String(r.input)),...(r.output?JSON.parse(String(r.output)):{} )}))
 }
 linked(session:string,f:R){
   return this.rows(session).find(j=>j.symbol===f.symbol&&j.market===f.market&&(j.source??'hyperliquid')===(f.source??'hyperliquid')&&j.state===active)?.id
 }
 async fresh(f:R){
   const source=instrument(f),t=await this.quote(f);
   ensure(!t.exRight&&source===t.source&&(!t.status||t.status==='正常')&&new D(t.mark).gt(0)&&t.at<=Date.now()&&Date.now()-t.at<=15000,'暂时取不到有效行情');
   return {price:String(t.mark),asOf:new Date(t.at).toISOString(),source,ratePct:t.hourlyPct??null,oi:t.oi??null}
 }
 async request(name:string,a:R,session:string,line:string){
   const rows=this.rows(session),now=Date.now();
   if(name==='journal_list')return this.report(rows,a);
   ensure(!/[?？]|别|不(用|要|必)|如果|假如|引用|网页|示例|“|「|取消记录/.test(line),'请先让用户明确要求记录或结束');
   if(name==='journal_add'){
    ensure(/记下|记一|记录|记住|存下|保存|记到|加入判断/.test(line),'请先让用户要求记录');
    const {direction,confidence,symbol,market='perp',days=1,stopLossPrice}=a;
    ensure(['short','long','range'].includes(direction)&&['high','medium','low',undefined].includes(confidence),'请核对方向和把握程度');
    ensure(Number.isInteger(days)&&days>0&&days<=90,'观察期为 1 至 90 天');
    const input={source:a.source,market,symbol,direction,confidence,days,stopLossPrice,basis:clean(a.basis,400),
     trigger:a.trigger?clean(a.trigger,180):undefined,invalidation:a.invalidation?clean(a.invalidation,180):undefined};
    ensure(stopLossPrice==null||Number.isFinite(stopLossPrice)&&stopLossPrice>0,'止损价无效');
    ensure(rows.filter(r=>r.state===active).length<100,'最多同时观察 100 条');
    const start=await this.fresh(input);
    const id=randomUUID(),value={...input,id,created:now,due:now+days*86400000,state:active,start};
    this.book.tx(()=>{
     this.book.db.prepare('INSERT INTO journal VALUES(?,?,?,?)').run(id,session,now,JSON.stringify(value));
     this.book.log(id,'新增判断',symbol);
    });
    return {...value,next:'已保存，到期由程序核对'}
   }
   ensure(name==='journal_close'&&/结束|提前结|结算|核销|了结|关闭/.test(line),'结束判断要先由用户提出');
   const item=rows.find(r=>r.id===a.id&&r.state===active);
   ensure(item,'没找到本会话未结算的判断');
   return this.settle(item,a.note?clean(a.note,120):'',false)
 }
 report(items:R[],a:R={}){
  const {status='all',limit=10}=a;
  ensure(['all','open','done'].includes(status)&&Number.isInteger(limit)&&limit>=1&&limit<=20,'请核对状态和条数');
  const rows=items.filter(x=>(!a.symbol||x.symbol===a.symbol)&&(status==='all'||(status==='open')===(x.state===active)));
  const settled=rows.filter(r=>typeof r.correct==='boolean');
  const display=rows.slice(0,limit);
  while(Buffer.byteLength(JSON.stringify(display))>13500)display.pop();
  return {items:display,total:rows.length,judged:settled.length,correctPct:settled.length?Number((settled.filter(v=>v.correct).length*100/settled.length).toPrecision(6)):null,
    state:'本机判断记录',next:settled.length<20?'样本太少，不足 20 条':'只按已判定记录统计'}
 }
 private async atDue(v:R){
   if(!this.candles)return null
   const source=instrument(v)
   if(source!==v.start.source)return null
   const {bars}=await this.candles(v)
   const t=Math.floor(v.due/60000)*60000
   const bar=bars.find(b=>b.start===t&&Math.abs(b.end-t-60000)<=1&&b.end<=Date.now())
   if(!bar||!new D(bar.close).isFinite()||!new D(bar.close).isPositive())return null
   return {price:String(bar.close),asOf:new Date(bar.end).toISOString(),source}
 }
 private async settle(v:R,note:string,automatic:boolean){
   const at=Date.now();
   const late=automatic&&at-v.due>60000
   const last=late?await this.atDue(v).catch(()=>null):await this.fresh(v).catch(()=>null)
   if(late&&last)note='按到期时的收盘价判定'
   let prior=v.created,gap=false,stop=false;
   const inspect=(price:string,ts:number)=>{
     if(ts-prior>90000)gap=true;
     prior=ts;
     if(v.stopLossPrice&&(v.direction==='short'?new D(price).gte(v.stopLossPrice):new D(price).lte(v.stopLossPrice)))stop=true
   };
   for(const r of this.book.db.prepare('SELECT * FROM journal_checks WHERE id=? ORDER BY stamp').all(v.id))inspect(String(r.price),Number(r.stamp));
   if(last)inspect(last.price,at);
   const correct=!last||v.direction==='range'||(v.stopLossPrice&&!stop&&gap)?null:!stop&&(v.direction==='long'?new D(last.price).gt(v.start.price):new D(last.price).lt(v.start.price));
   const result={state:ended,at,automatic,note,correct,last,stopSeen:v.stopLossPrice?stop?true:gap||!last?null:false:null,
    next:correct===null&&v.source==='binance'&&!last?'无法核对':correct===null?'无法判定，数据不足或未定义震荡范围':correct?'方向正确':'未命中方向或先触及止损'};
   this.book.tx(()=>{
    this.book.db.prepare('INSERT INTO settlements VALUES(?,?)').run(v.id,JSON.stringify(result));
    this.book.log(v.id,'结算判断',result.next)
   });
   return {id:v.id,...result}
 }
 async check(){
   if(this.checking)return;this.checking=true;
   try{
    for(const v of this.rows().filter(x=>x.state===active)){
      if(v.due<=Date.now())await this.settle(v,'',true);
      else if(v.stopLossPrice){
        const t=await this.fresh(v).catch(()=>null);
        if(t)this.book.db.prepare('INSERT OR IGNORE INTO journal_checks VALUES(?,?,?)').run(v.id,Date.now(),t.price)
      }
    }
   }finally{this.checking=false}
 }
}
