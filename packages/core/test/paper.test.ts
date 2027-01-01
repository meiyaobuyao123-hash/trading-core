import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import D from 'decimal.js';
import {DatabaseSync} from 'node:sqlite';
import {Book} from '../src/strategy/book.js';
import {Strategy} from '../src/strategy/engine.js';
import {preview} from '../src/strategy/preview.js';
import {PaperDepth,allocate,limits,onceThrough,rebuild,schedule,verifyGrid,PaperGuard} from '../src/strategy/execution.js';
import {planAttempt,reconcile,localId,Receipts,rebuildFromBook,reconcileWallet} from '../src/strategy/replay.js';
const t0=Date.UTC(2026,0,1,15,0);
let b:Book,s:Strategy,mark=100,failed=false,size='100',time=t0;
const bid=()=>[[String(mark),size]];
const feed=async()=>{if(failed)throw Error();return {at:time,mark:String(mark),source:'hyperliquid',size:4,max:25,hourlyPct:'0.01',oi:'120'}};
const depth=async()=>({bids:bid(),asks:bid()});
const tick=async (m:number,ms=2500)=>{mark=m;time+=ms;vi.setSystemTime(time);await s.paper.cycle()};
const packet=(args:any,line='记录这条判断')=>({session:'abc',args,lines:[line]});
beforeEach(()=>{vi.useFakeTimers();vi.setSystemTime(t0);failed=false;size='100';time=t0;mark=100;b=new Book(':memory:');s=new Strategy(b,feed,undefined,depth)});
afterEach(()=>{b.close();vi.useRealTimers()});
const open=async(kind:string,params:Record<string,any>,id='one')=>{
 const f={symbol:'ETH',market:'perp',leverage:1,...params},t=await feed();
 const d={id,kind,fields:f,preview:preview(kind,f,t),session:'abc',rev:1};
 b.tx(()=>s.paper.activate(d,t,'desktop'));
 return ()=>b.get(id,'strategies')
};
const acct=()=>({avg:'0',qty:'0',realized:'0',fees:'0',leverage:1,cap:'500',spot:true});
it('模拟-1/2/4/6/8 单笔-3/5 部分成交、订单编号、账本、重启及重置',async()=>{
 expect(Number(s.paper.balance().available)).toBe(10000);
 const row=await open('order',{amount:100,orderType:'market',action:'open_long',kind:'single'});
 size='0.6';await tick(100);
 expect(row().paper.qty).toBe('0.6');expect(row().state).toBe('已结束');
 expect(row().paper.fees).toBe('0.027');
 s=new Strategy(b,feed,undefined,depth);await tick(101);
 const records=s.paper.recent([row()],'fills');
 expect(records).toHaveLength(1);expect((records[0] as any).detail.reason).toBeTruthy();
 expect(row().paper.net).toBe('0.573');
 expect(()=>s.paper.reset(false)).toThrow();
 s.paper.reset(true);expect(Number(s.paper.balance().cash)).toBe(10000);
 expect(s.paper.rows()).toHaveLength(0);
});
it('模拟-3/9 现货-1/4/5/7/8/9/10/12/13 触及不成交，买币扣费，暂停止损，离线不执行',async()=>{
 const row=await open('order',{amount:95,market:'spot',kind:'single',orderType:'limit',action:'buy',limitPrice:95,stopLossPct:10});
 await tick(95);expect(row().paper.qty).toBe('0');
 await tick(94);expect(row().paper.qty).toBe('0.9996');
 b.tx(()=>s.paper.command(row(),'pause'));failed=true;await tick(80);expect(row().paper.qty).toBe('0.9996');
 failed=false;await tick(81);expect(row().paper.qty).toBe('0');expect(row().state).toBe('已结束');
 expect(reconcileWallet(2,[1,1])).toBe(true);expect(reconcileWallet(.1,[.2])).toBe(false);
 expect(()=>allocate(acct(),-1,new D(1),new D(10),new D(0))).toThrow('不足');
});
it('网格-3/4/5/8/12/14/15/16/17/18 穿越、越界和多档返回后只有一条空线',async()=>{
 const row=await open('grid',{lower:80,upper:120,amount:1000,market:'spot',direction:'long',grids:4,spacing:'arithmetic'});
 await tick(100);await tick(79);
 expect(row().paper.blank).toBe(0);expect(verifyGrid(row().paper.orders,4,0)).toBe(true);
 await tick(111);
 expect(row().paper.blank).toBe(3);expect(verifyGrid(row().paper.orders,4,3)).toBe(true);
 expect(Number(row().paper.qty)).toBeGreaterThan(0);
});
it('补仓-1/2/3/4/5/6/7/9 首单基准、固定档位、止盈重启等待和止损',async()=>{
 const row=await open('dca',{firstAmount:100,addAmount:100,direction:'long',stepPct:5,maxAdds:2,takeProfitPct:2,stopLossPct:20,rounds:2});
 await tick(100);expect(row().paper.orders.map((o:any)=>o.price)).toEqual(['95','90']);
 await tick(94);expect(row().paper.stop).toBe('80');
 await tick(105);expect(row().paper.round).toBe(2);await tick(100);expect(row().paper.qty).toBe('0');
 await tick(100,60000);await tick(79);
 expect(row().state).toBe('已结束');expect(row().paper.round).toBe(2)
});
it('移动-1/2/4/6/7 只减仓，保护价不后移',async()=>{
 const parent=await open('order',{amount:100,action:'open_long',kind:'single',orderType:'market'});
 await tick(100);expect(parent().state).toBe('已结束');
 const row=await open('order',{kind:'trailing',trailPct:5},'two');
 await tick(120);await tick(117);expect(row().paper.stop).toBe('114');
 await tick(113);expect(row().paper.qty).toBe('0')
});
it('分批-1/2/3/4/5 切片不会提前执行，停止后不再开仓',async()=>{
 const row=await open('order',{kind:'twap',amount:220,action:'open_long',durationMinutes:5});
 await tick(100);expect(row().paper.qty).toBe('0.22');await tick(100);expect(row().paper.qty).toBe('0.22');
 await tick(100,30000);expect(row().paper.qty).toBe('0.44');
 b.tx(()=>s.paper.command(row(),'stop'));await tick(100,30000);expect(row().paper.qty).toBe('0.44')
});
it('定投-1/2/3/4/9 小月、错过、单次执行与结束',async()=>{
 expect(new Date(schedule({every:'month',time:'09:00',monthDay:31},+new Date(2026,0,31,12))).getDate()).toBe(28);
 const row=await open('recurring',{market:'spot',amount:100,every:'hours',hours:1,times:2});
 await tick(100,95*60000);expect(row().paper.qty).toBe('0');
 await tick(100,60*60000);expect(row().state).toBe('已结束');expect(row().paper.qty).toBe('0.9993')
});
it('规则-2/3/4/5/7 只触发一次，断网后不补执行',async()=>{
 const row=await open('rule',{amount:100,direction:'long',action:'open',conditions:[{metric:'price',compare:'above',value:110}],join:'all',times:1});
 await tick(100);await tick(111,30000);expect(row().paper.qty).toBe('0');
 await tick(100);await tick(112);expect(Number(row().paper.qty)).toBeGreaterThan(0)
});
it('判断-1 只有用户要求才记录，不能替用户编价格，结束后不可覆写',async()=>{
 const input={symbol:'ETH',direction:'long',days:1,basis:'合成判断',price:123};
 expect((await s.request('journal_add',packet(input,'如果记一下呢？')) as any).ok).toBe(false);
 const first:any=await s.request('journal_add',packet(input));
 expect(first.start.price).toBe('100');
 await tick(102);const done:any=await s.request('journal_close',packet({id:first.id},'提前结束判断'));
 expect(done.correct).toBe(true);expect((await s.request('journal_close',packet({id:first.id},'提前结束判断')) as any).ok).toBe(false);
 expect((await s.request('journal_list',packet({})) as any).correctPct).toBe(100)
});
it('判断-2 观察中止损优先，超时缺行情不猜测',async()=>{
 const input={symbol:'ETH',direction:'long',days:1,basis:'合成判断',stopLossPrice:95};
 await s.request('journal_add',packet(input));await tick(93);await s.journal.check();
 await tick(111,86400000);await s.journal.check();expect(s.journal.rows()[0].correct).toBe(false);
 await s.request('journal_add',packet(input));await tick(111,86400000*2);await s.journal.check();
 expect(s.journal.rows()[0].correct).toBeNull()
});
it('限额-1/2/3/4/5/6/7/9/10/13 账户端独立授权，重复、越权、方向、过期均拒绝',()=>{
 const guardDB=new DatabaseSync(':memory:'),guard=new PaperGuard(guardDB);
 const l=limits({single:100,gross:500,leverage:3,count:2,loss:25});
 const a={capital:200,symbol:'ETH',side:'buy',market:'spot',leverage:1,expires:t0+30000};
 const v={...a,id:'A',orderRef:'01',qty:1,price:99,source:'hyperliquid'};
 expect(()=>guard.confirm('A',a)).toThrow();guard.settings(l);
 expect(()=>guard.reserve(v,0)).toThrow();guard.confirm('A',a);
 for(const override of [{price:101},{side:'sell'},{symbol:'BTC'},{market:'perp'},{qty:-1},{source:'binance'},{leverage:2}])expect(()=>guard.reserve({...v,...override},0)).toThrow();
 expect(()=>guard.reserve(v,25)).toThrow();guard.reserve(v,0);expect(()=>guard.reserve(v,0)).toThrow();
 vi.setSystemTime(t0+30001);expect(()=>guard.reserve({...v,orderRef:'02'},0)).toThrow();guardDB.close();
 s.paper.settings(l,false);expect(()=>s.paper.settings({...l,single:200},false)).toThrow();
});
it('引擎-1/2/3/4/5/6/7/8 固定引用、时钟、过期与去重',()=>{
 const params={strategy:'A',purpose:'开仓',level:1,cycle:1,attempt:1,stamp:t0};
 expect(()=>planAttempt(params,t0,t0-10001)).toThrow();
 const item=planAttempt(params,t0,t0-2100);
 expect(item.stamp).toBe(t0+1);expect(item.warning).toBe(true);
 expect(item.id).toHaveLength(32);expect(item.id).toBe(localId('A','开仓',1,1,1));
 expect(reconcile(item,t0+12000,'unknown').state).toBe('结果不明');
 expect(reconcile(item,t0+25000,'absent').state).toBe('可重新计划');
 expect(reconcile(item,t0+25000,'found').state).toBe('已确认');
 const r=new Receipts(b);expect(r.add(item.id,t0,{})).toBe(true);expect(r.add(item.id,t0,{})).toBe(false);
});
it('单笔-3/4 逐档部分成交，严格穿越；网格-7 仅补剩余数量',()=>{
 const p=new PaperDepth();
 expect(p.simulate(1,new D(2),new D(100),{bids:[],asks:[['100','0.5'],['101','0.1']]},.005)).toHaveLength(1);
 expect(onceThrough(new D(101),new D(100),new D(100),true)).toBe(false);
 expect(rebuildFromBook(['1','2','3'],'1',1,0,{i:0,filled:.4}).orders[0].size).toBe('0.6')
})

