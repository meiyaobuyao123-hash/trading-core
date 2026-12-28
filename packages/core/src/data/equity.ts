import {security} from './securities.js';
import {json,Budget,shape,Cache,type Transport} from '../market/common.js';
import {ensure,num,rawPrice} from '../market/metrics.js';

type Area='equity'|'equity-hk';
type Endpoint='exchangeInfo'|'tokenized-assets'|'quote';
const host='https://api.binance.com';
export function endpoint(area:Area,operation:Endpoint,symbol?:string){
 ensure(['equity','equity-hk'].includes(area)&&['exchangeInfo','tokenized-assets','quote'].includes(operation),'地址未授权');
 const u=new URL('/sapi/v1/'+area+'/market/'+operation,host);
 if(operation==='quote'){
  ensure(typeof symbol==='string'&& (area==='equity'?/^[A-Z][A-Z0-9-]{0,12}$/:/^\d{5}$/).test(symbol),'证券代码无效');
  u.searchParams.set('symbol',symbol)
 }else ensure(symbol===undefined,'不支持附加参数');
 ensure(u.origin===host,'地址未授权');return u
}
export class Equity {
 private cache=new Cache();
 private budget=new Budget(60);
 private blocked=false;
 constructor(private get:()=>Promise<string|undefined>,private send:Transport=fetch){}
 clear(){this.cache=new Cache()}
 private async call(area:Area,op:Endpoint,code?:string,candidate?:string){
   const url=endpoint(area,op,code);
   ensure(!this.blocked,'币安股票报价已停止');
   const access=candidate??await this.get();
   ensure(access,'请在客户端连接币安股票报价');
   this.budget.take(1);
   const res=await this.send(url,{method:'GET',credentials:'omit',redirect:'error',headers:{'X-MBX-APIKEY':access},signal:AbortSignal.timeout(4500)})
     .catch(()=>{throw Error('币安股票报价连接失败')});
   if([418,403,451].includes(res.status))this.blocked=true;
   if(res.status===429)this.budget.wait(Math.max(60,Number(res.headers.get('retry-after'))||60)*1000);
   ensure(res.ok&&!res.redirected&&(!res.url||res.url===url.href),'币安股票报价不可用，请检查授权');
   return json(res)
 }
 async verify(candidate:string){
   const info=await this.call('equity','exchangeInfo',undefined,candidate);
   return Array.isArray(info.symbols)&&info.symbols.length>0
 }
 private async list(area:Area,op:Exclude<Endpoint,'quote'>){
   return this.cache.get(area+op,3600000,AbortSignal.timeout(6000),()=>this.call(area,op))
 }
 async mapping(area:Area){
   const items=await this.list(area,'tokenized-assets');
   ensure(Array.isArray(items));
   return items.flatMap(t=>{
      if(!/^[A-Z0-9]{1,24}$/.test(t.assetCode)||typeof t.underlyingEquitySymbol!=='string')return [];
      const symbol=security((area==='equity'?'US.':'HK.')+t.underlyingEquitySymbol).code;
      return [{base:t.assetCode,underlying:symbol,region:area==='equity'?'us':'hk',
        multiplier:t.multiplierValid===true&&num(t.multiplier).gt(0)?String(t.multiplier):null}]
   })
 }
 async quote(a:any){
   shape(a,['source','codes']);
   ensure(a.source==='binance'&&Array.isArray(a.codes)&&a.codes.length>=1&&a.codes.length<=10,'证券查询参数无效');
   const items=[];
   for(const code of a.codes){
     const {market,code:symbol}=security(code);
     const region=market===1?'equity-hk':'equity';
     const meta=await this.list(region,'exchangeInfo');
     ensure(meta.symbols?.some((s:any)=>s.symbol===symbol),'未查到该证券');
     const t=await this.call(region,'quote',symbol);
     ensure(t.symbol===symbol&&num(t.askPrice).gte(t.bidPrice),'报价异常');
     items.push({code,bidPrice:rawPrice(t.bidPrice),askPrice:rawPrice(t.askPrice),quote:market===1?'HKD':'USD',fetchedAt:new Date().toISOString()})
   }
   return {source:'binance',market:'equity',items,asOf:null,stale:false,note:'仅买一和卖一，接口未提供交易时间，时间为查询时间'}
 }
}
