import type { ConnectionInput, Credential, Permission, Snapshot, View } from '../src/types.js';
export const spot: ConnectionInput = { venue:'binance', environment:'test', kind:'spot', alias:'合成测试账户' };
export const usdm: ConnectionInput = {...spot,kind:'usdm'};
export const okx: ConnectionInput = {venue:'okx', environment:'test',kind:'trading',region:'global',alias:'OKX合成账户'};
export const hl: ConnectionInput = {venue:'hyperliquid',environment:'test',kind:'perpetual',alias:'观察测试',address:'0x0000000000000000000000000000000000000000'};
export const synthetic: Credential = {apiKey:'SYNTHETIC_NOT_A_REAL_KEY',secret:'SYNTHETIC_NOT_A_REAL_SECRET',passphrase:'SYNTHETIC_PASSPHRASE'};
export const restrictions = {enableReading:true, enableWithdrawals:false, enableInternalTransfer:false, permitsUniversalTransfer:false, enableMargin:false,enableFutures:false,enableVanillaOptions:false,enableSpotAndMarginTrading:false,enablePortfolioMarginTrading:false,enableFixApiTrade:false,enableFixReadOnly:false,ipRestrict:false,createTime:1};
export const perm: Permission = {source:'binance_test_unverified',verified:false,withdraw:'unknown',checkedAt:Date.now()};
export const blank = (): View => ({connections:[],snapshots:[],settings:{appearance:'system'}});
export const snap = (id='synthetic'): Snapshot => ({connectionId:id,accountIdentity:'account-a',balances:[],positions:[],orders:[],quoteTotals:[],estimate:{valueUsdt:null,excluded:[],pricedAssets:0,sources:[],at:Date.now()},fetchedAt:Date.now(),partial:false,warnings:[]});
export const market = {symbols:[{symbol:'BTCUSDT',baseAsset:'BTC',quoteAsset:'USDT'}]};
export const swap = {data:[{instId:'BTC-USDT-SWAP',ctType:'linear',ctVal:'0.01',ctValCcy:'BTC',ctMult:'1'}]};
export const fixture = (url:string, init?:RequestInit): unknown => {
 const u=new URL(url),p=u.pathname;
 if(p==='/api/v3/time'||p==='/fapi/v1/time')return {serverTime:Date.now()};
 if(p==='/api/v5/public/time')return {code:'0',data:[{ts:String(Date.now())}]};
 if(p==='/sapi/v1/account/apiRestrictions')return restrictions;
 if(p==='/api/v3/account')return {uid:'synthetic-account',balances:[{asset:'BTC',free:'1',locked:'0.1'},{asset:'USDT',free:'100',locked:'0'}]};
 if(p==='/fapi/v3/account')return {assets:[{asset:'USDT',walletBalance:'100',availableBalance:'60',unrealizedProfit:'5',marginBalance:'105'}]};
 if(p.endsWith('positionRisk'))return [{symbol:'BTCUSDT',positionSide:'BOTH',positionAmt:'-0.1',entryPrice:'60000',markPrice:'59000',unRealizedProfit:'100',liquidationPrice:'90000',leverage:'2',marginType:'cross'}];
 if(p.endsWith('/openOrders'))return [{orderId:'12345678901234567890',symbol:'BTCUSDT',side:'BUY',type:'LIMIT',price:'60000',origQty:'1',executedQty:'0.4',status:'PARTIALLY_FILLED',time:1}];
 if(p.endsWith('/exchangeInfo'))return {...market,rateLimits:[{rateLimitType:'REQUEST_WEIGHT',interval:'MINUTE',limit:6000}]};
 if(p.endsWith('/ticker/price'))return [{symbol:'BTCUSDT',price:'60000'}];
 if(p.endsWith('/account/config'))return {code:'0',data:[{uid:'synthetic-okx-account',perm:'read_only'}]};
 if(p.endsWith('/account/balance'))return {code:'0',data:[{totalEq:'105',details:[{ccy:'USDT',eq:'105',cashBal:'100',availBal:'50',frozenBal:'5',liab:'0'}]}]};
 if(p.endsWith('/public/instruments'))return swap;
 if(p.endsWith('/account/positions'))return {code:'0',data:[{instType:'SWAP',instId:'BTC-USDT-SWAP',pos:'2',posSide:'long',avgPx:'60000',markPx:'60100',upl:'2',liqPx:'30000',lever:'2',mgnMode:'cross'}]};
 if(p.endsWith('/orders-pending'))return {code:'0',data:[{instType:'SPOT',ordId:'1',instId:'BTC-USDT',side:'buy',ordType:'limit',px:'60000',sz:'1',accFillSz:'0.1',state:'partially_filled',cTime:'1'}]};
 if(p.endsWith('/market/tickers'))return {code:'0',data:[{instId:'BTC-USDT',last:'60000',ts:String(Date.now())}]};
 if(p==='/info'){
  const type=JSON.parse(String(init?.body)).type;
  if(type==='userAbstraction')return 'default';
  if(type==='clearinghouseState')return {marginSummary:{accountValue:'125'},withdrawable:'100',assetPositions:[{position:{coin:'BTC',szi:'0.1',entryPx:'60000',unrealizedPnl:'5',liquidationPx:null,leverage:{type:'cross',value:2}}}]};
  if(type==='frontendOpenOrders')return [{coin:'BTC',oid:'1',side:'B',orderType:'Limit',limitPx:'60000',origSz:'1',sz:'0.5',timestamp:1}];
  if(type==='spotMeta')return {tokens:[{index:0,name:'USDC'},{index:1,name:'USDT'}],universe:[{name:'@1',tokens:[1,0]}]};
  if(type==='allMids')return {'@1':'1.001'};
 }
 throw new Error('Unrecognized synthetic route');
};
