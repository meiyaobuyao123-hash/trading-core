import {it,expect} from 'vitest';
import {Feed} from '../src/strategy/feed.js';
function stub(){
 let now=0;const sockets:any[]=[],sent:any[]=[];
 const f=new Feed(url=>{
  expect(url).toEqual('wss://api.hyperliquid.xyz/ws');
  const ws:any={readyState:0,send:(v:string)=>sent.push(JSON.parse(v)),close:()=>{ws.readyState=3}};
  sockets.push(ws);return ws
 },()=>now);
 const open=()=>{const ws=sockets.at(-1);ws.readyState=1;ws.onopen();return ws};
 const tick=(coin:string,markPx='20')=>({data:JSON.stringify({channel:'activeAssetCtx',data:{coin,ctx:{markPx,prevDayPx:'10',funding:'0.0002',openInterest:'3'}}})});
 return {f,sockets,sent,open,tick,advance:(v:number)=>now+=v};
}
const seed={source:'hyperliquid',at:0,size:4};
it('订阅有元数据的交易对，拒绝错误源和格式',()=>{
 const {f,sockets,sent,open,tick,advance}=stub();
 f.listen('a','BTC',{...seed,source:'binance'});f.listen('a','account/',seed);expect(sockets.length).toBe(0);
 f.listen('a','BTC',seed);const s=open();f.listen('a','BTC',seed);f.listen('b','@7',seed);
 expect(sent.length).toBe(2);expect(sent[0].subscription).toEqual({type:'activeAssetCtx',coin:'BTC'});
 s.onmessage(tick('BTC','-1'));s.onmessage(tick('BTC','NaN'));expect(f.cached('a')).toBeUndefined();
 s.onmessage(tick('BTC'));expect(f.cached('a')).toMatchObject({mark:'20',change24hPct:'100',hourlyPct:'0.02',oi:'3'});
 s.onmessage(tick('@7'));expect(f.cached('b')?.oi).toBeUndefined();
 advance(4001);expect(f.cached('a')).toBeUndefined();
 advance(31000);f.housekeep();expect(s.readyState).toBe(3);
});
it('断开后回退，重连重订，不沿用旧价格',()=>{
 const {f,sockets,open,tick,sent,advance}=stub();
 f.listen('a','ETH',seed);const s=open();s.onmessage(tick('ETH'));s.onclose();
 expect(f.cached('a')).toBeUndefined();f.housekeep();expect(sockets.length).toBe(1);
 advance(1000);f.housekeep();const b=open();expect(sent.length).toBe(2);
 s.onmessage(tick('ETH'));expect(f.cached('a')).toBeUndefined();
 b.onmessage(tick('ETH'));expect(f.cached('a')?.at).toBe(1000);
 advance(18000);f.housekeep();expect(b.readyState).toBe(3);
});