it('补仓-1/4/7/10 上一轮现货零头不得改变本轮首单基准',async()=>{
 const row=await open('dca',{market:'spot',firstAmount:123,addAmount:80,direction:'long',stepPct:2,maxAdds:3,takeProfitPct:3,stopLossPct:18,rounds:2});
 await tick(100);await tick(106);
 expect(row().paper.round).toBe(2);expect(+row().paper.qty).toBeGreaterThan(0);
 await tick(120,61000);
 expect(row().paper.first).toBe('120');
 expect(row().paper.orders[0].price).toBe('117.6');
 expect(+row().paper.avg).toBeLessThan(120);
});

it('停止-1/2/3/5 暂停保留保护，断网平仓醒后只减仓',async()=>{
 const row=await open('order',{action:'open_long',amount:120,kind:'single',stopLossPct:10});
 await tick(100);
 b.tx(()=>s.paper.command(row(),'pause'));expect(row().paper.stop).toBe('90');expect(row().paper.qty).toBe('1.2');
 failed=true;b.tx(()=>s.paper.command(row(),'flatten'));await tick(92);
 expect(row().state).toBe('正在停止');expect(row().paper.qty).toBe('1.2');
 failed=false;await tick(91);expect(row().state).toBe('已结束');expect(row().paper.qty).toBe('0');
});
it('停止-4 深度不足不假报平仓，保留剩余数量',async()=>{
 const row=await open('order',{action:'open_long',amount:200,kind:'single',stopLossPct:10});
 await tick(100);size='0.4';b.tx(()=>s.paper.command(row(),'flatten'));await tick(98);
 expect(row().state).toBe('需要你处理');expect(row().paper.qty).toBe('1.6');
});
it('定投-7 更换时区先暂停再手动恢复',async()=>{
 const row=await open('recurring',{every:'hours',hours:1,times:2,amount:30});
 const d=row();d.rev++;d.paper.zone='test-other-zone';b.tx(()=>b.save(d,'strategies'));
 await tick(100,3600000);expect(row().state).toBe('已暂停');expect(row().paper.qty).toBe('0');
 b.tx(()=>s.paper.command(row(),'resume'));expect(row().state).toBe('运行中')
});
it('模拟-5 永续跨整点资金费按当时持仓，空仓不扣费',async()=>{
 const row=await open('order',{kind:'single',amount:150,action:'open_long'});
 await tick(100);await tick(110,3600000);
 expect(row().paper.funding).toBe('-0.0165');expect(row().paper.net).toBe('14.916');
 await tick(110);expect(row().paper.funding).toBe('-0.0165')
});
it('限额-12 连续五次模拟拒绝',async()=>{
 const row=await open('order',{kind:'twap',durationMinutes:5,amount:400,action:'open_long'});
 s=new Strategy(b,feed,undefined,async()=>({bids:[],asks:[]}));for(let i=0;i<5;i++)await tick(100,30000);
 expect(row().state).toBe('已暂停');expect(row().paper.qty).toBe('0');
});
it('分批-6 止损按实际仓位退出，不超卖',async()=>{
 const row=await open('order',{kind:'twap',amount:330,action:'open_long',durationMinutes:5,stopLossPct:8});
 await tick(100);await tick(99,30000);expect(+row().paper.qty).toBeGreaterThan(0);
 await tick(89);expect(row().paper.qty).toBe('0');expect(row().state).toBe('已结束');
});
it('网格-14 暂停后恢复重排，价格和数量按每一档核对',async()=>{
 const row=await open('grid',{lower:80,upper:120,amount:1000,grids:4,spacing:'arithmetic',direction:'long'});
 await tick(100);await tick(89);
 b.tx(()=>s.paper.command(row(),'pause'));b.tx(()=>s.paper.command(row(),'resume'));
 const p=row().paper;expect(p.orders).toEqual(rebuild(p.points,p.blank,p.unit));expect(p.blank).toBe(1);
});
it('单笔-6 到期后未成交的限价单不再执行',async()=>{
 const row=await open('order',{kind:'single',action:'open_long',orderType:'limit',limitPrice:95,amount:100,expiresAt:new Date(t0+60000).toISOString()});
 await tick(100);await tick(90,61000);expect(row().state).toBe('已结束');expect(row().paper.qty).toBe('0')
});
it('限额-7/8 调低不清仓，提高需要确认',async()=>{
 const row=await open('order',{kind:'single',action:'open_long',amount:100,stopLossPct:8});await tick(100);
 const v={single:200,gross:300,leverage:3,count:8,loss:100};
 s.paper.settings(v,true);s.paper.settings({...v,single:15},false);
 expect(row().paper.qty).toBe('1');expect(()=>s.paper.settings(v,false)).toThrow('确认');
});
it('限额-11 第三十一笔超速被拒绝',async()=>{
 const row=await open('order',{kind:'single',action:'open_long',amount:100});
 const d=row();d.rev++;d.paper.starts=Array(30).fill(t0);b.tx(()=>b.save(d,'strategies'));
 await tick(100);expect(row().paper.qty).toBe('0');expect(row().next).toContain('过快');
});

