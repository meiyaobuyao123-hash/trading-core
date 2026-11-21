import {describe,it,expect} from 'vitest';
import {permission,validateInput,TEST_WARNING} from '../src/permissions.js';
import {CoreError,safeError,safeText} from '../src/errors.js';
import {estimateUsdt,decimal,add,sub} from '../src/valuation.js';
import * as p from '../src/parsers.js';
import {spot,usdm,okx,hl,restrictions,fixture,market,swap} from './fixtures.js';
const b=(asset:string,net:string)=>({asset,net,total:net,fetchedAt:1000});
const px=(base:string,quote:string,price:string,at=1000)=>({base,quote,price,at,source:base+'/'+quote});
describe('权限与环境边界',()=>{
 it('只允许四类账户，不接受私钥/URL/环境更新字段',()=>{
  for(const i of [spot,usdm,okx,hl])expect(validateInput(i).kind).toBe(i.kind);
  for(const i of [null,{}, {...spot,venue:'other'}, {...spot,environment:'other'}, {...spot,kind:'margin'}, {...hl,address:'bad'}, {...okx,region:'evil'}, {...hl,privateKey:'synthetic'}, {...spot,url:'https://example.com'}, {...spot,alias:'\n'}, {...spot,alias:'x'.repeat(41)}])expect(()=>validateInput(i)).toThrow();
  expect(validateInput({...okx,region:undefined}).region).toBe('global');
 });
 it('币安测试显式允许未知，实盘缺证据拒绝，提现优先拒绝',()=>{
  expect(TEST_WARNING).toContain('无法校验');
  expect(permission(spot,null)).toMatchObject({verified:false,withdraw:'unknown'});
  const live={...spot,environment:'live'} as const;
  expect(permission(live,restrictions)).toMatchObject({verified:true,withdraw:false});
  expect(()=>permission(live,{...restrictions,enableWithdrawals:true})).toThrow(new CoreError('WITHDRAW_FORBIDDEN'));
  for(const k of ['enableWithdrawals','enableInternalTransfer','enableFutures']){const r={...restrictions};delete (r as any)[k];expect(()=>permission(live,r)).toThrow();}
  expect(()=>permission(live,{...restrictions,newScope:true})).toThrow();
  expect(()=>permission(live,{...restrictions,enableReading:false})).toThrow(new CoreError('READ_MISSING'));
  expect(()=>permission(live,{...restrictions,enableFutures:true})).toThrow(new CoreError('WRITE_FORBIDDEN'));
 });
 it('OKX提现/交易/未知权限拒绝；HL不取得秘密',()=>{
  expect(permission(okx,{data:[{perm:'read_only'}]}).verified).toBe(true);
  for(const perm of ['read_only,withdraw','read_only,trade','read_only,transfer','read_only,new_scope',''])expect(()=>permission(okx,{data:[{perm}]})).toThrow();
  expect(()=>permission(okx,{})).toThrow();expect(permission(hl,{})).toMatchObject({source:'public_only',withdraw:'not_applicable'});
 });
});
describe('精确估算：同所调用作用域、直接/反向/两跳、排除',()=>{
 it('精确小数与净额，无重复加入持仓',()=>{
  expect(add('0.1','0.2')).toBe('0.3');expect(sub('1','0.1')).toBe('0.9');
  expect(estimateUsdt([b('USDT','0.1'),b('BTC','0.2')],[px('BTC','USDT','3')],1000).valueUsdt).toBe('0.7');
  expect(estimateUsdt([b('USDT','-10')],[],1000).valueUsdt).toBe('-10');
  expect(estimateUsdt([b('USDT','0')],[],1000).valueUsdt).toBeNull();
  for(const bad of ['NaN','1e3','Infinity','x',null,'1'.repeat(41)])expect(()=>decimal(bad)).toThrow();
 });
 it('反向/两跳，只允许可信中转，不默认稳定币平价',()=>{
  expect(estimateUsdt([b('USDC','10')],[px('USDT','USDC','2')],1000).valueUsdt).toBe('5');
  expect(estimateUsdt([b('ALT','2')],[px('ALT','BTC','0.1'),px('BTC','USDT','10')],1000).valueUsdt).toBe('2');
  expect(estimateUsdt([b('ALT','2')],[px('ALT','EVIL','1'),px('EVIL','USDT','1')],1000).valueUsdt).toBeNull();
  expect(estimateUsdt([b('USDC','10')],[],1000).excluded[0].asset).toBe('USDC');
  // 两个账户分别估值：不能借用另一交易所/环境的行情。
  const a=estimateUsdt([b('USDC','10')],[],1000),other=estimateUsdt([b('USDC','10')],[px('USDC','USDT','1')],1000);
  expect(a.valueUsdt).toBeNull();expect(other.valueUsdt).toBe('10');
 });
 it('缺失、过期、未来、零负无效价格排除，列明原因与覆盖率',()=>{
  const r=estimateUsdt([b('A','1'),b('B','1'),b('C','1'),b('D','1'),b('USDT','3')],[px('A','USDT','1',1),px('B','USDT','0'),px('C','USDT','-1'),px('D','USDT','bad')],100000);
  expect(r.valueUsdt).toBe('3');expect(r.pricedAssets).toBe(1);expect(r.excluded).toHaveLength(4);
  expect(r.excluded[0].reason).toBe('stale_price');expect(r.excluded[1].reason).toBe('invalid_price');
  expect(estimateUsdt([b('A','1')],[px('A','USDT','1',200000)],1000).valueUsdt).toBeNull();
 });
});
describe('统一资产/持仓/挂单解析',()=>{
 it('币安现货和U本位权益、方向、部分成交',()=>{
  expect(p.binanceBalances(fixture('https://a/api/v3/account'),'spot',1)[0].net).toBe('1.1');
  expect(p.binanceBalances(fixture('https://a/fapi/v3/account'),'usdm',1)[0].net).toBe('105');
  expect(p.binanceBalances({assets:[{asset:'USDT',walletBalance:'10',availableBalance:'8',unrealizedProfit:'1'}]},'usdm',1)[0].net).toBe('11');
  expect(p.binancePositions(fixture('https://a/fapi/v3/positionRisk'))[0]).toMatchObject({side:'short',quantity:'0.1'});
  expect(p.binanceOrders(fixture('https://a/api/v3/openOrders'))[0]).toMatchObject({remaining:'0.6',id:'12345678901234567890'});
  expect(p.binancePrices(market,[{symbol:'BTCUSDT',price:'6'},{symbol:'UNKNOWN',price:'1'}],1)).toHaveLength(1);
  expect(p.binancePositions([{positionAmt:'0'}])).toHaveLength(0);
 });
 it('OKX以eq净权益而非重复totalEq，合约张数换币量',()=>{
  expect(p.okxBalances(fixture('https://a/api/v5/account/balance'),1)[0]).toMatchObject({net:'105',total:'100'});
  expect(p.okxPositions(fixture('https://a/api/v5/account/positions'),swap)[0]).toMatchObject({contracts:'2',quantity:'0.02'});
  expect(p.okxOrders(fixture('https://a/api/v5/trade/orders-pending'))[0].remaining).toBe('0.9');
  expect(p.okxPrices(fixture('https://a/api/v5/market/tickers'),1)).toHaveLength(1);
  expect(()=>p.okxPositions(fixture('https://a/api/v5/account/positions'),{data:[]})).toThrow();
  expect(()=>p.okxBalances({data:[]},1)).toThrow();
 });
 it('HL只永续：不把API钱包当资产地址，过滤spot/HIP3订单',()=>{
  const state=fixture('https://a/info',{body:JSON.stringify({type:'clearinghouseState'})});
  expect(p.hlBalances(state,1)[0].net).toBe('125');expect(p.hlPositions(state)[0]).toMatchObject({side:'long',quantity:'0.1'});
  const orders=fixture('https://a/info',{body:JSON.stringify({type:'frontendOpenOrders'})}) as any[];
  expect(p.hlOrders([...orders,{coin:'@1'},{coin:'xyz:ABC'}])).toHaveLength(1);
  expect(p.hlBalances({marginSummary:{accountValue:'0'}},1)).toEqual([]);
  const meta=fixture('https://a/info',{body:JSON.stringify({type:'spotMeta'})});
  expect(p.hlPrices(meta,{'@1':'1'},1)[0]).toMatchObject({base:'USDT',quote:'USDC'});
  expect(p.hlPrices(meta,{},1)).toEqual([]);
  expect(()=>p.hlPrices({tokens:[],universe:[{name:'@1',tokens:[1,0]}]},{'@1':'1'},1)).toThrow();
 });
 it('严格结构/标识/非安全数拒绝，错误只返回安全文案',()=>{
  for(const v of [undefined,{},'text'])expect(()=>p.array(v)).toThrow();
  for(const v of ['<script>',{},9007199254740992])expect(()=>p.label(v)).toThrow();
  for(const [name,code] of [['AuthenticationError','AUTH_INVALID'],['PermissionDenied','REGION_OR_IP_DENIED'],['RateLimitExceeded','RATE_LIMIT'],['RequestTimeout','TIMEOUT'],['NetworkError','NETWORK'],['OnMaintenance','VENUE_UNAVAILABLE'],['AbortError','CANCELED']])expect(safeError({name,message:'do not expose'}).code).toBe(code);
  expect(safeError(null).code).toBe('UNKNOWN');expect(safeError(new CoreError('RATE_LIMIT',123)).retryAt).toBe(123);
  const marker=['sk','ant','syntheticfixture'].join('-');expect(safeText(marker)).not.toContain(marker);
  expect(safeText('Bearer syntheticvalue')).toContain('已过滤');
 });
});
