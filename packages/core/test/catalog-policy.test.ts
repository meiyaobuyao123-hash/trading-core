import {expect,it} from 'vitest';
import {request} from '../src/market/catalog/policy.js';
import {Wire} from '../src/market/catalog/wire.js';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
const registered=new Set(['BTCUSDT','中文USDT']);
it('42 saved GET samples have verified paths, checksums and public host',()=>{
 const read=(file:string)=>readFileSync(new URL('../../../testdata/binance-20261228/'+file,import.meta.url));
 const rows=JSON.parse(read('probe.json').toString());
 expect(rows).toHaveLength(42);
 for(const v of rows){
  const sample=read(v.file);
  expect(createHash('sha256').update(sample).digest('hex')).toBe(v.sha256);
  expect(v.status).toBe(200);
  expect(JSON.parse(gunzipSync(sample).toString())).toBeTruthy();
  const known=new Set<string>(Object.values<string>(v.params));
  if(v.params.expiration)known.add(v.params.underlyingAsset+'-'+v.params.expiration);
  const rule=request(v.venue,v.tag==='group'?'exchangeInfo':v.tag.replace('ticker-','ticker/'),v.params,known);
  expect(rule.url.pathname).toBe(v.path);
  expect(rule).toMatchObject({method:'GET',redirect:'error'});
 }
});
it('中文按登记表编码',()=>expect(request('usdm','premiumIndex',{symbol:'中文USDT'},registered).url.search).toContain('%E4%B8%AD'));
it.each([
 ['other','exchangeInfo',{},{}],['spot','../private',{},{}],['usdm','ticker/24hr',{symbol:'BTCUSDT'},{headers:{'X-MBX-APIKEY':'synthetic'}}],
 ['options','mark',{},{method:'POST'}],['usdm','fundingInfo',{extra:'x'},{}],['usdm','premiumIndex',{symbol:'FAKEUSDT'},{}],
 ['usdm','https://example.invalid',{},{}],['usdm','__proto__',{},{}],['usdm','klines',{symbol:'BTCUSDT',interval:'1h',limit:500},{}]
] as const)('拒绝跨界请求 %#',(v,p,a,o)=>expect(()=>request(v as any,p,a as any,registered,o)).toThrow());
it('重定向和残缺 JSON 均不得送入到后端',async()=>{
 for(const response of [new Response(null,{status:302,headers:{location:'https://example.invalid'}}),new Response('{"bad":')]){
  let n=0;
  const api=new Wire(async (url,opt)=>{expect(String(url)).toMatch(/^https:\/\/fapi\.binance\.com/);expect(opt).toMatchObject({method:'GET',redirect:'error',credentials:'omit'});expect(opt?.headers).toBeUndefined();n++;return response});
  await expect(api.get('usdm','exchangeInfo',{},registered)).rejects.toThrow();
  expect(n).toBe(1);
 }
});
it('429 冷却、418 域名停用、域间隔离',async()=>{
 let hits=0;
 const api=new Wire(async()=>{hits++;return hits===1?new Response(null,{status:429,headers:{'Retry-After':'20'}}):new Response(null,{status:418})});
 for(const v of ['usdm','usdm','coin','coin'] as const)await expect(api.get(v,'exchangeInfo',{},registered)).rejects.toThrow(/限流|暂停|停用/);
 expect(hits).toBe(2);
});
it('公开查询给提醒预留额度',async()=>{
 let n=0;
 const api=new Wire(async()=>{n++;return Response.json({ok:true})});
 for(let i=0;i<60;i++)await api.get('options','index',{underlying:'BTCUSDT'},registered);
 await expect(api.get('options','index',{underlying:'BTCUSDT'},registered)).rejects.toThrow(/限流/);
 await api.get('options','index',{underlying:'BTCUSDT'},registered,undefined,true);
 expect(n).toBe(61);
});