it('停止-2 停止后保留未托管持仓及保护信息',async()=>{
 const row=await open('order',{kind:'single',amount:100,action:'open_long',orderType:'market',stopLossPrice:90});
 await tick(100);b.tx(()=>s.paper.command(row(),'stop'));
 expect(row().state).toBe('已结束');expect(row().paper.qty).toBe('1');
 expect(row().next).toMatch(/未托管持仓.*保留本机止损/)
});
it('模拟-5 逐仓越过维护保证金线触发模拟强平，现货不受影响',async()=>{
 const perp=await open('order',{kind:'single',action:'open_long',orderType:'market',amount:100,leverage:5});
 const cash=await open('order',{kind:'single',action:'buy',orderType:'market',amount:100,market:'spot'},'cash');
 await tick(100);await tick(79);
 expect(perp().paper.qty).toBe('0');expect(perp().next).toContain('强平');
 expect(cash().paper.qty).toBe('0.9993');expect(Number(cash().paper.funding)).toBe(0)
});
it('止损-4 限价模拟仓位首次出现时同步绑定保护，平仓后不再触发',async()=>{
 const row=await open('order',{kind:'single',orderType:'limit',action:'open_long',amount:99,limitPrice:99,stopLossPrice:95});
 await tick(100);expect(row().paper.qty).toBe('0');await tick(98);expect(+row().paper.stop).toBe(95);
 await tick(94);expect(row().paper.qty).toBe('0');await tick(90);
 expect(s.paper.recent([row()],'fills')).toHaveLength(2)
});

