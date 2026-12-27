import {describe,it,expect,vi,afterEach} from 'vitest';
import {Book} from '../src/strategy/book.js';
import {Strategy} from '../src/strategy/engine.js';
import {validate} from '../src/strategy/validate.js';
import {preview,level} from '../src/strategy/preview.js';
import {human} from '../src/strategy/evidence.js';
import {schedule,checkLimits,PaperDepth} from '../src/strategy/execution.js';
import D from 'decimal.js';
const tick=(mark=100)=>({mark:String(mark),source:'hyperliquid',at:Date.now(),size:3,max:30});
const base={symbol:'ETH',market:'perp',action:'open_long',amount:100,orderType:'market'};
const quote=['做多 ETH 永续，本金 100 美元'];
const grid={symbol:'ETH',market:'perp',direction:'long',lower:90,upper:110,grids:10,amount:1000};
afterEach(()=>{vi.useRealTimers()});
describe('0.9.1',()=>{
 it('红线-4 只认可明确金额',()=>{
  expect(human({amount:500},'amount',['就按你说的 500'])).toBeTruthy();
  expect(human({amount:500},'amount',['行'])).toBeUndefined()
 });
 it('红线-5 对话-8 建议值和默认值分开',()=>{
  const v=validate('grid',grid,['ETH 做多，本金 1000 美元']);
  expect(v.sources.lower).toBe('AI 建议');expect(v.sources.spacing).toBe('默认值');
 });
 it('对话-11 杠杆金额需注明单位',()=>{
  const v=validate('order',{...base,leverage:2},['做多 ETH 永续，用 100 美元，2 倍']);
  expect(v.missing).toContain('amountType')
 });
 it('通用-1/2 保证金与名义金额不能混用',()=>{
  expect(validate('order',base,quote).fields.leverage).toBe(1);
  expect(preview('order',{...base,leverage:2},tick())).toMatchObject({capital:'100',notional:'200'});
  expect(preview('order',{...base,leverage:2,amountType:'position'},tick())).toMatchObject({capital:'50',notional:'100'})
 });
 it('通用-5 清算缓冲不足',()=>expect(()=>preview('order',{...base,leverage:10,stopLossPrice:91},tick())).toThrow('强平'));
 it('通用-6/7/8/9 双向取整、数量下取及最小金额',()=>{
  expect(level(new D('123.45678'),3,false,true).toString()).toBe('123.45');
  expect(level(new D('123.45678'),3,false,false).toString()).toBe('123.46');
  expect(preview('order',base,tick(37)).quantity).toBe('2.702');
  expect(()=>preview('order',{...base,amount:11},tick(37))).toThrow('11')
 });
 it('通用-11 市价滑点边界和未成交余量',()=>{
  const f=new PaperDepth().simulate(1,new D(2),new D(100),{asks:[['100.50','1'],['100.51','1']],bids:[]},.005);
  expect(f.length).toBe(1);expect(f[0].size.toNumber()).toBe(1)
 });
 it('通用-12/13 现货-8 基础费率和滑点风险',()=>{
  expect(preview('order',base,tick())).toMatchObject({makerFeePct:'0.015',takerFeePct:'0.045',slippagePct:'0.5'});
  expect(preview('order',{...base,market:'spot'},tick())).toMatchObject({makerFeePct:'0.04',takerFeePct:'0.07'});
  expect(validate('order',{...base,action:'buy',market:'spot'},['买入 100 美元']).warnings.join('')).toMatch(/休眠.*断网/)
 });
 it('止损-6/7 方向校验及百分比换算',()=>{
  expect(()=>preview('order',{...base,stopLossPrice:101},tick())).toThrow('止损');
  expect(preview('order',{...base,stopLossPct:10},tick()).onlineLoss).toEqual(preview('order',{...base,stopLossPrice:90},tick()).onlineLoss)
 });
 it.each([['分批-1','durationMinutes',4,10081],['移动-3','trailPct',.09,51],['网格-1','grids',1,201]] as const)('%s 参数区间外拒绝',(_,k,a,b)=>{
  for(const n of [a,b])expect(()=>validate(k==='grids'?'grid':'order',{symbol:'ETH',[k]:n},[])).toThrow()
 });
 it('网格-2 重合价格拒绝',()=>expect(()=>preview('grid',{...grid,upper:90.000001},tick())).toThrow());
 it('规则-5 定投-1 总投入乘以次数',()=>{
  for(const k of ['rule','recurring'])expect(preview(k,{...base,times:5},tick()).capital).toBe('500')
 });
 it('规则-6 无目标不能生成联动',()=>{
  expect(validate('rule',{symbol:'ETH',action:'pause_strategy',conditions:[{metric:'price',compare:'above',value:200}]},[]).missing).toContain('strategyId')
 });
 it('定投-5 春季跳时及秋季重复时刻',({skip})=>{
  const d=new Date(2026,2,8,0,0);
  if(d.getTimezoneOffset()===new Date(2026,2,8,12).getTimezoneOffset())return skip();
  const f={every:'day',time:'02:30'};
  expect(new Date(schedule(f,+d)).getHours()).toBe(3);
  expect(new Date(schedule(f,+d)).getMinutes()).toBe(0);
  const g={...f,time:'01:30'},first=schedule(g,+new Date(2026,10,1,0));
  expect(new Date(schedule(g,first)).getDate()).toBe(2)
 });
 it.each(['single','gross','leverage','loss','count'])('限额-1/2/3/4/5 单字段越界 %s',k=>{
  const l={single:30,gross:50,leverage:2,loss:100,count:10};
  const at={...l,loss:99};
  expect(checkLimits(l,at)).toEqual([]);expect(checkLimits(l,{...at,[k]:l[k as keyof typeof l]+1})).toHaveLength(1)
 });
 it.each([[100.5,10000,false],[100.51,0,true],[100,10001,false]] as const)('确认-3/4 偏离 %s 时延 %s',async (price,lag,review)=>{
  const b=new Book(':memory:');vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-27T00:00:00Z'));
  try{
   let q=tick();const s=new Strategy(b,async()=>q);
   const d:any=await s.request('draft_order',{args:base,lines:quote,session:'s'});
   q={...tick(price),at:Date.now()-lag};
   const p=s.control({op:'confirm',id:d.id,rev:d.rev});
   if(lag>10000)await expect(p).rejects.toThrow('行情中断');
   else expect(!!(await p as any).recheck).toBe(review)
  }finally{b.close()}
 });
 it('确认-5 不允许超出模拟余额',()=>{
  const b=new Book(':memory:');
  try{const s=new Strategy(b,async()=>tick());const f={...base,amount:11000};
   expect(()=>s.paper.activate({fields:f,kind:'order',preview:preview('order',f,tick())},tick(),'desktop')).toThrow('资金不足')
  }finally{b.close()}
 });
 it('模拟-7 不存在提升实盘的控制指令',async()=>{
  const b=new Book(':memory:');
  try{const s=new Strategy(b,async()=>tick());await expect(s.control({op:'promote'})).rejects.toThrow();expect(s.paper.rows()).toEqual([])}finally{b.close()}
 })
})

