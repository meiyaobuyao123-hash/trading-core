import {ensure} from './metrics.js';
export const durations={overview:5000,candles:15000,orderbook:2000,funding:300000};
export const intervals={'5m':300000,'15m':900000,'1h':3600000,'4h':14400000,'1d':86400000};
export type Method=keyof typeof durations;
export type Args={source:'hyperliquid'|'binance',market:'spot'|'perp',coins:string[],limit:number,days:number,interval:keyof typeof intervals};
export const symbolPattern=/^[a-zA-Z0-9_]{1,24}$/;
export function shape(data:any,keys:string[]){
  ensure(data&&Object.getPrototypeOf(data)===Object.prototype&&Object.keys(data).every(k=>keys.includes(k)),'未知字段');
}
export function parse(method:string,raw:any):[Method,Args]{
  ensure(method.startsWith('market.')&&Object.hasOwn(durations,method.slice(7)),'不支持的请求');
  const action=method.slice(7) as Method;
  shape(raw,['market','source',...(action==='overview'?['coins']:['coin']),
    ...(action==='candles'?['interval','limit']:action==='funding'?['days']:[])]);
  const {source='hyperliquid',market='perp',days=7,limit=120,interval='1h'}=raw;
  ensure(['hyperliquid','binance'].includes(source)&&['perp','spot'].includes(market),'来源或市场无效');
  ensure(source!=='hyperliquid'||market==='perp','Hyperliquid 现货暂不支持');
  ensure(action!=='candles'||typeof raw.interval==='string'&&Object.hasOwn(intervals,interval),'周期无效');
  ensure(Number.isInteger(days)&&days>=1&&days<=30&&Number.isInteger(limit)&&limit>=1&&limit<=300,'范围无效');
  const coins=action==='overview'?raw.coins:[raw.coin];
  ensure(Array.isArray(coins)&&coins.length>=1&&coins.length<=10,'币种应为 1 至 10 个');
  for(const coin of coins){
    ensure(typeof coin==='string'&&!coin.includes(':'),'本步不支持 HIP-3');
    ensure(symbolPattern.test(coin),'币种无效');
  }
  return [action,{source,market,days,limit,interval,coins:[...new Set<string>(coins.map(c=>c.toUpperCase()))]}];
}
// All future strategy boundaries must call this before accepting a draft, trigger or valuation.
export function assertStrategySource(draft:unknown):void{
  if(typeof draft==='string')ensure(!/同花顺|hithink|(?:^|\W)ths(?:$|\W)|cn_(?:quote|search|candles|limit_up|dragon_tiger|fundamentals|news|screen)/i.test(draft),'策略不能使用同花顺行情');
  if(typeof draft==='string')ensure(!/binance|币安/i.test(draft),'策略不能使用币安行情');
  if(draft&&typeof draft==='object')for(const [k,v] of Object.entries(draft)){
    assertStrategySource(k);assertStrategySource(v);
  }
}
export class Budget {
  private history:{at:number,cost:number}[]=[];
  private until=0;
  constructor(readonly limit:number,readonly windowMs=60000){}
  take(cost:number){
    const now=Date.now();
    this.history=this.history.filter(h=>h.at>now-this.windowMs);
    ensure(now>=this.until&&this.history.reduce((s,h)=>s+h.cost,0)+cost<=this.limit,'公开行情限流，请稍后重试');
    this.history.push({cost,at:now});
  }
  wait(ms:number){this.until=Math.max(this.until,Date.now()+ms)}
}
export type Transport=typeof fetch;
export async function json(response:Response){
  ensure(response.ok&&!response.redirected,'公开行情返回错误 '+response.status);
  const reader=response.body?.getReader();ensure(reader);
  const chunks:Buffer[]=[];
  for(let bytes=0;;){
    const {value,done}=await reader.read();if(done)break;
    if((bytes+=value.length)>8*1024*1024){await reader.cancel();throw Error('行情响应过大')}
    chunks.push(Buffer.from(value));
  }
  try{return JSON.parse(Buffer.concat(chunks).toString())}catch{throw Error('行情格式异常')}
}
export class Cache {
  private readonly saved=new Map<string,{until:number,value:any}>();
  private readonly pending=new Map<string,{ac:AbortController,count:number,promise:Promise<any>}>();
  async get(key:string,ttl:number,signal:AbortSignal,load:(s:AbortSignal)=>Promise<any>){
    signal.throwIfAborted();
    const hit=this.saved.get(key);if(hit&&hit.until>Date.now())return hit.value;
    let job=this.pending.get(key);
    if(!job||job.ac.signal.aborted){
      const ac=new AbortController();
      job={ac,count:0,promise:Promise.resolve().then(()=>load(ac.signal)).then(value=>{
        ac.signal.throwIfAborted();
        if(this.saved.size>=256)this.saved.delete(this.saved.keys().next().value!);
        this.saved.set(key,{until:Date.now()+ttl,value});return value;
      }).finally(()=>{if(this.pending.get(key)?.ac===ac)this.pending.delete(key)})};
      this.pending.set(key,job);
    }
    job.count++;
    let stop!:()=>void;
    const canceled=new Promise<never>((_,reject)=>{
      stop=()=>reject(Error('已取消'));signal.addEventListener('abort',stop,{once:true});
    });
    try{return await Promise.race([job.promise,canceled])}
    finally{signal.removeEventListener('abort',stop);if(!--job.count)job.ac.abort()}
  }
}
