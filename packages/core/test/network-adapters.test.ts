import {readFileSync} from 'node:fs';
import {describe,it,expect,vi} from 'vitest';
import {Network,Limiter,assertReadRequest,parseJson,ORIGINS} from '../src/network.js';
import {Adapter} from '../src/adapters.js';
import {CoreError} from '../src/errors.js';
import {spot,usdm,okx,hl,synthetic,fixture} from './fixtures.js';
const json=(x:unknown,status=200,headers={})=>new Response(JSON.stringify(x),{status,headers});
describe('只读网络出口',()=>{
 it('严格origin/method/path/type与环境分隔，禁止所有写入出口',()=>{
  expect(assertReadRequest(spot,ORIGINS.binance.spot.test+'/api/v3/account','GET')).toBe(20);
  for(const [url,method,body] of [['http://testnet.binance.vision/api/v3/account','GET'],['https://evil.example/api/v3/account','GET'],[ORIGINS.binance.spot.test+'/api/v3/account','POST'],[ORIGINS.binance.spot.test+'/api/v3/account?url=bad','GET'],[ORIGINS.binance.spot.live+'/sapi/v1/account/apiRestrictions','GET'],[ORIGINS.binance.spot.test+'/api/v3/account','GET','x'],[ORIGINS.binance.spot.test+'/api/v3/account#x','GET'],['bad','GET']])expect(()=>assertReadRequest(spot,url,method,body)).toThrow();
  // Synthetic request names only. Pin the complete allowlist and try every mutation method.
  const src=readFileSync(new URL('../src/network.ts',import.meta.url),'utf8')
  const allowed=Array.from(src.split('const reads:')[1].split('};')[0].matchAll(/'(\/[^']+)'/g),m=>m[1]).sort()
  expect(allowed).toEqual(["/api/v3/account", "/api/v3/exchangeInfo", "/api/v3/openOrders", "/api/v3/ticker/price", "/api/v3/time", "/api/v5/account/balance", "/api/v5/account/config", "/api/v5/account/positions", "/api/v5/market/tickers", "/api/v5/public/instruments", "/api/v5/public/time", "/api/v5/trade/orders-pending", "/fapi/v1/exchangeInfo", "/fapi/v1/openOrders", "/fapi/v1/symbolConfig", "/fapi/v1/time", "/fapi/v2/ticker/price", "/fapi/v3/account", "/fapi/v3/positionRisk", "/sapi/v1/account/apiRestrictions"])
  for(const action of ['submit','cancel','move','take-out']){
   const path='/mock/denied/'+action
   for(const method of ['GET','POST','PUT','DELETE','PATCH'])expect(()=>assertReadRequest(spot,ORIGINS.binance.spot.test+path,method)).toThrow()
  }
  for(const path of allowed)for(const method of ['POST','PUT','DELETE','PATCH']){
   expect(()=>assertReadRequest(spot,ORIGINS.binance.spot.test+path,method)).toThrow()
  }
  expect(assertReadRequest({...spot,environment:'live'},ORIGINS.binance.spot.live+'/sapi/v1/account/apiRestrictions','GET')).toBe(1);
  expect(assertReadRequest(usdm,ORIGINS.binance.usdm.test+'/fapi/v1/openOrders?symbol=BTCUSDT','GET')).toBe(1);
  expect(assertReadRequest(spot,ORIGINS.binance.spot.test+'/api/v3/openOrders?symbol=BTCUSDT','GET')).toBe(6);
  expect(assertReadRequest(usdm,ORIGINS.binance.usdm.test+'/fapi/v2/ticker/price?symbol=BTCUSDT','GET')).toBe(1);
  expect(assertReadRequest(spot,ORIGINS.binance.spot.test+'/api/v3/ticker/price?symbol=BTCUSDT','GET')).toBe(2);
  expect(()=>assertReadRequest(usdm,ORIGINS.binance.usdm.test+'/api/v3/account','GET')).toThrow();
  expect(()=>assertReadRequest(okx,'https://us.okx.com/api/v5/account/config','GET')).toThrow();
  expect(()=>assertReadRequest(okx,ORIGINS.okx.global+'/api/v3/account','GET')).toThrow();
  const url=ORIGINS.hyperliquid.test+'/info';
  expect(assertReadRequest(hl,url,'POST',JSON.stringify({type:'clearinghouseState',user:hl.address}))).toBe(2);
  expect(assertReadRequest(hl,url,'POST',JSON.stringify({type:'spotMeta'}))).toBe(20);
  for(const body of ['bad',JSON.stringify({type:'userRole',user:hl.address}),JSON.stringify({type:'clearinghouseState',user:'other'}),JSON.stringify({type:'meta',dex:'xyz'}),JSON.stringify({type:'meta',privateKey:'synthetic'})])expect(()=>assertReadRequest(hl,url,'POST',body)).toThrow();
  expect(()=>assertReadRequest(hl,ORIGINS.hyperliquid.live+'/info','POST','{}')).toThrow();
 });
 it('只读故障有限重试；认证和限流不重试',async()=>{
  const url=ORIGINS.binance.spot.test+'/api/v3/time';
  const recovered=vi.fn().mockRejectedValueOnce(new TypeError('offline')).mockResolvedValue(json({serverTime:1}));
  expect(await new Network(spot,recovered as any,new Limiter()).request(url,'GET')).toEqual({serverTime:1});expect(recovered).toHaveBeenCalledTimes(2);
  const denied=vi.fn(async()=>json({code:-2014},401));await expect(new Network(spot,denied as any,new Limiter()).request(url,'GET')).rejects.toMatchObject({code:'AUTH_INVALID'});expect(denied).toHaveBeenCalledTimes(1);
 });
 it('限流、动态配额、Retry-After与精度，不向上抛原始正文',async()=>{
  const l=new Limiter();l.take('x',2,2,100,0);expect(()=>l.take('x',1,2,100,1)).toThrow();l.take('x',1,2,100,100);
  expect(parseJson('{"id":12345678901234567890}').id).toBe('12345678901234567890');expect(()=>parseJson('bad')).toThrow();
  const url=ORIGINS.binance.spot.test+'/api/v3/time';
  for(const [status,code] of [[429,'RATE_LIMIT'],[418,'RATE_LIMIT'],[401,'AUTH_INVALID'],[403,'REGION_OR_IP_DENIED'],[451,'REGION_OR_IP_DENIED'],[503,'VENUE_UNAVAILABLE'],[400,'AUTH_INVALID']] as const){
   const n=new Network(spot,vi.fn(async()=>json({secret:'synthetic',...([400,401].includes(status)?{code:-2014}:{})},status,{'retry-after':'2'})) as any,new Limiter());
   await expect(n.request(url,'GET')).rejects.toMatchObject({code});
  }
  for(const code of ['50011','-1003','-1015','-1021','50102','50113']){const n=new Network(spot,vi.fn(async()=>json({code})) as any,new Limiter());await expect(n.request(url,'GET')).rejects.toBeInstanceOf(CoreError);}
  for(const name of ['TimeoutError','TypeError']){const n=new Network(spot,vi.fn(async()=>{throw Object.assign(new Error('synthetic'),{name});}) as any,new Limiter());await expect(n.request(url,'GET')).rejects.toMatchObject({code:name==='TimeoutError'?'TIMEOUT':'NETWORK'});}
  const c=new AbortController();c.abort();const n=new Network(spot,vi.fn(async()=>{throw new Error();}) as any,new Limiter());await expect(n.request(url,'GET',{},undefined,c.signal)).rejects.toMatchObject({code:'CANCELED'});
  const timed=new AbortController();timed.abort(new DOMException('synthetic deadline','TimeoutError'));await expect(n.request(url,'GET',{},undefined,timed.signal)).rejects.toMatchObject({code:'TIMEOUT'});
  const empty=new Network(spot,vi.fn(async()=>new Response(null)) as any,new Limiter());await expect(empty.request(url,'GET')).rejects.toMatchObject({code:'SCHEMA_CHANGED'});
  const big=new Network(spot,vi.fn(async()=>new Response(new Uint8Array(12_000_001))) as any,new Limiter());await expect(big.request(url,'GET')).rejects.toMatchObject({code:'SCHEMA_CHANGED'});
 });
});
describe('三个适配器的签名读取与解析',()=>{
 for(const input of [spot,usdm,{...spot,environment:'live'} as const,okx,{...okx,environment:'live'} as const,hl])it(input.venue+' '+input.kind+' '+input.environment+'：连接、余额、持仓、挂单',async()=>{
  const calls:{url:string,options?:RequestInit}[]=[];
  const fetcher=async(url:string,options?:RequestInit)=>{calls.push({url,options});return json(fixture(url,options));};
  const adapter=new Adapter(input,'synthetic-connection',input.venue==='hyperliquid'?undefined:synthetic,new Network(input,fetcher as any,new Limiter()));
  const permission=await adapter.permissions(new AbortController().signal);const snapshot=await adapter.snapshot(new AbortController().signal);
  expect(snapshot.balances.length).toBeGreaterThan(0);expect(snapshot.estimate.valueUsdt).not.toBeNull();
  if(input.venue==='binance'&&input.environment==='test')expect(permission.verified).toBe(false);else expect(permission.verified).toBe(true);
  if(input.venue==='hyperliquid')expect(calls.every(c=>JSON.parse(String(c.options?.body)).type!=='extraAgents')).toBe(true);
  else if(input.venue==='okx')expect(calls.every(c=>String((c.options?.headers as any)?.['x-simulated-trading']??'')===(input.environment==='test'?'1':''))).toBe(true);
  expect(calls.every(c=>!c.options?.redirect||c.options.redirect==='error')).toBe(true);
  await adapter.close();
 });
 it('无凭据不构建CEX；取消不读取；行情失败保留余额并标部分异常',async()=>{
  expect(()=>new Adapter(spot,'id')).toThrow();
  const c=new AbortController();c.abort();const a=new Adapter(spot,'id',synthetic,new Network(spot,vi.fn() as any));await expect(a.snapshot(c.signal)).rejects.toMatchObject({code:'CANCELED'});await a.close();
  const fetcher=async(url:string,options?:RequestInit)=>{if(url.includes('exchangeInfo'))throw new Error('offline');return json(fixture(url,options));};
  const other=new Adapter(usdm,'id',synthetic,new Network(usdm,fetcher as any,new Limiter()));
  const snapshot=await other.snapshot(new AbortController().signal);expect(snapshot.partial).toBe(true);expect(snapshot.balances[0].net).toBe('105');expect(snapshot.warnings.length).toBeGreaterThan(0);await other.close();
 });
});