describe('卡片风险提示',()=>{
 const limit=(limitPrice:number)=>validate('order',{...base,orderType:'limit',limitPrice},quote,tick());
 it('单笔-1/2 立即成交和偏离提醒，超过五成阻止启动',()=>{
  expect(limit(110).warnings.join('')).toContain('立即');
  expect(limit(110).warnings.join('')).not.toContain('偏离');
  expect(limit(89).warnings.join('')).toContain('偏离');
  expect(()=>limit(151)).toThrow('50%');
  expect(()=>limit(50)).not.toThrow()
 });
 it('网格-9 区间下方启动做多必须说明初始买入',()=>{
  const v=validate('grid',{...grid,lower:120,upper:140},['做多 ETH 网格，本金 1000 美元'],tick());
  expect(v.warnings.join('')).toMatch(/一侧.*买入/)
 });
 it('止损-6 百分比换算成卡片价格并标注基准',()=>{
  expect(preview('order',{...base,stopLossPct:15},tick())).toMatchObject({stopPrice:'85',stopBasis:'100'})
 });
 it('分批-2 预计笔数、金额、间隔',()=>{
  expect(preview('order',{...base,kind:'twap',amount:330,durationMinutes:5},tick())).toMatchObject({slices:10,sliceAmount:'33',intervalSeconds:30})
 });
 it('定投-8 永续资金费月估算，现货无此费用',()=>{
  const f={symbol:'ETH',amount:100,times:3,every:'hours',hours:1,market:'perp'};
  expect(preview('recurring',f,{...tick(),hourlyPct:'0.01'}).monthlyFunding).toBe('21.60');
  expect(preview('recurring',{...f,market:'spot'},tick()).monthlyFunding).toBeUndefined();
 });
});