it('定投-2 盘口仅部分满足时一分钟后重试，最多两次不透支',async()=>{
 const row=await open('recurring',{every:'hours',hours:1,times:3,amount:100});
 size='0.15';await tick(100,3600000);
 expect(row().paper.qty).toBe('0.15');
 await tick(100,57000);expect(row().paper.qty).toBe('0.15');
 await tick(100,3000);expect(row().paper.qty).toBe('0.3');
 await tick(100,60000);expect(row().paper.qty).toBe('0.45');
 await tick(100,60000);expect(row().paper.qty).toBe('0.45');
 expect(row().paper.index).toBe(1)
});
it('移动-1/2/4 空头以最低价跟踪，反弹只平空一次',async()=>{
 await open('order',{kind:'single',action:'open_short',orderType:'market',amount:100});
 await tick(100);
 const row=await open('order',{kind:'trailing',trailPct:5},'follow');
 await tick(80);expect(row().paper.stop).toBe('84');
 await tick(83);expect(row().paper.stop).toBe('84');
 await tick(85);await tick(90);
 expect(row().paper.qty).toBe('0');expect(row().state).toBe('已结束')
});
it('移动-6 既有固定保护早于回撤线时以更严格价格退出',async()=>{
 const original=await open('order',{kind:'single',action:'open_long',orderType:'market',amount:100,stopLossPrice:97});
 await tick(100);b.tx(()=>s.paper.command(original(),'stop'));
 const row=await open('order',{kind:'trailing',trailPct:6},'follow');
 await tick(101);expect(+row().paper.stop).toBe(97);
 await tick(96);await tick(90);
 expect(row().paper.qty).toBe('0');expect(row().state).toBe('已结束')
});
it('单笔-3 市价部分成交立即保护，取消余量，通知成交数量',async()=>{
 const row=await open('order',{kind:'single',action:'open_long',orderType:'market',amount:100,stopLossPct:10});
 size='0.6';await tick(100);
 expect(s.watch.inbox().some((x:any)=>x.msg.includes('0.6'))).toBe(true);
 expect(+row().paper.stop).toBe(90);expect(row().paper.qty).toBe('0.6');
 size='100';await tick(100);expect(row().paper.qty).toBe('0.6');
 await tick(89);expect(row().paper.qty).toBe('0')
});
it('网格-3/5/8/18 同距离选低价，出界不移动区间，最后一档后无买单',async()=>{
 const row=await open('grid',{lower:85,upper:125,amount:1000,market:'spot',direction:'long',grids:4,spacing:'arithmetic'});
 expect(row().paper.blank).toBe(1);
 await tick(100);await tick(84);
 const p=row().paper;
 expect(p.points).toEqual(['85','95','105','115','125']);
 expect(p.blank).toBe(0);expect(p.orders.every((o:any)=>o.side===-1)).toBe(true);
 expect(+p.floating).toBeLessThan(0);
 expect(s.watch.inbox().some((x:any)=>x.msg.includes('离开区间'))).toBe(true)
});
it('补仓-3/6 最后一档外的止损和启动时的全额占用',async()=>{
 const plan={firstAmount:100,addAmount:80,direction:'long',stepPct:5,maxAdds:3,takeProfitPct:5,rounds:1};
 await expect(open('dca',{...plan,stopLossPct:14})).rejects.toThrow('第 3 档');
 const row=await open('dca',{...plan,stopLossPct:20});
 expect(row().paper.cap).toBe('340');
 expect(+s.paper.balance().available).toBe(9660)
});
it('授权复核 · 首笔成交立刻保护，部分重启只补未成交份额',async()=>{
 const row=await open('grid',{lower:80,upper:120,amount:1000,grids:4,lowerStop:70,spacing:'arithmetic',direction:'long'});
 const expected=Number(row().paper.startLots);size='0.1';await tick(100);
 expect(Number(row().paper.stop)).toBe(70);
 expect(row().state).toBe('需要你处理');
 size='100';s.paper.command(row(),'resume');await tick(100);
 expect(Number(row().paper.qty)).toBeCloseTo(expected,6);
});
it('授权复核 · 中断后持仓和成交不符时拒绝恢复',async()=>{
 const row=await open('grid',{lower:80,upper:120,amount:1000,grids:4,lowerStop:70,spacing:'arithmetic',direction:'long'});
 await tick(100);failed=true;await tick(100);const d=row();d.paper.qty='8';d.rev++;b.save(d,'strategies');failed=false;
 await tick(100);expect(row().state).toBe('需要你处理');
});
it('授权复核 · 定投高于约定最高价跳过',async()=>{
 const row=await open('recurring',{market:'spot',amount:100,every:'hours',hours:1,times:2,maxPrice:90});
 await tick(100,row().paper.due-time);expect(+row().paper.qty).toBe(0);
});
it('复核 · 分批减仓首期保留余额',async()=>{
 const a=await open('order',{amount:500,orderType:'market',action:'open_long',kind:'single'});
 await tick(100);const initial=+a().paper.qty;
 const row=await open('order',{amount:500,action:'close',kind:'twap',durationMinutes:5},'two');
 await tick(100);expect(+row().paper.qty).toBeGreaterThan(0);expect(+row().paper.qty).toBeLessThan(initial)
});
it('复核 · 限价卖出不抢跑',async()=>{
 await open('order',{amount:500,orderType:'market',action:'open_long',kind:'single'});
 await tick(100);const row=await open('order',{amount:500,action:'close',kind:'single',orderType:'limit',limitPrice:120},'two');
 await tick(100);expect(+row().paper.qty).toBe(5)
});

