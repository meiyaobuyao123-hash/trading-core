function pause(ms:number,signal:AbortSignal){
  signal.throwIfAborted();
  return new Promise<void>((resolve,reject)=>{
    function cancel(){clearTimeout(timer);reject(signal.reason)}
    const timer=setTimeout(()=>{signal.removeEventListener('abort',cancel);resolve()},ms);
    signal.addEventListener('abort',cancel,{once:true});
  });
}
export const host='https://fuyao.aicubes.cn';
export const paths={
  "list": "/api/meta/tickers/list",
  "search": "/api/meta/tickers/search",
  "calendar": "/api/a-share/calendar/trading-days",
  "stock": "/api/a-share/prices/snapshot",
  "daily": "/api/a-share/prices/historical",
  "index": "/api/a-share-index/prices/snapshot",
  "indexDaily": "/api/a-share-index/prices/historical",
  "etf": "/api/fund/market/snapshot",
  "etfDaily": "/api/fund/market/historical",
  "up": "/api/a-share/special-data/limit-up-pool",
  "down": "/api/a-share/special-data/limit-down-pool",
  "break": "/api/a-share/special-data/limit-break-pool",
  "ladder": "/api/a-share/special-data/limit-up-ladder",
  "stats": "/api/a-share/special-data/limit-up-statistics",
  "board": "/api/a-share/special-data/dragon-tiger-list",
  "org": "/api/a-share/special-data/dragon-tiger-stock-institution",
  "values": "/api/a-share/valuations/snapshot",
  "indicators": "/api/a-share/financials/indicators",
  "income": "/api/a-share/financials/income-statements-batch",
  "flash": "/api/news/flash/list",
  "notice": "/api/news/notice/list",
  "noticeDetail": "/api/news/notice/detail",
  "news": "/api/news/stock/timeline-list",
  "anomaly": "/api/news/anomaly/analysis"
} as const;
export type Route=keyof typeof paths;
export type Params=Record<string, string|number>;
const pool='date_ms page size sort_field sort_dir', daily='thscode interval start end';
const params:Record<Route,string>={
  list:'asset_type limit offset',search:'q asset_type limit',calendar:'',
  stock:'thscodes|limit offset',daily:daily+' adjust',index:'thscodes',indexDaily:daily,etf:'thscode',etfDaily:daily,
  up:pool,down:pool,break:pool,ladder:'',stats:'date',board:'board_type date',org:'thscode date range_days',
  values:'thscodes',indicators:'thscode report',income:'thscodes period limit',flash:'tag_id seq',
  notice:'thscode ctime limit classify',noticeDetail:'seq',news:'thscode offset size',anomaly:'begin_date end_date thscode'
};
export const missing='还没录入同花顺 Key。请到“设置 → 数据源”录入';
export const bad='同花顺 Key 无效，请到“设置 → 数据源”更换';
export const dailyLimit='同花顺今天的额度用完了，北京时间明天 0 点后再查';
export const offline='暂时连不上同花顺';
export class Fault extends Error {
  constructor(message:string,readonly code=0,readonly requestId=''){super(message)}
}
export function guard(x:unknown,reason='同花顺数据格式异常'):asserts x{if(!x)throw new Fault(reason)}
export const noticeSeq=/^(?!\.{1,2}$)[A-Za-z0-9._~+=-]{1,128}$/;
export function check(url:URL,method:string):Route{
  const r=(Object.keys(paths) as Route[]).find(k=>paths[k]===url.pathname);
  guard(method==='GET'&&url.origin===host&&!url.username&&!url.password&&!url.hash&&r,'同花顺地址或方法不允许');
  const all=url.searchParams, keys=[...all.keys()];
  guard(keys.length===new Set(keys).size&&params[r].split('|').some(g=>keys.every(k=>k&&g.split(' ').includes(k))),'同花顺参数不允许');
  const patterns:Record<string,RegExp>={
    seq:r==='noticeDetail'?noticeSeq:/^\d{1,22}$/,offset:r==='news'?/^first$/:/^\d{1,6}$/,
    thscode:r==='etf'?codes:code, thscodes:codes, interval:/^1d$/,adjust:/^forward$/,report:/^\d{4}-[1-4]$/,
    period:/^(annual|quarterly)$/,board_type:/^(all|org|hot_money)$/,tag_id:/^(21103|34843|21111)$/,
    asset_type:/^(a-share|a-share-index|fund-etf)(,(a-share|a-share-index|fund-etf)){0,2}$/,
    q:/^[\p{L}\p{N} .＊*_-]{1,48}$/u,sort_field:/^(last_price|continue_day_cnt|seal_money|limit_up_time)$/,
    sort_dir:/^(asc|desc)$/,classify:/^all$/,range_days:/^(1|3)$/,date:ymd,begin_date:ymd,end_date:ymd
  };
  for(const [k,v] of all){
    guard((patterns[k]??/^\d{1,22}$/).test(v),'同花顺参数值不允许');
    if(k==='limit'||k==='size')guard(+v>=1&&+v<=(r==='list'?10000:200));
    if(k==='thscodes'||k==='thscode')guard(v.split(',').length<=(r==='values'?100:10));
  }
  if(r==='anomaly'){
    const diff=Date.parse(all.get('end_date')||'')-Date.parse(all.get('begin_date')||'');
    guard(diff>=0&&diff<=172800000);
  }
  return r;
}
export const code=/^\d{6}\.(SH|SZ|BJ)$/;
const codes=/^\d{6}\.(SH|SZ|BJ)(,\d{6}\.(SH|SZ|BJ))*$/;
const ymd=/^\d{4}-\d\d-\d\d$/;
export const dateBJ=(ms:number)=>new Date(ms+28800000).toISOString().slice(0,10);
export const iso=(ms:unknown)=>ms!=null&&Number.isFinite(+ms)&&+ms>0&&+ms<8640000000000000-28800000?new Date(+ms+28800000).toISOString().slice(0,19)+'+08:00':null;
export const start=(date:string)=>Date.parse(date+'T00:00:00+08:00');
const errors:Record<number,string>={2001:bad,2003:bad,2004:'这个 Key 没有这项数据的权限',3001:'没找到这个代码，或它不支持这项数据',3004:'没找到这个代码，或它不支持这项数据',3002:'数据还没准备好，稍后再查'};
export type Row=Record<string,any>;
export type Reply={data:Row,requestId:string,fetchedAt:number};
type Fetcher=(url:URL,init:RequestInit)=>Promise<Response>;
export class Limits {
  private times:number[]=[];
  blockedDay='';
  constructor(readonly onBlock:(day:string)=>void=()=>{}){}
  block(){
    this.blockedDay=dateBJ(Date.now());
    this.onBlock(this.blockedDay);
  }
  async take(signal:AbortSignal){
    for(;;){
      signal.throwIfAborted();
      const now=Date.now();
      if(this.blockedDay===dateBJ(now))throw new Fault(dailyLimit,4001);
      this.times=this.times.filter(t=>now-t<1000);
      if(this.times.length<3){this.times.push(now);return}
      await pause(Math.max(1,this.times[0]+1000-now),signal);
    }
  }
}
export class ThsHTTP {
  private inflight=new Map<string,{cancel:AbortController,count:number,work:Promise<Reply>}>();
  private cache=new Map<string,{until:number,value:Reply}>();
  constructor(private key:string,private limits=new Limits(),private http:Fetcher=fetch){}
  async get(route:Route,args:Params,signal:AbortSignal,ttl=0,refresh=false):Promise<Reply>{
    guard(this.key,missing);
    const url=new URL(paths[route],host);
    for(const [k,v] of Object.entries(args))url.searchParams.set(k,String(v));
    check(url,'GET');
    const old=this.cache.get(url.href);
    if(this.limits.blockedDay===dateBJ(Date.now()))throw new Fault(dailyLimit,4001);
    // A snapshot can contain a listing added since the last directory fetch.
    // Ignore the completed cache only. Concurrent refreshes share the same GET.
    if(!refresh&&old&&old.until>Date.now())return old.value;
    signal.throwIfAborted();
    if(!ttl)return this.request(url,signal,0);
    // Multiplex identical, cacheable GETs. Cancelling one caller never cancels its peers.
    const key=url.href;
    let shared=this.inflight.get(key);
    if(!shared){
      const cancel=new AbortController();
      const work=this.request(url,cancel.signal,ttl).finally(()=>{
        if(this.inflight.get(key)?.work===work)this.inflight.delete(key);
      });
      shared={cancel,count:0,work};this.inflight.set(key,shared);
    }
    shared.count++;
    let onAbort:()=>void;
    const interrupt=new Promise<never>((_,reject)=>{
      onAbort=()=>reject(signal.reason);signal.addEventListener('abort',onAbort,{once:true});
    });
    try{return await Promise.race([shared.work,interrupt])}
    finally{
      signal.removeEventListener('abort',onAbort!);
      if(--shared.count===0&&this.inflight.get(key)===shared){
        this.inflight.delete(key);shared.cancel.abort();
      }
    }
  }
  private async request(url:URL,signal:AbortSignal,ttl:number):Promise<Reply>{
    let retries=0,rate=0;
    for(;;){
      await this.limits.take(signal);
      try{
        const resp=await this.http(url,{method:'GET',redirect:'manual',headers:{'X-api-key':this.key},signal:AbortSignal.any([signal,AbortSignal.timeout(12000)])});
        if(resp.redirected||resp.status>=300&&resp.status<400)throw new Fault('同花顺拒绝跳转');
        if(!resp.ok&&resp.status<500&&resp.status!==429&&!resp.headers.get('content-type')?.includes('json'))throw new Fault(offline);
        const body:Row=await resp.json();
        guard(body&&Number.isInteger(body.code));
        const c=body.code,id=typeof body.request_id==='string'&&/^[\w-]{1,72}$/.test(body.request_id)&&!body.request_id.includes(this.key)?body.request_id:'';
        if(c===4001&&/daily_limited/.test(body.message)){
          this.limits.block();
          throw new Fault(dailyLimit,c,id);
        }
        if(c===4001&&/rate_limited/.test(body.message)&&!rate++){
          await pause(1000,signal);continue;
        }
        if(c>=5000&&c<6000&&retries<2)throw Error();
        if(c||!resp.ok)throw new Fault(errors[c]??(c===4001?'同花顺请求过快，稍后再查':offline),c,id);
        guard(body.data&&typeof body.data==='object'&&!JSON.stringify(body.data).includes(this.key));
        const value={data:body.data,requestId:id,fetchedAt:Date.now()};
        if(ttl>0){
          if(this.cache.size>=256)this.cache.delete(this.cache.keys().next().value!);
          this.cache.set(url.href,{value,until:value.fetchedAt+ttl});
        }
        return value;
      }catch(e){
        if(e instanceof Fault)throw e;
        if(signal.aborted||retries++>=2)throw new Fault(offline);
        await pause(250*retries,signal);
      }
    }
  }
}
