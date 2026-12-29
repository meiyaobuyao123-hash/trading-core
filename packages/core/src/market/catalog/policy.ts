// Only public market endpoints. Never accept a URL, headers, or fetch options over IPC.
export const roots={
 usdm:'https://fapi.binance.com/fapi/v1/',spot:'https://data-api.binance.vision/api/v3/',
 coin:'https://dapi.binance.com/dapi/v1/',options:'https://eapi.binance.com/eapi/v1/',
 alpha:'https://www.binance.com/bapi/defi/v1/public/alpha-trade/'
} as const;
export type Venue=keyof typeof roots;
export type Params=Record<string,string|number>;
const routes: Record<Venue,Record<string,string>>={
 usdm:{exchangeInfo:'',fundingInfo:'',tradingSchedule:'','ticker/24hr':'symbol?',premiumIndex:'symbol?',openInterest:'symbol',klines:'symbol interval limit startTime? endTime?',depth:'symbol limit',fundingRate:'symbol startTime? endTime? limit'},
 coin:{exchangeInfo:'',fundingInfo:'','ticker/24hr':'symbol?',premiumIndex:'symbol?',openInterest:'symbol',klines:'symbol interval limit startTime? endTime?',depth:'symbol limit',fundingRate:'symbol startTime? endTime? limit'},
 spot:{exchangeInfo:'symbolStatus? showPermissionSets permissions?','ticker/24hr':'symbol?','ticker/price':'symbol?',klines:'symbol interval limit startTime? endTime?',depth:'symbol limit'},
 options:{exchangeInfo:'',ticker:'symbol?',mark:'symbol?',index:'underlying',openInterest:'underlyingAsset expiration'},
 alpha:{'get-exchange-info':'',tokens:'',ticker:'symbol',klines:'symbol interval limit',fullDepth:'symbol limit','agg-trades':'symbol limit'}
};
const stats:Partial<Record<Venue,Record<string,string>>>={
 usdm:{openInterestHist:'symbol period limit',globalLongShortAccountRatio:'symbol period limit',takerlongshortRatio:'symbol period limit',basis:'pair contractType period limit'},
 coin:{openInterestHist:'pair period limit',globalLongShortAccountRatio:'pair period limit',takerBuySellVol:'pair contractType period limit',basis:'pair contractType period limit'}
};
export function check(ok:unknown,msg='未授权的币安公开请求'):asserts ok{if(!ok)throw Error(msg)}
export function request(venue:Venue,path:string,p:Params,known:ReadonlySet<string>,options:Record<string,unknown>={}){
 check(Object.hasOwn(roots,venue)&&typeof path==='string'&&p&&Object.getPrototypeOf(p)===Object.prototype&&
  Object.keys(options).length===0&&Object.getPrototypeOf(options)===Object.prototype);
 const stat=Object.hasOwn(stats[venue]??{},path),table=stat?stats[venue]!:routes[venue];
 check(Object.hasOwn(table,path));
 // 仅元数据的单品种查询。与原有全量参数互斥，仍须通过现有登记表和字符校验。
 const one=venue==='spot'&&path==='exchangeInfo'&&Object.hasOwn(p,'symbol');
 const fields=one?['symbol']:table[path].split(' ').filter(Boolean);
 check(fields.every(k=>k.endsWith('?')||Object.hasOwn(p,k)));
 for(const [key,value] of Object.entries(p)){
  check(fields.includes(key)||fields.includes(key+'?'));
  switch(key){
   case 'symbol':case 'pair':case 'underlyingAsset':case 'underlying':
    check(typeof value==='string'&&/^[\p{L}\p{M}\p{N}_-]{1,80}$/u.test(value)&&known.has(value),'品种未登记');break;
   case 'interval':check(typeof value==='string'&&['1m','5m','15m','1h','4h','1d'].includes(value));break;
   case 'period':check(typeof value==='string'&&['5m','15m','1h','4h','1d'].includes(value));break;
   case 'expiration':check(typeof value==='string'&&/^\d{6}$/.test(value)&&known.has(p.underlyingAsset+'-'+value));break;
   case 'limit':check(typeof value==='number'&&Number.isSafeInteger(value)&&value>0&&
     (stat?value<=48:path==='klines'?value<=499:path==='fundingRate'?value<=200:[5,10,20,50,100,500].includes(value)));break;
   case 'endTime':case 'startTime':check(typeof value==='number'&&Number.isSafeInteger(value)&&value>0);break;
   case 'symbolStatus':check(value==='TRADING');break;
   case 'permissions':check(value==='TRD_GRP_261'&&!p.symbolStatus);break;
   case 'showPermissionSets':check(value==='false'&&(!!p.symbolStatus||!!p.permissions));break;
   case 'contractType':check(value==='PERPETUAL');break;
   default:throw Error('参数未授权');
  }
 }
 check(!(p.startTime&&p.endTime)||Number(p.startTime)<Number(p.endTime));
 let url=new URL(path,roots[venue]);
 if(stat)url.pathname='/futures/data/'+path;
 if(path==='tokens')url.pathname='/bapi/defi/v1/public/wallet-direct/buw/wallet/cex/alpha/all/token/list';
 for(const [k,v] of Object.entries(p))url.searchParams.set(k,String(v));
 return {url,stat,method:'GET' as const,redirect:'error' as const}
}