it('确认-9 切换市场生成新版本，旧确认不能重用',async()=>{
 const b=new Book(':memory:');try{
 const s=new Strategy(b,async()=>tick());
 const d:any=await s.request('draft_alert',{session:'s',lines:['到 105 提醒'],args:{symbol:'ETH',market:'spot',metric:'price',compare:'above',value:105}});
 const changed:any=await s.control({op:'switch',id:d.id,rev:d.rev});
 expect(changed.rev).toBe(d.rev+1);expect(b.get(d.id).fields.market).toBe('perp');
 await expect(s.control({op:'confirm',id:d.id,rev:d.rev})).rejects.toThrow('更新')
 }finally{b.close()}
});
it('证安-4 对话-6 交易工具不能切换环境或执行证券草稿',async()=>{
 const b=new Book(':memory:');try{
  const s=new Strategy(b,async()=>tick());
  for(const args of [{...base,environment:'live'},{...base,symbol:'US.MSFT',market:'us_stock'},{...base,market:'hk_stock',symbol:'HK.00700'}]){
   const d:any=await s.request('draft_order',{args,lines:quote,session:'s'});
   expect(d.ok).toBe(false)
  }
  expect(b.list('drafts')).toHaveLength(0)
 }finally{b.close()}
});
it('红线-3/6 对话-14 矛盾指令不能借用另一方向',()=>{
 expect(human({action:'open_short'},'action',['先做多还是做空'])).toBeUndefined();
 expect(human({action:'open_short'},'action',['做多'])).toBeUndefined();
 expect(human({amount:100},'amount',[])).toBeUndefined();
 expect(()=>validate('order',{...base,market:'spot'},['现货做空'])).toThrow()
});
it('通用-4 同一标的占用时拒绝第二策略，不改已有杠杆',()=>{
 const b=new Book(':memory:');try{
 const s=new Strategy(b,async()=>tick());
 const create=(id:string,leverage:number)=>{
 const fields={...base,leverage};
 b.tx(()=>s.paper.activate({session:'s',id,kind:'order',fields,preview:preview('order',fields,tick())},tick(),'desktop'))
 };
 create('a',2);expect(()=>create('b',3)).toThrow('同币种');expect(b.get('a','strategies').paper.leverage).toBe(2)
 }finally{b.close()}
});
it('限额-6 模型不能更改限额，未设置也绝不能打开实盘',async()=>{
 const b=new Book(':memory:');try{
 const s=new Strategy(b,async()=>tick());
 const r:any=await s.request('limits',{session:'s',args:{single:500},lines:[]});
 expect(r.ok).toBe(false);expect(s.paper.preferences()).toBeFalsy()
 }finally{b.close()}
});
it('止损-5 同一笔模拟持仓止盈后不得再被止损平仓',async()=>{
 const b=new Book(':memory:');try{
 vi.useFakeTimers();vi.setSystemTime(1700000000000);
 let m=100;
 const s=new Strategy(b,async()=>tick(m),undefined,async()=>({bids:[[String(m),'10']],asks:[[String(m),'10']]}));
 const fields={...base,stopLossPct:5,takeProfitPct:4};
 b.tx(()=>s.paper.activate({id:'order',session:'s',kind:'order',fields,preview:preview('order',fields,tick())},tick(),'desktop'));
 for(const next of [100,105,94]){
  m=next;vi.advanceTimersByTime(3000);await s.paper.cycle()
 }
 expect(s.paper.rows()[0].paper.qty).toBe('0');
 expect(s.paper.recent(s.paper.rows(),'fills')).toHaveLength(2)
 }finally{b.close()}
});

it('单笔-7 带保护的限价挂单明确睡眠期间部分成交风险',()=>{
 const warnings=validate('order',{...base,orderType:'limit',limitPrice:98,stopLossPrice:95},quote).warnings.join('');
 expect(warnings).toMatch(/睡眠.*部分成交.*止损/);
 expect(validate('order',{...base,orderType:'limit',limitPrice:98},quote).warnings.join('')).not.toMatch(/部分成交/)
});
it('现货-3 预览同时显示通用名对应的链上代币',()=>{
 const result=validate('order',{...base,market:'spot',action:'buy'},['买入 ETH 现货 100 美元'],{...tick(),asset:'UETH'});
 expect(result.warnings.join('')).toContain('ETH 现货（链上代币 UETH）')
});
