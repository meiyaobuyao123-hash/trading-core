import {it,expect,vi,afterEach} from 'vitest';
import {createHash} from 'node:crypto';
import {planAttempt,reconcile} from '../src/strategy/replay.js';
import {Holdings} from '../../../integrations/holdings.js';

const lane=vi.hoisted(()=>({up:true,connected:false,seen:0}));
vi.mock('../../../integrations/provider-native.js',()=>({
 native:()=>{throw Error('禁止任何本机授权请求')},credential:()=>{throw Error('禁止任何凭据请求')}
}));
vi.mock('../../../integrations/providers.js',()=>({
 stateFile:()=>{const m=new Map();return {put:(k:string,v:unknown)=>m.set(k,v),get:(k:string)=>m.get(k)}}
}));
vi.mock('../src/data/opend.js',()=>({OpenD:class{
 get connected(){return lane.connected}
 async open(host:string,port:number){
  expect(host).toBe('127.0.0.1');expect(port).toBe(45678);lane.seen++;
  if(!lane.up)throw Error('offline');
  lane.connected=true;
  return [{ref:'synthetic'}]
 }
 async view(key:string){
  expect(key).toBe('synthetic');
  if(!lane.up)throw Error('offline');
  return {suffix:'4321',balance:lane.seen*5,market:'HK'}
 }
}}));
afterEach(()=>{vi.clearAllTimers();vi.useRealTimers()});
it('2C-6 模拟 OpenD 断线保留上次时间，恢复后不用点刷新，90 秒内自动更新',async()=>{
 vi.useFakeTimers();const t0=Date.UTC(2026,0,1);
 vi.setSystemTime(t0);
 const subject=new Holdings('memory');
 const port=45678;
 await subject.action({op:'inspect',port});
 await subject.action({op:'save',port,selected:['synthetic']});
 const view=async()=>(await subject.action({op:'view'}) as any).opend;
 await vi.advanceTimersByTimeAsync(1);
 const first=await view();expect(first.items[0].balance).toBe(5);
 lane.connected=false;lane.up=false;
 await vi.advanceTimersByTimeAsync(30000);
 expect(await view()).toMatchObject({stale:true,at:first.at,items:first.items});
 lane.up=true;
 await vi.advanceTimersByTimeAsync(30000);
 const refreshed=await view();
 expect(refreshed.stale).not.toBe(true);expect(refreshed.state).toBe('已连接');
 expect(refreshed.items[0].balance).toBe(15);
 expect(Date.parse(refreshed.at)).toBeGreaterThan(Date.parse(first.at));
 expect(Date.now()-t0).toBeLessThan(90000)
});
it('引擎-2/3/4/5/6/7/8 确认编号、15 秒生存期、逐次退避、不提前重发和时差边界',()=>{
 const draft={strategy:'BTC纸面',purpose:'开仓',level:2,cycle:3,attempt:1,stamp:1000};
 const a=planAttempt(draft,1000,3000);
 const expected=createHash('sha256').update(JSON.stringify(['paper','simulation','BTC纸面','开仓',2,3,1])).digest('hex').slice(0,32);
 expect(a.id).toBe(expected);
 expect(a.expiry-a.stamp).toBe(15000);
 expect(a.stamp).toBe(1001);expect(a.warning).toBe(false);
 expect(planAttempt({...draft,stamp:a.stamp},1000,11000).warning).toBe(true);
 expect(()=>planAttempt(draft,1000,11001)).toThrow();
 let row:any=a;
 for(const delay of [1000,2000,4000,8000]){
  const t=row.tryAt;
  expect(reconcile(row,t-1,'unknown')).toEqual(row);
  row=reconcile(row,t,'unknown');
  expect(row).toMatchObject({state:'结果不明',id:a.id,tryAt:t+delay})
 }
 expect(reconcile(a,a.expiry+4999,'absent').state).toBe('结果不明');
 expect(reconcile(a,a.expiry+5000,'absent').state).toBe('可重新计划');
 expect(reconcile(row,row.tryAt+10,'found').state).toBe('已确认');
 expect(planAttempt({...draft,attempt:2},30000,30000).id).not.toBe(a.id)
});
