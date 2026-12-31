import {check,type Venue} from './policy.js';
import {codes,regions,type Region} from './session.js';
import seed from './spot-index.json' with {type:'json'};
import stocksJSON from './stocks.json' with {type:'json'};
import type {Wire} from './wire.js';
export type Market='perp'|'spot'|'delivery'|'coin_m'|'alpha'|'options';
export type Kind='stock'|'commodity'|'crypto'|'fx'|'other'|'premarket';
export interface Pair {
 paper?:{step:string;minimum:string;size:number};
 venue:Venue;symbol:string;base:string;quote:string;market:Market;kind:Kind;region:Region|null;status:string;
 underlying:string|null;unitMultiplier:number;onboard:string|null;underlyingConfirmed?:boolean;multiplier?:number|null;
 contractSize?:number;expiry?:string;pair?:string;strike?:string;side?:string;name?:string;unknownType?:string
}
export interface Sheet {rows:Pair[];asOf:number;warning?:string;venue:Venue}
export type Store={read:(v:Venue)=>Sheet|undefined,write:(v:Venue,d:Sheet)=>void}
const stocks=new Map<string,{underlying:string|null;region:Region|null}>(Object.entries(stocksJSON.stocks).map(([k,s])=>[k,{underlying:s.underlying,region:regions.find(x=>x===s.region)??null}] as const));
export function label(v:unknown):string{
 check(typeof v==='string'&&/^[\p{L}\p{M}\p{N}_.-]{1,80}$/u.test(v),'品种名称无效');return v
}
function instant(t:unknown){check(Number.isSafeInteger(t)&&Number(t)>0,'品种时间异常');return new Date(Number(t)).toISOString()}
export function build(venue:Venue,data:any,group:string[]=[],names=new Map<string,string>(),asOf=Date.now()):Sheet {
 const list=data?.symbols??data?.optionSymbols;
 check(Array.isArray(list)&&list.length,'品种表为空');
 const tags=new Set(group);
 const warning=venue==='spot'&&!group.some(t=>stocks.has(t))?'权限组未匹配已知 bStocks，已改用随包名单':undefined;
 if(warning)tags.clear();
 const rows:Pair[]=list.map((s:any)=>{
  const symbol=label(s.symbol),isOption=venue==='options',base=label(isOption?symbol.split('-')[0]:s.baseAsset);
  const p:Pair={venue,symbol,base,quote:label(s.quoteAsset),market:'perp',kind:'crypto',region:null,
    status:label(s.contractStatus??s.status),underlying:base,unitMultiplier:1,onboard:s.onboardDate?instant(s.onboardDate):null};
  if((venue==='spot'||venue==='usdm'&&s.contractType==='PERPETUAL'&&s.marginAsset==='USDT')&&Array.isArray(s.filters)&&p.quote==='USDT'){
    const filter=(name:string)=>s.filters.find((x:any)=>x.filterType===name)
    const grid=filter('PRICE_FILTER')?.tickSize,lot=filter('LOT_SIZE')?.stepSize
    const min=filter('NOTIONAL')?.minNotional??filter('MIN_NOTIONAL')?.notional??filter('MIN_NOTIONAL')?.minNotional
    const size=-Math.log10(Number(lot))
    if(Number.isInteger(size)&&size>=0&&size<=12&&Number(grid)>0&&Number(min)>0)
      p.paper={step:String(grid),minimum:String(min),size}
  }
  if(venue==='spot'){
    p.market='spot';
    const stock=stocks.get(base);
    if(stock||tags.has(base)){
      p.kind='stock';p.region=stock?.region??null;p.underlying=stock?.underlying??null;p.multiplier=null;
      p.underlyingConfirmed=Boolean(tags.has(base)&&stock?.underlying&&stock.region)
    }
    return p
  }
  if(venue==='alpha'){
    p.market='alpha';p.name=names.get(base);return p
  }
  const type=label(s.underlyingType);
  if(type==='COIN'||(isOption&&type==='CRYPTO')){
    const prefixed=base.match(/^(1000000|1000)([A-Z][A-Z0-9]*)$/);
    if(prefixed){p.unitMultiplier=Number(prefixed[1]);p.underlying=prefixed[2]}
  }else if(type==='PREMARKET')p.kind='premarket';
  else{
   p.region=regions.find(r=>codes[r]===type)??null;
   p.kind=p.region==='commodity'||p.region==='fx'?p.region:p.region?'stock':'other';
   if(!p.region)p.unknownType=type;
  }
  if(isOption){
    p.market='options';p.expiry=instant(s.expiryDate);p.pair=label(s.underlying);
    check(Number(s.strikePrice)>0&&['CALL','PUT'].includes(s.side),'期权字段无效');
    p.strike=String(s.strikePrice);p.side=s.side;
  }else{
    const ct=label(s.contractType);
    p.pair=label(s.pair??symbol);
    if(venue==='coin'||s.contractSize!=null){check(Number(s.contractSize)>0,'缺少合约面值');p.contractSize=Number(s.contractSize)}
    if(ct.endsWith('QUARTER')||ct.endsWith('MONTH')){p.market='delivery';p.expiry=instant(s.deliveryDate)}
    else if(venue==='coin')p.market='coin_m';
    if(!['PERPETUAL','TRADIFI_PERPETUAL'].includes(ct)&&p.market!=='delivery'){p.kind='other';p.unknownType=ct}
  }
  return p
 });
 check(new Set(rows.map(s=>s.symbol)).size===rows.length,'品种表重复');
 return {venue,asOf,rows,warning}
}
export function identify(p:Pair){return [p.venue,p.market,p.symbol,p.kind,p.underlying,p.expiry,p.unitMultiplier,p.region].join(':')}
export function change(p:Pair,rows:Pair[]){
 const same=rows.find(n=>n.symbol===p.symbol);
 if(!same)return '品种下线或改名';
 if(/SETTL|DELIVER|DELIST|EXPIR/.test(same.status))return '合约结算或品种下线';
 if(identify(same)!==identify(p))return '品种更名、换类或结算';
 return same.status==='TRADING'?null:'已暂停'
}
export function known(rows:Pair[]){
 const set=new Set<string>();
 for(const p of rows){
   set.add(p.symbol);if(p.pair)set.add(p.pair);
   if(p.market==='options'){set.add(p.base);set.add(p.symbol.split('-').slice(0,2).join('-'))}
 }
 return set
}
export function choose(rows:Pair[],query:string,market:Market){
 const code=label(query).toUpperCase();
 const score=(p:Pair)=>p.symbol===code?0:p.quote==='USDT'?1:p.quote==='USDC'?2:3;
 const found=rows.filter(s=>s.market===market&&(s.symbol===code||s.base===code||s.underlying===code||s.name?.toUpperCase()===code))
 .sort((a,b)=>score(a)-score(b)||String(a.expiry).localeCompare(String(b.expiry)));
 const p=found.find(n=>n.status==='TRADING')??found[0];check(p,'币安未找到对应品种');
 check(p.status==='TRADING','该品种暂停或已结束交易');
 if(p.market==='delivery'&&p.symbol!==code&&found.length>1)throw Error('请选择具体到期合约 symbol');
 return p
}
export const marketVenues:Record<Market,Venue[]>={perp:['usdm'],spot:['spot'],alpha:['alpha'],coin_m:['coin'],options:['options'],delivery:['usdm','coin']};
const HOUR=3600000;
const boot=Object.entries(seed).map(([symbol,[base,quote,member]])=>({symbol,base:String(base),quote:String(quote),member:Boolean(member)}));
function fallback(old:Sheet){
 return {...old,stale:true,warning:'本机品种表过期，上次成功时间 '+new Date(old.asOf).toISOString()}
}
export class Catalog {
 private state=new Map<Venue,Sheet>();
 private pending=new Map<Venue,Promise<Sheet>>();
 private failed=new Map<Venue,number>();
 constructor(private readonly wire:Wire,private readonly store?:Store){}
 cached(v:Venue){return this.state.get(v)??this.store?.read(v)}
 // 只将内置清单和当前进程从交易所核准的代码用于请求。硬盘表仅用于过期提示和搜索。
 async spot(input:string,s:AbortSignal,watch=false):Promise<Pair|undefined>{
  const name=label(input).toUpperCase();
  const current=this.state.get('spot');
  const choices=current?current.rows.map(p=>({symbol:p.symbol,base:p.base,quote:p.quote,member:p.kind==='stock'})):boot;
  const found=choices.find(x=>x.symbol===name)??choices.find(x=>x.base===name&&x.quote==='USDT')??
   choices.find(x=>x.base===name)??choices.find(x=>x.member&&stocks.get(x.base)?.underlying===name);
  if(!found)return;
  const {symbol,base,quote}=found;
  const data=await this.wire.get('spot','exchangeInfo',{symbol},new Set(choices.map(x=>x.symbol)),s,watch);
  check(Array.isArray(data?.symbols)&&data.symbols.length===1,'单品种返回不完整');
  const item=data.symbols[0];
  check(item.symbol===symbol&&item.baseAsset===base&&item.quoteAsset===quote,'单品种与登记表不一致');
  const confirmed=Array.isArray(item.permissionSets)&&item.permissionSets.some((a:unknown)=>Array.isArray(a)&&a.includes('TRD_GRP_261'));
  const tags=confirmed?[base]:[];
  const row=build('spot',data,tags).rows[0];
  if(found.member&&row.kind!=='stock'){
   row.kind='stock';row.underlying=null;row.multiplier=null;row.underlyingConfirmed=false
  }
  // 后台更新不继承单次工具的短超时，失败时保留原表。
  void this.get('spot',AbortSignal.timeout(60000),watch).catch(()=>{});
  return row
 }
 async get(v:Venue,signal:AbortSignal,watch=false){
  signal.throwIfAborted();
  const old=this.cached(v);
  if(old&&old.asOf<=Date.now()&&Date.now()-old.asOf<HOUR&&this.state.has(v))return {...old,stale:false};
  if(old&&(this.failed.get(v)??0)>Date.now())return fallback(old);
  let pending=this.pending.get(v);
  if(!pending){
   pending=this.refresh(v,v==='spot'?AbortSignal.timeout(60000):signal,watch)
    .then(x=>{this.failed.delete(v);return x},e=>{this.failed.set(v,Date.now()+15000);throw e})
    .finally(()=>this.pending.delete(v));this.pending.set(v,pending)
  }
  if(old&&v==='spot'){void pending.catch(()=>{});return fallback(old)}
  let abort!:()=>void;
  const canceled=new Promise<never>((_,reject)=>{
   abort=()=>reject(Error('品种表仍在后台更新'));signal.addEventListener('abort',abort,{once:true})
  });
  try{return {...await Promise.race([pending,canceled]),stale:false}}
  catch(e){if(old)return fallback(old);throw e}
  finally{signal.removeEventListener('abort',abort)}
 }
 private async refresh(v:Venue,signal:AbortSignal,watch:boolean){
  const get=(name:string,p:Record<string,string>={})=>this.wire.get(v,name,p,new Set(),signal,watch);
  const [data,group,tokens]=await Promise.all([
    v==='alpha'?get('get-exchange-info'):get('exchangeInfo',v==='spot'?{symbolStatus:'TRADING',showPermissionSets:'false'}:{}),
    v==='spot'?get('exchangeInfo',{permissions:'TRD_GRP_261',showPermissionSets:'false'}).catch(()=>null):null,
    v==='alpha'?get('tokens'):null
  ]);
  const names=new Map<string,string>();
  if(Array.isArray(tokens))for(const t of tokens)if(typeof t.symbol==='string'&&/^[\p{L}\p{M}\p{N}_.-]{1,80}$/u.test(t.symbol))names.set(t.alphaId,t.symbol);
  const sheet=build(v,data,group?.symbols?.map((p:any)=>label(p.baseAsset)),names);
  this.store?.write(v,sheet);this.state.set(v,sheet);return sheet
 }
}
