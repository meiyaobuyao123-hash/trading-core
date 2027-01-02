import {candles,ensure} from '../market/metrics.js';
import type {OpenD} from './opend.js';
type Row=Record<string,any>;
export const secTools=['sec_search','sec_quote','sec_candles','sec_market'];
export function security(code:string){
 ensure(typeof code==='string'&&/^(HK\.\d{5}|US\.[A-Z][A-Z0-9-]{0,12})$/.test(code),'请先查准港股或美股代码');
 return {market:code.startsWith('HK.')?1:11,code:code.slice(3)}
}
function prefix(m:number){ensure(m===1||m===11,'市场不支持');return m===1?'HK.':'US.'}
const currency=(s:string)=>s.startsWith('HK.')?'HKD':'USD';
const short=(v:unknown)=>String(v??'').replace(/[<>`\u0000-\u001f\u202a-\u202e]/g,'').slice(0,60);
const day=(ms:number,us:boolean)=>new Intl.DateTimeFormat('sv-SE',{timeZone:us?'America/New_York':'Asia/Hong_Kong'}).format(ms);
export class Securities{
 constructor(private client:Pick<OpenD,'call'|'connected'>){}
 // Separate from the model's capped sec_candles response. One window of
 // closed sessions per stock per day, including a carry-in before day one.
 private plans=new Map<string,Promise<number[]>>()
 async planDays(code:string,now=Date.now()):Promise<number[]>{
  const sec=security(code)
  ensure(this.client.connected,'请先连接富途行情')
  const span=86400000,end=Math.floor(now/span)*span
  const key=end+'/'+code
  const cached=this.plans.get(key)
  if(cached)return cached
  const read=async()=>{
   const info=await this.client.call(3202,{market:sec.market,securityList:[sec]})
   const row=info.staticInfoList?.find((r:Row)=>r.basic?.security?.code===sec.code&&r.basic.security.market===sec.market)
   ensure([3,4].includes(row?.basic?.secType),'仅支持股票与 ETF')
   const q=await this.client.call(3104,{bGetDetail:true})
   ensure(q.remainQuota>0||q.detailList?.some((x:Row)=>x.security.code===sec.code&&x.security.market===sec.market),'历史行情额度不足')
   const iso=(t:number)=>new Date(t).toISOString().slice(0,10)
   const h=await this.client.call(3103,{security:sec,beginTime:iso(end-1110*span),endTime:iso(end-span),
     rehabType:1,klType:2,maxAckKLNum:1000,extendedTime:false})
   ensure(h.security?.code===sec.code&&h.security.market===sec.market&&!h.nextReqKey?.length&&Array.isArray(h.klList),'三年日线不完整')
   const prices=new Map<number,number>()
   for(const bar of h.klList){
    if(bar.isBlank)continue
    const d=String(bar.time).slice(0,10),t=Date.parse(d+'T00:00:00Z')
    ensure(Number.isFinite(t)&&iso(t)===d&&t<end&&t>=end-1110*span&&!prices.has(t)&&
      Number.isFinite(bar.closePrice)&&bar.closePrice>0,'日线日期或价格异常')
    prices.set(t,bar.closePrice)
   }
   ensure(prices.size>=680,'交易日样本不足')
   let last=0,asOf=-Infinity
   const values:number[]=[]
   for(let t=end-1110*span;t<end;t+=span){
    const x=prices.get(t)
    if(x!==undefined){last=x;asOf=t}
    if(t<end-1096*span)continue
    // Carry the last known close over weekends/holidays, never a future bar.
    ensure(t-asOf<=10*span,'报价缺口过长')
    values.push(last)
   }
   return values
  }
  for(const k of this.plans.keys())if(!k.startsWith(end+'/'))this.plans.delete(k)
  ensure(this.plans.size<250)
  const result=read()
  this.plans.set(key,result)
  try{return await result}catch(e){this.plans.delete(key);throw e}
 }
 private async calendar(us:boolean){
  const now=Date.now(),today=day(now,us);
  const securityList=[security(us?'US.AAPL':'HK.00700')];
  const {marketInfoList:[{marketState:state}]}=await this.client.call(3223,{securityList});
  const {tradeDateList:dates}=await this.client.call(3219,{market:us?2:1,beginTime:today,endTime:day(now+14*86400000,us)});
  const tradeDay=dates.find((x:Row)=>x.time===today);
  const ongoing=!!tradeDay&&[3,5].includes(state);
  const next=dates.find((x:Row)=>x.time>today||x.time===today&&[1,2,4,8,9].includes(state));
  return {market:us?'US':'HK',session:ongoing?'交易中':state===4?'午休':'非正常交易时段',state,halfDay:tradeDay?tradeDay.tradeDateType>0:null,
   zone:us?'America/New_York':'Asia/Hong_Kong',nextOpen:next?next.time+(next.tradeDateType===2||next.time===today&&state===4?' 13:00':' 09:30'):null}
 }
 private async data(name:string,a:Row){
  ensure(this.client.connected,'请先在交易所页连接本机 OpenD');
  ensure(secTools.includes(name)&&['hk','us',undefined].includes(a.market),'不支持的市场');
  if(name==='sec_market'){
    const rows=[];for(const us of a.market?[a.market==='us']:[false,true])rows.push(await this.calendar(us));
    return {items:rows}
  }
  if(name==='sec_search'){
    const limit=a.limit??10;
    ensure(typeof a.query==='string'&&/^[\p{L}\p{N} .-]{1,40}$/u.test(a.query)&&Number.isInteger(limit)&&limit>0&&limit<=10,'请检查名称和条数');
    const r=await this.client.call(3262,{keyword:a.query,max_count:30});
    const rows=r.search_quote_list.filter((x:Row)=>[1,11].includes(x.market)&&[3,4].includes(x.sec_type));
    const ambiguous=rows.some((x:Row)=>x.market===1)&&rows.some((x:Row)=>x.market===11)&&!a.market;
    return {askMarket:ambiguous?'请用户选港股还是美股':null,items:rows.filter((x:Row)=>!a.market||x.market===(a.market==='hk'?1:11)).slice(0,limit).map((x:Row)=>{
      const code=prefix(x.market)+x.code;security(code);
      return {code,name:short(x.name),type:x.sec_type===3?'正股':'ETF',currency:currency(code)}
    })}
  }
  const codes=name==='sec_quote'?a.codes:[a.code];
  ensure(Array.isArray(codes)&&codes.length>=1&&codes.length<=10,'请每次查询 1 至 10 个代码');
  const list=codes.map(security);
  if(name==='sec_quote'){
   const {snapshotList:rows}=await this.client.call(3203,{securityList:list});
   const missing:string[]=[],items:Row[]=[];
   for(const code of codes){
     const r=rows.map((b:Row)=>b.basic).find((x:Row)=>prefix(x.security.market)+x.security.code===code);
     if(!r||![3,4].includes(r.type)||!Number.isFinite(r.curPrice)){missing.push(code);continue}
     items.push({code,currency:currency(code),name:short(r.name),price:r.curPrice,bid:r.bidPrice??null,ask:r.askPrice??null,
       changePct:r.lastClosePrice>0?Number(((r.curPrice/r.lastClosePrice-1)*100).toPrecision(8)):null,
       lot:r.lotSize,suspended:r.isSuspend,asOf:r.updateTimestamp?new Date(r.updateTimestamp*1000).toISOString():short(r.updateTime)})
   }
   return {items,missing}
  }
  const [sec]=list,us=sec.market===11,now=Date.now(),daily=(a.interval??'1d')==='1d',limit=a.limit??120;
  ensure((daily||a.interval==='1h')&&Number.isInteger(limit)&&limit>=1&&limit<=300,'仅支持日线或小时线，1 至 300 根');
  const info=await this.client.call(3202,{market:sec.market,securityList:list});
  ensure([3,4].includes(info.staticInfoList?.[0]?.basic?.secType),'仅支持正股与 ETF');
  const quota=await this.client.call(3104,{bGetDetail:true});
  ensure(quota.remainQuota>0||quota.detailList?.some((x:Row)=>x.security.code===sec.code&&x.security.market===sec.market),'历史行情额度不足');
  const h=await this.client.call(3103,{security:sec,beginTime:day(now-86400000*(daily?limit*2+25:Math.ceil(limit/3)+20),us),endTime:day(now,us),rehabType:1,klType:daily?2:9,maxAckKLNum:1000,extendedTime:false});
  ensure(h.security.code===sec.code&&h.security.market===sec.market&&!h.nextReqKey?.length,'K 线不完整，请缩短时间');
  const bars=h.klList.filter((x:Row)=>!x.isBlank&&x.timestamp>0).slice(-limit).map((x:Row)=>{
    const start=x.timestamp*1000;
    return {start,end:start+(daily?86400000:3600000)-1,open:String(x.openPrice),high:String(x.highPrice),low:String(x.lowPrice),close:String(x.closePrice),volume:String(x.volume)}
  });
  return {code:codes[0],currency:currency(codes[0]),adjustment:'前复权',...candles(bars,now,limit)}
 }
 async query(name:string,a:Row){
  const r={source:'富途 OpenD',quoteLevel:'未核实，可能延迟',asOf:new Date().toISOString(),...await this.data(name,a)};
  ensure(Buffer.byteLength(JSON.stringify(r))<15360,'请减少条数');return r
 }
}
