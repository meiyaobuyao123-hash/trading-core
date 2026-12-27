import {it,expect,vi} from 'vitest';
import {serverDifference} from '../src/adapters.js';
import {Network,Limiter} from '../src/network.js';
import {spot,usdm,okx} from './fixtures.js';
for(const input of [spot,usdm,okx]){
 it.each([-8000,-40000,8000])(input.venue+' '+input.kind+' 签名时间差 %i 和十分钟边界',async delta=>{
  const clock=vi.spyOn(Date,'now').mockReturnValue(1800000000000);
  try{
   const fetcher=vi.fn(async()=>Response.json({code:'0',serverTime:Date.now()-delta,data:[{ts:String(Date.now()-delta)}]}));
   const net=new Network(input,fetcher,new Limiter());
   for(const elapsed of [0,599999,600000]){
    clock.mockReturnValue(1800000000000+elapsed);
    expect(await serverDifference(input,net,new AbortController().signal)).toBe(delta);
    expect(fetcher).toHaveBeenCalledTimes(elapsed<600000?1:2);
   }
  }finally{clock.mockRestore()}
 })
}
it('时钟不可用，回退本机',async()=>expect(await serverDifference(spot,new Network(spot,async()=>Response.json({}),new Limiter()),new AbortController().signal)).toBe(0));

import {Adapter} from '../src/adapters.js';
import {synthetic,fixture} from './fixtures.js';
for(const input of [spot,usdm,okx]){
 it(input.venue+' '+input.kind+' 模拟传输层观察最终出站时间戳，不能只计算不使用',async()=>{
   let times=0;
   const deviations:number[]=[];
   const net=new Network(input,async(url,options)=>{
      const u=new URL(String(url)),h=new Headers(options?.headers),server=Date.now()+40000;
      if(u.pathname.endsWith('/time')){
        times++;
        expect(!h.has('ok-access-key')&&!h.has('x-mbx-apikey')&&!u.search).toBe(true);
        return Response.json({code:'0',serverTime:server,data:[{ts:String(server)}]});
      }
      const stamp=input.venue==='okx'?Date.parse(h.get('ok-access-timestamp')||''):Number(u.searchParams.get('timestamp'));
      if(stamp)deviations.push(Math.abs(server-stamp));
      return Response.json(fixture(String(url),options));
   },new Limiter());
   const adapter=new Adapter(input,'fake-clock',synthetic,net);
   const signal=new AbortController().signal;
   await adapter.permissions(signal);
   await adapter.snapshot(signal);
   expect(times).toBe(1);
   expect(deviations.length).toBeGreaterThan(0);
   expect(Math.max(...deviations)).toBeLessThan(2000);
 });
}