it.each(['flatten','stop'])('保护操作 %s 不受开单计数阻塞',async op=>{
 const row=await open('order',{amount:100,orderType:'market',action:'open_long',kind:'single',stopLossPct:10});
 await tick(100);const d=row();expect(+d.paper.qty).toBe(1);
 d.paper.starts=Array.from({length:30},(_,i)=>time-i*100);
 d.rev++;b.save(d,'strategies');
 if(op==='flatten')b.tx(()=>s.paper.command(row(),'flatten'));
 await tick(80);expect(+row().paper.qty).toBe(0);
});
it('等待模拟现货平仓时不能提前撤止损',async()=>{
 const row=await open('order',{amount:95,market:'spot',kind:'single',orderType:'limit',action:'buy',limitPrice:95,stopLossPct:10});
 await tick(94);const stop=row().paper.stop;expect(+stop).toBeGreaterThan(0);
 b.tx(()=>s.paper.command(row(),'flatten'));failed=true;await tick(81);
 expect(row().paper.stop).toBe(stop);
});
it('超过百条历史时也能取得最早未平仓的持仓摘要',async()=>{
 const row=await open('order',{amount:100,orderType:'market',action:'open_long',kind:'single',stopLossPct:10});
 await tick(100);expect(+row().paper.qty).toBe(1)
 for(let i=0;i<101;i++)b.save({id:'past'+i,rev:1,state:'已结束'},'strategies');
 const x:any=await s.control({op:'events'})
 expect(x.items.find((v:any)=>v.id==='one')?.paper.qty).toBe('1')
});
it('中性网格多仓回零后空仓使用上止损',async()=>{
 const row=await open('grid',{lower:80,upper:120,grids:4,amount:1000,lowerStop:70,upperStop:130,direction:'neutral',spacing:'arithmetic'});
 for(const price of [100,89,101,111])await tick(price)
 expect(Number(row().paper.qty)).toBeLessThan(0);expect(+row().paper.stop).toBe(130)
});
it('附带止损的一次性规则不能在再次穿越时补买',async()=>{
 const row=await open('rule',{amount:100,direction:'long',action:'open',conditions:[{metric:'price',compare:'below',value:98}],join:'all',times:1,stopLossPrice:90});
 for(const price of [100,97,100,96])await tick(price)
 expect(s.paper.recent([row()],'fills')).toHaveLength(1);expect(+row().paper.stop).toBe(90)
});

