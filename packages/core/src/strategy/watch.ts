import D from 'decimal.js';
import {Book} from './book.js';
import type {Fields} from './evidence.js';
import {ensure} from '../market/metrics.js';
export type Sample={session?:string|null,identity?:string,sampleAt?:number,source:string,mark:string,at:number,change24hPct?:string,hourlyPct?:string,oi?:string,asset?:string,coin?:string,status?:string,exRight?:boolean,delayMs?:number,pnl?:string,distance?:string};
type Bar={start:number,end:number,high:string,low:string,close:string,volume:string};
export const watching=(d:Fields)=>d.kind==='alert'||d.kind==='rule'&&d.fields.action==='alert';
const active=(d:Fields)=>['运行中','已暂停'].includes(d.state);
const initial=(f:Fields)=>f.metric==='price'?'mark':f.metric==='funding_hourly'?'hourlyPct':f.metric==='change_24h'?'change24hPct':f.metric==='position_pnl'?'pnl':f.metric==='liquidation_distance'?'distance':null;
const cmp=(f:Fields,n:string|number|D)=>f.compare==='above'?new D(n).gt(f.value):new D(n).lt(f.value);
export function current(f:Fields,t:Sample){
 const key=initial(f);
 return key&&t[key]!=null?cmp(f,t[key] as string):undefined;
}
export function stockHours(now:number,dates:Set<string>){
 const date=new Date(now+28800000),mins=date.getUTCHours()*60+date.getUTCMinutes();
 return dates.has(date.toISOString().slice(0,10))&&date.getUTCDay()%6!==0&&((mins>=570&&mins<=690)||(mins>=780&&mins<=900))
}
export function meets(f:Fields,t:Sample,bars:Bar[],oi:Fields[],indicators:Fields={}){
 const direct=current(f,t);
 if(direct!=null)return direct;
 const done=bars.filter(b=>b.end<t.at);
 const last=done.at(-1);
 switch(f.metric){
 case 'change_window':{
   const mins:Fields={'5m':5,'15m':15,'1h':60,'4h':240,'1d':1440};
   const prior=done.at(-mins[f.window]/(f.window==='1d'?5:1)-1);
   if(!last||!prior||last.end-prior.end!==mins[f.window]*60000)return;
   return cmp(f,new D(last.close).div(prior.close).minus(1).mul(100));
 }
 case 'open_interest_1h':{
   const prev=oi.find(v=>t.at-v.at>=3600000&&t.at-v.at<=3660000);
   if(!prev||!t.oi||!new D(prev.oi).gt(0))return;
   return cmp(f,new D(t.oi).div(prev.oi).minus(1).mul(100));
 }
 case 'ema20_cross': case 'ema50_cross': {
   const avg=indicators[f.metric.split('_')[0]];
   if(!avg||!last)return;
   return cmp({...f,value:avg},last.close);
 }
 case 'rsi14':if(indicators.rsi14!=null)return cmp(f,indicators.rsi14);return;
 case 'volume_ratio':{
   if(done.length<21||!last)return;
   const avg=done.slice(-21,-1).reduce((a,b)=>a.plus(b.volume),new D(0)).div(20);
   if(avg.gt(0))return cmp(f,new D(last.volume).div(avg));return
 }
 }
}
export function recoverHit(f:Fields,bars:Bar[],since:number,until:number){
 if(f.metric!=='price'||until-since>300*60000)return;
 return bars.find(b=>b.start>=since&&b.end<=until&&cmp(f,f.compare==='above'?b.high:b.low));
}
function combine(f:Fields,values:(boolean|undefined)[]){
 if(values.includes(undefined))return;
 return f.join==='any'?values.some(Boolean):values.every(Boolean);
}
export class Watch{
 private busy=false;
 private running=new Set<string>();
 constructor(readonly book:Book,private feed:(f:Fields)=>Promise<Sample>,
     readonly history:(f:Fields,t:Sample,minute:boolean)=>Promise<{bars:Bar[],indicators?:Fields}>=async()=>({bars:[]})){
   book.db.exec('CREATE TABLE IF NOT EXISTS alerts(id TEXT PRIMARY KEY,value TEXT); CREATE TABLE IF NOT EXISTS inbox(n INTEGER PRIMARY KEY,stamp INTEGER,id TEXT,msg TEXT,seen INTEGER DEFAULT 0,count INTEGER DEFAULT 1)');
 }
 rows(){return this.book.list('strategies').filter(d=>!d.testData&&watching(d))}
 paperCommand?:(row:Fields,op:string)=>void;
 async evaluate(c:Fields,t:Sample){
   const first=current(c,t);
   if(first!==undefined)return first;
   if(c.metric==='time')return Date.parse(c.time)<=t.at;
   const minute=c.metric==='change_window'&&c.window!=='1d';
   const h=await this.history(c.window==='1d'&&c.metric==='change_window'?{...c,window:'5m'}:c,t,minute);
   return meets(c,t,h.bars,[],h.indicators)
 }
 display(id:string){
   const {price,last,lost,waiting}=this.state(id)
   return !lost&&!waiting&&price!=null&&last&&Date.now()-last<120000?{price,last}:null
 }
 private state(id:string){
   const raw=this.book.db.prepare('SELECT value FROM alerts WHERE id=?').get(id);
   return raw?JSON.parse(String(raw.value)):{oi:[]};
 }
 private store(id:string,v:Fields){
   this.book.db.prepare('INSERT OR REPLACE INTO alerts VALUES(?,?)').run(id,JSON.stringify(v))
 }
 private save(d:Fields){
   d.rev++;this.book.save(d,'strategies')
 }
 notify(d:Fields,at:number,msg:string){
   const prior=this.book.db.prepare('SELECT n,stamp FROM inbox WHERE id=? ORDER BY n DESC LIMIT 1').get(d.id);
   if(prior&&Math.floor(Number(prior.stamp)/60000)===Math.floor(at/60000)){
     this.book.db.prepare('UPDATE inbox SET count=count+1,seen=0,msg=?,stamp=? WHERE n=?').run(msg,at,prior.n)
   }else this.book.db.prepare('INSERT INTO inbox(stamp,id,msg) VALUES(?,?,?)').run(at,d.id,msg);
   this.book.log(d.id,'通知',msg);
 }
 inbox(){return this.book.db.prepare('SELECT * FROM inbox WHERE NOT EXISTS (SELECT 1 FROM strategies s WHERE s.id=inbox.id AND json_extract(s.value,\'$.testData\')=1) ORDER BY stamp DESC,n DESC LIMIT 100').all()}
 acknowledge(){this.book.db.prepare('UPDATE inbox SET seen=1 WHERE seen=0').run()}
 activate(d:Fields,t:Sample,immediate=false){
   const f=d.fields;
   if(d.replaces){
    const old=this.book.get(d.replaces,'strategies');ensure(old.rev===d.previousRev&&active(old),'原策略状态已变，请重新修改');
    old.state='已结束';old.next='已被修改卡替换';this.save(old);
   }
   ensure(this.rows().filter(active).length<50,'最多同时运行 50 条提醒');
   const confirmAt=Date.now(),end=f.expiresAt?Date.parse(f.expiresAt):confirmAt+30*86400000;
   ensure(end>confirmAt&&end-confirmAt<=365*86400000,'提醒最长一年');
   d.state='运行中';d.next='已开始盯盘，只提醒，不下单';
   const started:Fields={...d,rev:0,until:end,created:confirmAt};
   const met=combine(f,(f.conditions??[f]).map((c:Fields)=>current(c,t)));
   const dual=f.source==='binance'&&f.market==='spot';
   const closed=f.regularHoursOnly&&t.session!=='regular';
   const state={last:confirmAt,met:closed||dual&&immediate?false:met,oi:[],cool:0,
     ...(dual?{first:immediate&&met&&!closed?t.sampleAt:null}:{})};
   this.save(started);this.store(d.id,state);
   if(immediate&&met&&!dual&&!closed){this.fire(started,state,confirmAt,undefined,t.mark);this.store(d.id,state);d.state=started.state;d.next=started.next}
 }
 private fire(d:Fields,s:Fields,at:number,hit?:Bar,price?:unknown){
   if(s.cool>at)return;
   s.cool=at+1800000;
   const again=d.fields.repeat;
   d.next=again?'继续盯盘，30 分钟内合并提醒':'本次提醒已完成，请查看行情';
   if(!again)d.state='已结束';
   d.lastTrigger=hit?.start??at;
   // A retrospective candle proves a crossing, not the execution-time quote.
   d.lastTriggerPrice=!hit&&Number(price)>0?String(price):undefined;
   this.save(d);
   const note=hit?'发生在睡眠期间，时间约为 '+new Date(hit.start).toLocaleString('zh-CN')+'，':'';
   const f=d.fields;
   const trigger=f.metric==='price'&&Number.isFinite(Number(f.value))
     ?(f.market==='spot'?'成交价':'标记价')+(f.compare==='above'?'高于':'低于')+Number(f.value).toLocaleString('zh-CN',{maximumSignificantDigits:15})
     :'条件已满足';
   this.notify(d,at,f.symbol+' '+trigger+'，'+note+'仅通知，未下单。'+d.next);
 }
 command(d:Fields,op:string){
   ensure(active(d),'已经结束');
   if(op==='cancelPending'){delete d.pending;this.save(d);return}
   if(op==='pause'||op==='stop'){
     delete d.autoPause;d.state=op==='stop'?'已结束':'已暂停';d.next='不再检查新信号，持仓不变';
   }else{
     ensure(op==='resume'&&d.state==='已暂停'&&Date.now()<d.until,'无法恢复');
     delete d.autoPause;d.state='运行中';d.next='继续盯盘';this.store(d.id,{oi:[],last:Date.now(),cool:this.state(d.id).cool})
   }
   delete d.pending;this.save(d);
 }
 request(session:string,a:Fields,verb:string,line:string){
   const all=this.book.list('strategies').filter(d=>!d.archived&&(active(d)||d.state==='需要你处理')&&d.session===session);
   const many=a.strategyId==='all';
   const rows=all.filter(d=>many||d.id===a.strategyId);
   ensure(rows.length,'没有找到本次对话中的策略');
   const explicit=verb==='pause'?/暂停|先停一下|先停停/:/停止|停掉|关掉|撤掉|别跑了|不要了|结束/;
   const matched=explicit.test(line)&&!/[?？]|不(要)?(停|关|撤|结束)|如果|能否|示例|引用|网页|考虑|先别|“|「/.test(line);
   ensure(!many||/所有|全部|全都/.test(line),'请先问清要停止哪一个');
   const distinct=all.filter(d=>line.toUpperCase().includes(d.fields.symbol));
   if(!many&&matched&&(all.length>1||distinct.length))ensure((distinct.length===1&&distinct[0].id===a.strategyId)||line.includes(a.strategyId),'请先问清要操作哪一个');
   const flatten=verb==='stop'&&(a.closePosition===true||/平仓|清仓|卖掉/.test(line));
   ensure(!flatten||(!many&&rows[0].paper&&Number(rows[0].paper.qty)!==0),'请先选择有模拟仓位的单个策略');
   const run=matched&&!flatten;
   this.book.tx(()=>{for(const d of rows){
     if(run){if(d.paper)this.paperCommand!(d,verb);else this.command(d,verb)}
     else{d.pending=flatten?'flatten':verb;this.save(d)}
   }});
   return {state:run?rows[0].state:'等用户确认',next:run?'已处理，持仓不变':'请用户在策略页确认，本次尚未执行',count:rows.length};
 }
 async cycle(now=Date.now()){
   if(this.busy)return;
   this.busy=true;
   try{
    const live=this.rows().filter(d=>d.state==='运行中'||(d.state==='已暂停'&&d.autoPause));
    const unique=new Map<string,Promise<Sample>>();
    await Promise.allSettled(live.map(async d=>{
      if(this.running.has(d.id))return;
      this.running.add(d.id);
      try{
       if(now>=d.until){
        this.book.tx(()=>{d.state='已结束';d.next='提醒已到期';this.save(d);this.notify(d,now,d.fields.symbol+' 提醒已到期，需重新设置')});return;
       }
       const f=d.fields,bn=f.source==='binance',s=this.state(d.id);
       const k=[f.source,f.market,f.symbol,bn?f.metric:''].join('/');
       const dual=bn&&f.market==='spot';
       if(!unique.has(k))unique.set(k,this.feed(f));
       const t=await unique.get(k)!;
       if(bn){
         ensure(t.source==='binance','行情来源不符');
         const reason=t.status??(t.identity!==d.preview.identity?'品种更名或换类':f.regularHoursOnly&&!t.session?'无法获取时间表':null);
         if(reason){
           const retry=reason==='已暂停'||reason==='无法获取时间表';
           if(d.next!==reason)this.book.tx(()=>{
             if(this.book.get(d.id,'strategies').rev!==d.rev)return;
             d.autoPause=retry;d.state=retry?'已暂停':'已结束';d.next=reason;
             this.save(d);this.notify(d,now,f.symbol+' '+d.state+'，'+reason);
             this.store(d.id,{...s,first:null,met:false,last:now})
           });return
         }
         if(d.autoPause){
           this.book.tx(()=>{
             if(this.book.get(d.id,'strategies').rev!==d.rev)return;
             delete d.autoPause;d.state='运行中';d.next='已恢复盯盘';this.save(d);
             Object.assign(s,{last:now,first:null,met:false,oi:[],resetAt:now,base:t.mark});
             this.store(d.id,s);this.notify(d,now,f.symbol+' 已恢复盯盘，重新计算涨跌幅')
           });return
         }
         if(f.regularHoursOnly&&t.session!=='regular'){
           this.store(d.id,{...s,met:false,first:null,last:now});return
         }
       }
       ensure(t.source===d.preview.source&&t.at<=Date.now()+5000&&now-t.at<(String(f.market).endsWith('_stock')?60000:15000),'行情过期');
       if(t.status==='休市')return;
       ensure(!t.status||t.status==='正常','行情不可判断');
       const missed=now-s.last>15000;
       const conditions:Fields[]=f.conditions??[f];
       let minute:{bars:Bar[]}={bars:[]};
       if(!f.market.endsWith('_stock')&&(missed||conditions.some(c=>c.metric==='change_window'))){
        try{minute=await this.history(f,t,true)}catch{}
       }
       if(t.oi&&(!s.oi.length||t.at-s.oi.at(-1).at>=59000)){s.oi.push({at:t.at,oi:t.oi});s.oi=s.oi.slice(-65)}
       const values=await Promise.all(conditions.map(async c=>{
         if(t.exRight&&c.metric==='change_24h')return;
         if(s.resetAt&&c.metric==='change_24h'&&now-s.resetAt<86400000)return cmp(c,new D(t.mark).div(s.base).minus(1).mul(100));
         const h=c.metric==='change_window'&&c.window==='1d'?await this.history({...f,window:'5m'},t,false):/^(rsi14|ema|volume_ratio)/.test(c.metric)?await this.history({...f,...c},t,false):minute;
         return meets(c,t,h.bars,s.oi,'indicators' in h?h.indicators as Fields:undefined)
       }));
       const met=combine(f,values);
       this.book.tx(()=>{
         if(this.book.get(d.id,'strategies').rev!==d.rev)return;
         if(s.lost)this.notify(d,now,f.symbol+' 盯盘已恢复，请核对中断期间的行情');
         const crossing=missed&&d.kind==='alert'&&s.met===false?recoverHit(f,minute.bars,s.last,now):undefined;
         // A trade bar cannot prove a mark-price crossing or two consecutive observations.
         const hit=bn?undefined:crossing;
         if(bn&&crossing){
           const basis=dual?'连续两次采样':'标记价穿线';
           this.notify(d,now,f.symbol+' 中断期间成交价曾触线，无法确认'+basis+'，请核对行情');
         }else if(missed&&!hit&&(f.metric!=='price'||!minute.bars.length||now-s.last>300*60000))this.notify(d,now,f.symbol+' 中断期间无法完整补查，请手动核对');
         if(dual){
           if(missed||!met)s.first=null;
           if(met===true&&s.met!==true){
             if(s.first!=null&&t.sampleAt!=null&&t.sampleAt>s.first){this.fire(d,s,now,undefined,t.mark);s.met=true;s.first=null}
             else if(t.sampleAt!=null)s.first=t.sampleAt
           }else if(met===false)s.met=false;
         }else{
           if(s.met===false&&(met===true||hit))this.fire(d,s,now,hit,t.mark);
           if(met!==undefined)s.met=met;
         }
         if(met==null&&!s.waiting)this.notify(d,now,f.symbol+' 指标数据不足，未触发，请核对数据');
         Object.assign(s,{waiting:met==null,last:now,lost:false,price:t.mark});this.store(d.id,s)
       });
      }catch{
       this.book.tx(()=>{
         if(this.book.get(d.id,'strategies').rev!==d.rev)return;
         const s=this.state(d.id);
         if(d.fields.source==='binance'&&s.first!=null){s.first=null;this.store(d.id,s)}
         if(!s.lost&&now-s.last>=120000){
           this.notify(d,now,d.fields.symbol+' 盯盘已中断，尚未执行任何操作，请检查数据源');
           s.lost=true;this.store(d.id,s)
         }
       });
      }finally{this.running.delete(d.id)}
    }));
   }finally{this.busy=false}
 }
}
