import {test,expect,vi,beforeEach,afterEach} from 'vitest';
import {Book} from '../src/strategy/book.js';
import {Strategy} from '../src/strategy/engine.js';
import {meets,recoverHit,stockHours} from '../src/strategy/watch.js';
const t0=Date.UTC(2026,11,22,2);
let book:Book,s:Strategy,mark=90,offline=false,hist:any[]=[];
const params={symbol:'ETH',market:'perp',metric:'price',compare:'above',value:100};
const packet=(args:any={},line='')=>({session:'s0',lines:[line],args});
beforeEach(()=>{
 vi.useFakeTimers();vi.setSystemTime(t0);
 book=new Book(':memory:');mark=90;offline=false;hist=[];
 s=new Strategy(book,async f=>{
   if(offline)throw Error();
   return {mark:String(mark),at:Date.now(),source:f.market==='cn_stock'?'同花顺':'hyperliquid',size:2}
 },async()=>({bars:hist}));
});
afterEach(()=>{book.close();vi.useRealTimers()});
async function start(fields={},op='confirm'){
 const row:any=await s.request('draft_alert',packet({...params,...fields}));
 expect(row.state).toBe('待确认');
 const r:any=await s.control({id:row.id,rev:row.rev,op});
 return r.id;
}
async function price(n:number,advance=2500){vi.setSystemTime(Date.now()+advance);mark=n;await s.watch.cycle()}
test('盯盘-1/3/5 通知-1 条件翻转、单次、共享已读',async()=>{
 const id=await start();
 await price(100);expect(s.watch.inbox()).toHaveLength(0);
 await price(101);expect(s.watch.inbox()[0].stamp).toBe(t0+5000);
 await price(98);await price(102);
 expect(s.watch.inbox()).toHaveLength(1);expect(book.get(id,'strategies').state).toBe('已结束');
 expect((await s.control({op:'list'}) as any).items[0].state).toBe('已结束');
 await s.control({op:'seen'});expect((await s.control({op:'events'}) as any).events[0].seen).toBe(1);
});
test('盯盘-2 默认等下次和现在提醒',async()=>{
 mark=105;await start();await price(104);expect(s.watch.inbox()).toHaveLength(0);
 await start({},'notifyNow');expect(s.watch.inbox()).toHaveLength(1);
});
test('盯盘-4 补查高低价',async()=>{
 await start();hist=[{start:t0+60000,end:t0+119999,high:'105',low:'90'}];
 await price(95,180000);expect(s.watch.inbox()[0].msg).toContain('睡眠');
 expect(recoverHit({...params,compare:'below'},hist,t0,t0+130000)).toBeTruthy();
});
test('盯盘-5/7 通知-2 中断恢复、合并、冷却',async()=>{
 const id=await start({repeat:true});await price(105);await price(90);await price(110);
 expect(s.watch.inbox()).toHaveLength(1);
 offline=true;await price(95,123000);await price(95);
 expect(s.watch.inbox()).toHaveLength(2);expect(s.watch.inbox()[0].msg).toContain('中断');
 offline=false;await price(95,61000);expect(s.watch.inbox()[0].count).toBe(2);
 await price(101,1800000);expect(book.get(id,'strategies').lastTrigger).toBe(Date.now());
});
test('盯盘-6 上限不占交易数量',async()=>{
 for(let i=0;i<50;i++)await start({value:100+i});
 await expect(start()).rejects.toThrow('50');
});
test('停止-6 至 10 当前消息和归属、显式、歧义、全部',async()=>{
 const id=await start(),a={strategyId:id};
 expect((await s.request('strategy_stop',{...packet(a,'停掉'),session:'s2'})).ok).toBe(false);
 await s.request('strategy_stop',packet(a,'不要停掉'));expect(book.get(id,'strategies').pending).toBe('stop');
 await s.request('strategy_pause',packet(a,'先暂停'));expect(book.get(id,'strategies').state).toBe('已暂停');
 await s.control({op:'resume',id,rev:book.get(id,'strategies').rev});
 await start({symbol:'SOL'});
 expect((await s.request('strategy_stop',packet(a,'停掉'))).ok).toBe(false);
 expect((await s.request('strategy_stop',packet({strategyId:'all'},'全部停掉')) as any).state).toBe('已结束');
});
test('修改卡不确认不生效，过期自动停止',async()=>{
 const id=await start();
 const r:any=await s.request('strategy_change',packet({strategyId:id,changes:{value:110}}));
 expect(book.get(id,'strategies').fields.value).toBe(100);
 await s.control({op:'confirm',id:r.id,rev:1});
 expect(book.get(id,'strategies').state).toBe('已结束');
 await price(105,31*86400000);expect(book.get(r.id,'strategies').state).toBe('已结束');
});
test('数据-2 到 5 交易日及午间边界，股票只允许两种指标',async()=>{
 const dates=new Set(['2026-12-22']);
 expect(stockHours(t0,dates)).toBe(true);expect(stockHours(t0+7200000,dates)).toBe(false);
 expect(stockHours(t0,new Set())).toBe(false);
 const a={market:'cn_stock',symbol:'600000.SH'};
 await start(a);expect((await s.request('draft_alert',packet({...params,...a,metric:'rsi14'}))).ok).toBe(false);
});
test('指标用已收盘数据，历史不足时拒绝猜测',()=>{
 const t={source:'hyperliquid',mark:'20',at:t0,oi:'4',hourlyPct:'1'};
 const bars=Array.from({length:21},(_,i)=>({start:t0+(i-21)*60000,end:t0+(i-20)*60000-1,high:'100',low:'1',close:String(10+i),volume:i===20?'4':'1'}));
 const check=(metric:string,value=1)=>meets({...params,metric,value,window:'5m'},t,bars,[{at:t0-3600000,oi:'2'}],{rsi14:40,ema20:25,ema50:20});
 for(const m of ['change_window','open_interest_1h','volume_ratio','rsi14','ema20_cross','ema50_cross'])expect(check(m)).toBe(true);
 expect(check('funding_hourly')).toBe(false);expect(check('position_pnl')).toBeUndefined();
});

