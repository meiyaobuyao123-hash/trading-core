import {it,expect,vi,afterEach} from 'vitest';
import {Monitor} from '../src/market/catalog/monitor.js';
import {Wire} from '../src/market/catalog/wire.js';
import {fixture} from './frozen.js';

afterEach(()=>vi.useRealTimers());
const subject={symbol:'TSLAUSDT',market:'perp'} as const;
it('断网后重连，不把缓存当现价；五分钟偏差双向拒绝',async()=>{
 vi.useFakeTimers();vi.setSystemTime(Date.parse('2026-12-28T16:00:00Z'));
 let offline=false,offset=0;
 const m=new Monitor(new Wire(async input=>{
  if(offline)throw Error('offline');
  const data=fixture(input);
  if(String(input).endsWith('premiumIndex'))for(const row of data)row.time=Date.now()+offset;
  return Response.json(data)
 }));
 expect(await m.sample(subject)).toMatchObject({kind:'stock'});
 const step=()=>vi.setSystemTime(Date.now()+10000);
 step();offline=true;await expect(m.sample(subject)).rejects.toThrow('连接失败');
 step();offline=false;expect(await m.sample(subject)).toMatchObject({symbol:subject.symbol});
 for(offset of [300000,-300000]){step();await expect(m.sample(subject)).rejects.toThrow('本机时间')}
});
it('中断后按交易所时段过滤一分钟 K 线，拒绝盘前和盘后穿线',async()=>{
 const at=Date.parse('2026-12-28T16:00:00Z');
 vi.useFakeTimers();vi.setSystemTime(at+240000);
 const m=new Monitor(new Wire(async input=>{
  const u=new URL(String(input));
  if(u.pathname.endsWith('/klines')){
    expect(u.searchParams.get('interval')).toBe('1m');
    return Response.json([0,1,2,3].map(i=>[at+i*60000,'90',i===1?'98':'125','89','92','10',at+(i+1)*60000-1]))
  }
  if(u.pathname.endsWith('/tradingSchedule'))return Response.json({marketSchedules:{EQUITY:{sessions:[{type:'REGULAR',startTime:at+60000,endTime:at+120000}]}}});
  return Response.json(fixture(input))
 }));
 const result=await m.historical({...subject,regularHoursOnly:true},true);
 expect(result.bars.map((x:{start:number})=>x.start)).toEqual([at+60000]);
 expect((await m.historical(subject,true)).bars).toHaveLength(4)
});
it('代码表只列交易中，但权限组仍为 BREAK 时不得按退市结束',async()=>{
 const m=new Monitor(new Wire(async input=>{
  const u=new URL(String(input)),data=fixture(input);
  if(u.searchParams.has('permissions'))data.symbols.find((r:any)=>r.symbol==='TSLABUSDT').status='BREAK';
  else data.symbols=data.symbols.filter((r:any)=>r.symbol!=='TSLABUSDT');
  return Response.json(data)
 }));
 expect((await m.sample({market:'spot',symbol:'TSLABUSDT'})).status).toBe('已暂停')
});
it('慢响应触发取消，未锁死队列，同进程下一次正常',async()=>{
 let slow=true;
 const m=new Monitor(new Wire(async(u,o)=>{
  if(slow)await new Promise<void>((_,fail)=>o!.signal!.addEventListener('abort',()=>fail(Error('timeout')),{once:true}));
  return Response.json(fixture(u))
 }));
 await expect(m.query('market.session',{},AbortSignal.timeout(30))).rejects.toThrow(/超时|取消/);
 slow=false;expect((await m.query('market.session',{})).items.length).toBe(7)
});
it.each([{v:[]},{v:[{}]},{v:[{symbol:'TSLAUSDT',markPrice:'1e3'}]},{v:[{symbol:'TSLAUSDT',markPrice:{}}]}])('错误行情字段绝不继续计算 %#',async ({v})=>{
 const m=new Monitor(new Wire(async u=>Response.json(String(u).endsWith('premiumIndex')?v:fixture(u))));
 await expect(m.sample(subject)).rejects.toThrow()
});