it('冷启动后首次行情核对已有成交，缺失则不允许增仓',async()=>{
 const row=await open('order',{amount:100,orderType:'market',action:'open_long',kind:'single',stopLossPct:10})
 await tick(100);b.db.exec('DELETE FROM fills');s=new Strategy(b,feed,undefined,depth);await tick(100)
 expect(row().paper.disputed).toBe(true);expect(row().state).toBe('需要你处理')
})
it('V7 盈亏曲线在现有模拟库增表，20 分钟一次，重启不补造、90 天清理',async()=>{
 b.db.exec('DROP TABLE paper_curve')
 s=new Strategy(b,feed,undefined,depth)
 expect(s.paper.curve()).toEqual([])
 await open('order',{kind:'single',action:'open_long',orderType:'limit',limitPrice:80,amount:100})
 s.paper.sample(t0)
 expect(s.paper.curve()).toEqual([{stamp:t0,total:'0'}])
 const next=new Strategy(b,feed,undefined,depth)
 next.paper.sample(t0+1199999);expect(next.paper.curve()).toHaveLength(1)
 next.paper.sample(t0+1200000);expect(next.paper.curve()).toHaveLength(2)
 vi.setSystemTime(t0+91*86400000)
 next.paper.sample(Date.now())
 expect(next.paper.curve()).toEqual([{stamp:Date.now(),total:'0'}])
 expect(b.db.prepare('SELECT count(*) n FROM paper_curve').get()?.n).toBe(1)
 expect(b.list('strategies')).toHaveLength(1)
})

