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