test.each([['hk_stock','HK.00700'],['us_stock','US.AAPL']])('2C-11 股-17 通知-4/5 %s 休市不判断，开盘只报标的和条件',async(market,symbol)=>{
 let status='正常';
 s=new Strategy(book,async()=>({mark:String(mark),at:Date.now(),source:'富途',status,size:2}));
 await start({market,symbol});
 status='休市';await price(105);expect(s.watch.inbox()).toHaveLength(0);
 status='正常';await price(106,5000);const events=s.watch.inbox();
 expect(events).toHaveLength(1);expect(Number(events[0].stamp)-t0).toBeLessThanOrEqual(10000);
 expect(events[0].msg).toContain(symbol);expect(events[0].msg).not.toMatch(/账户|地址|余额|secret|key/i)
});
test('通知-3 宿主不提供原生通知时，两端事件仍保留',async()=>{
 await start();await price(103);
 const x:any=await s.control({op:'events'});expect(x.events.length).toBe(1);
 expect(x.events[0].seen).toBe(0)
});
test('关闭成交模块的既有观察不得自动启动或请求来源，重新授权后手动恢复',async()=>{
 const {Entitlement}=await import('../src/strategy/entitlement.js')
 const e=new Entitlement(),p={device:'a'.repeat(32),state:'ACTIVE',floor:t0,deadline:null,offlineUntil:t0+6000000,features:['binance']}
 e.update(p);s.attach(e);const id=await start();const a=book.get(id,'strategies')
 a.fields.source='binance';a.autoPause=true;a.rev++;book.save(a,'strategies')
 e.update({...p,features:[]});e.reconcile(book);await price(101)
 const r=book.get(id,'strategies')
 expect(r.state).toBe('已暂停');expect(r.autoPause).toBeFalsy()
 await expect(s.control({op:'resume',id,rev:r.rev})).rejects.toThrow('模块')
 e.update(p);await s.control({op:'resume',id,rev:r.rev})
 expect(book.get(id,'strategies').state).toBe('运行中')
})