it('换保护策略采用本次确认的止损价',async()=>{
 const prev=await open('order',{amount:100,orderType:'market',action:'open_long',kind:'single',stopLossPrice:90})
 await tick(100);s.paper.command(prev(),'stop')
 const row=await open('order',{action:'close',kind:'protect',stopLossPrice:97},'p2')
 await tick(96);expect(+row().paper.qty).toBe(0);expect(row().next).toContain('止损')
})
it('限价减仓不能穿过用户限价，后续只补剩余量',async()=>{
 let bids=[['100','80']]
 s=new Strategy(b,feed,undefined,async()=>({bids,asks:bid()}))
 await open('order',{amount:500,orderType:'market',action:'open_long',kind:'single'})
 await tick(100)
 const row=await open('order',{action:'close',kind:'single',orderType:'limit',limitPrice:120,closePct:60},'p2')
 bids=[['119.8','10']];await tick(120.1);expect(+row().paper.qty).toBe(5)
 bids=[['120.1','1'],['119.8','10']];await tick(120.1);expect(+row().paper.qty).toBe(4)
 bids=[['121','10']];await tick(121);expect(+row().paper.qty).toBe(2)
})
it('无法平掉的现货零头不报平仓成功',async()=>{
 const row=await open('order',{market:'spot',amount:20,orderType:'market',action:'buy',kind:'single'})
 await tick(100);s.paper.command(row(),'flatten');await tick(30)
 expect(+row().paper.qty).toBeGreaterThan(0);expect(row().next).toContain('零头')
})
it('授权恢复后补仓档位重建，不补已成交档',async()=>{
 const row=await open('dca',{firstAmount:100,addAmount:100,direction:'long',stepPct:5,maxAdds:2,takeProfitPct:2,stopLossPct:20,rounds:2})
 await tick(100)
 const expire=()=>{const d=row();d.paper.orders=[];d.state='已暂停';d.rev++;b.save(d,'strategies');s.paper.command(row(),'resume')}
 expire();await tick(94);expect(row().paper.index).toBe(2)
 expire();await tick(96);await tick(94);expect(row().paper.index).toBe(2)
 await tick(89);expect(row().paper.index).toBe(3)
})


it.each(['flatten','stop'])('规则条件取不到也必须执行保护 %s',async op=>{
 const row=await open('rule',{amount:100,direction:'long',action:'open',conditions:[{metric:'price',compare:'below',value:98}],join:'all',times:2,stopLossPrice:90})
 await tick(100);await tick(95);expect(+row().paper.qty).toBeGreaterThan(0)
 vi.spyOn(s.watch,'evaluate').mockRejectedValue(Error('合成历史行情不可用'))
 if(op==='flatten')s.paper.command(row(),'flatten')
 await tick(op==='flatten'?93:85)
 expect(+row().paper.qty).toBe(0)
})
it('定投重试间隔不阻挡平仓',async()=>{
 const row=await open('recurring',{market:'spot',amount:100,every:'hours',hours:1,times:2})
 size='0.5';await tick(100,row().paper.due-time);expect(+row().paper.qty).toBeGreaterThan(.4)
 s.paper.command(row(),'flatten');await tick(100)
 expect(+row().paper.qty).toBeLessThan(.0001)
})


it('联动不能把已结束或正在退出的策略变成可恢复',async()=>{
 const row=await open('order',{amount:100,orderType:'market',action:'open_long',kind:'single'})
 await tick(100);expect(row().state).toBe('已结束')
 expect(()=>s.paper.command(row(),'pause')).toThrow()
 s.paper.command(row(),'flatten');expect(()=>s.paper.command(row(),'pause')).toThrow()
 expect(row().state).toBe('正在停止')
})


it('现货-10 止损后不可卖零头保留并明确提示，不能再次触发保护',async()=>{
 const row=await open('dca',{market:'spot',firstAmount:50,addAmount:40,direction:'long',stepPct:4,maxAdds:2,takeProfitPct:3,stopLossPct:15,rounds:1})
 await tick(100);await tick(80)
 const r=row()
 expect(r.state).toBe('已结束')
 expect(+r.paper.qty).toBeGreaterThan(0)
 expect(r.next).toContain('零头')
 expect(r.paper.stop).toBeFalsy()
 await tick(79)
 expect(row().state).toBe('已结束')
 expect(row().paper.qty).toEqual(r.paper.qty)
})


it('V34 daily mark and parameter revision stay independent, history strictly follows source',async()=>{
 const get=await open('order',{kind:'single',action:'open_long',amount:'30',amountType:'position',orderType:'market',stopLossPrice:'80'})
 await tick(100);await tick(102)
 expect(+get().paper.today).toBeCloseTo(+get().paper.net,6)
 const history=vi.fn(async()=>({bars:[{start:0,end:1,high:'3',low:'1',close:'2',volume:'5'}]}))
 const x=new Strategy(b,feed,history,depth)
 expect((await x.control({op:'chart',id:get().id,rev:get().rev}) as any).bars[0].close).toBe('2')
 expect(history).toHaveBeenCalledOnce()
 expect(get().parameterVersion??1).toEqual(1)
})

it('界面 50 条以后仍可取余下数据，模型仍限制在 20 条',()=>{
 const add=b.db.prepare('INSERT INTO fills VALUES(?,?,?,?)')
 for(let i=1;i<=123;i++)add.run(String(i),'one',t0+i,'{}')
 const rows=[{id:'one'}]
 expect(s.paper.recent(rows,'fills')).toHaveLength(50)
 expect(s.paper.recent(rows,'fills',20)).toHaveLength(20)
 expect(s.paper.recent(rows,'fills',-1)).toHaveLength(123)
})

it('恢复估算只读成交账本，过期或错账不允许确认',async()=>{
 const row=await open('grid',{lower:80,upper:120,amount:1000,market:'spot',direction:'long',grids:4,spacing:'arithmetic'})
 await tick(100)
 b.tx(()=>s.paper.command(row(),'pause'))
 const before=JSON.stringify(row())
 const input={op:'resumePreview',id:'one',rev:row().rev}
 const count=()=>b.db.prepare('SELECT count(*) n FROM fills').get()!.n
 const n=count()
 mark=89;time+=3000;vi.setSystemTime(time)
 const result=await s.control(input)
 expect(result.mark).toEqual('89')
 expect(result.count).toBeGreaterThanOrEqual(1)
 expect(Number(result.qty)).toBeGreaterThan(0)
 expect(count()).toBe(n);expect(JSON.stringify(row())).toBe(before)
 vi.setSystemTime(time+20000);await expect(s.control(input)).rejects.toThrow()
 vi.setSystemTime(time)
 b.db.prepare("UPDATE fills SET detail=json_set(detail,'$.qty','10')").run()
 await expect(s.control(input)).rejects.toThrow()
})
