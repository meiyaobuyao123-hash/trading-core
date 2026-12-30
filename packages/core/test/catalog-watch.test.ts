import {Entitlement} from '../src/strategy/entitlement.js';
import {it,expect,afterEach,beforeEach,vi} from 'vitest';
import {Book} from '../src/strategy/book.js';
import {Strategy} from '../src/strategy/engine.js';
import {prepare} from '../src/strategy/paper.js';
import {Monitor} from '../src/market/catalog/monitor.js';
import {Wire} from '../src/market/catalog/wire.js';
import {fixture} from './frozen.js';
const f={source:'binance',symbol:'TSLAUSDT',market:'perp',metric:'price',compare:'above',value:100};
const packet=(args:any)=>({lines:['记下测试'],args,session:'unit'});
let b:Book,st:Strategy,tick:any;
beforeEach(()=>{
 vi.useFakeTimers();vi.setSystemTime(Date.UTC(2026,11,28,15));
 tick={source:'binance',symbol:'TSLAUSDT',identity:'a',session:'regular',kind:'stock',mark:'90',size:0,sampleAt:1};
 b=new Book(':memory:');st=new Strategy(b,async()=>({...tick,at:Date.now()}))
});
afterEach(()=>{b.close();vi.useRealTimers()});
async function start(more={}){
 const row:any=await st.request('draft_alert',packet({...f,...more}));expect(row.state).toBe('待确认');
 await st.control({op:'confirm',id:row.id,rev:row.rev});return row.id
}
async function sample(props:any){
 vi.setSystemTime(Date.now()+2500);Object.assign(tick,props);await st.watch.cycle();
}
it.each(['grid','recurring','dca','order','rule'])('禁止交易草稿、禁止绕过起草直接交给引擎 %s',async kind=>{
 for(const fields of [{source:'binance',symbol:'BTC'},{symbol:'TSLAUSDT'},{kind:'stock',symbol:'TSLA'}]){
   const v:any=await st.request('draft_'+kind,packet(fields));
   expect(v.next).toContain('策略目前只支持 Hyperliquid 的加密货币');
   expect(()=>prepare({kind,fields},tick,Date.now())).toThrow('策略目前只支持 Hyperliquid 的加密货币')
 }
});
it('股票代币需两次不同采样，首次后 10 秒内再满足',async()=>{
 await start({market:'spot',symbol:'TSLABUSDT'});
 await sample({mark:'102',sampleAt:2});expect(st.watch.inbox()).toHaveLength(0);
 await sample({});expect(st.watch.inbox()).toHaveLength(0);
 await sample({sampleAt:3});expect(st.watch.inbox()).toHaveLength(1)
});
it('交易时间缺失暂停，复市后再触发，收盘时不发',async()=>{
 const id=await start({regularHoursOnly:true});
 await sample({session:'closed',mark:'111'});expect(st.watch.inbox()).toHaveLength(0);
 await sample({session:null});expect(b.get(id,'strategies').state).toBe('已暂停');
 await sample({session:'regular'});expect(b.get(id,'strategies').state).toBe('运行中');
 await sample({});expect(b.get(id,'strategies').state).toBe('已结束')
});
it('复牌只恢复一次，下线或品种变更结束',async()=>{
 const id=await start();
 await sample({status:'已暂停'});expect(b.get(id,'strategies').state).toBe('已暂停');
 await sample({status:undefined});const rev=b.get(id,'strategies').rev;
 await sample({});expect(b.get(id,'strategies').rev).toBe(rev);
 await sample({identity:'b'});expect(b.get(id,'strategies').state).toBe('已结束')
});
it('拒绝无效指标，币种忽略开盘限制并给出说明',async()=>{
 for(const metric of ['funding_hourly','open_interest_1h','position_pnl','liquidation_distance']){
  const row:any=await st.request('draft_alert',packet({...f,metric,market:'spot'}));expect(row.ok).toBe(false)
 }
 tick.kind='crypto';
 const r:any=await st.request('draft_alert',packet({...f,regularHoursOnly:true}));
 expect(r.fields.regularHoursOnly).toBe(false);expect(r.warnings.join('')).toContain('忽略')
});
it('30 条合约提醒共用一次全量快照和一份时间表',async()=>{
 const paths:string[]=[];
 const m=new Monitor(new Wire(async u=>{
   const url=new URL(String(u));paths.push(url.pathname);
   const v=fixture(u);
   if(url.pathname.endsWith('premiumIndex')){expect(url.search).toBe('');v.forEach((r:any)=>r.time=Date.now())}
   return Response.json(v)
 }));
 const table=await m.catalog.get('usdm',new AbortController().signal,true);
 const targets=table.rows.filter(p=>p.kind==='stock'&&p.status==='TRADING').slice(0,30);
 const got=await Promise.all(targets.map(r=>m.sample({symbol:r.symbol,market:'perp'})));
 expect(got).toHaveLength(30);expect(paths.filter(p=>p.endsWith('premiumIndex'))).toHaveLength(1);
 expect(paths.filter(p=>p.endsWith('tradingSchedule'))).toHaveLength(1);
 expect(m.wire.usage()[0].used).toBeLessThan(480)
});
it('判断到期遇拆股无法核对',async()=>{
 const v:any=await st.request('journal_add',packet({source:'binance',market:'perp',symbol:'TSLAUSDT',direction:'long',basis:'合成测试'}));
 expect(v.ok).toBe(true);
 tick.exRight=true;vi.setSystemTime(Date.now()+86400000);
 await st.journal.check();
 const report=st.journal.report(st.journal.rows());
 expect(report.judged).toBe(0);expect(report.items[0].next).toBe('无法核对')
})

it.each(['perp','spot'])('币安 %s 草稿穷举九种行情与两种账户指标',async market=>{
 for(const metric of ['price','change_24h','change_window','funding_hourly','open_interest_1h','rsi14','ema20_cross','ema50_cross','volume_ratio','position_pnl','liquidation_distance']){
  const fields:any={...f,market,metric,symbol:market==='perp'?'TSLAUSDT':'TSLABUSDT'};
  if(metric==='change_window')fields.window='1h';
  if(metric.startsWith('ema'))delete fields.value;
  const row:any=await st.request('draft_alert',packet(fields));
  const allowed=!['position_pnl','liquidation_distance'].includes(metric)&&!(market==='spot'&&['open_interest_1h','funding_hourly'].includes(metric));
  if(allowed)expect(row.state,metric).toBe('待确认');
  else {expect(row.ok).toBe(false);expect(row.next).toMatch(/现货没有|不提供账户/)}
 }
});
it.each(['品种下线或更名','无价格'])('判断到期遇到%s也不能按错误方向结算',async status=>{
 const r:any=await st.request('journal_add',packet({source:'binance',market:'perp',symbol:'TSLAUSDT',direction:'long',basis:'合成测试'}));
 expect(r.ok).toBe(true);
 if(status==='无价格')delete tick.mark;
 else tick.status=status;
 vi.setSystemTime(Date.now()+86400000);
 await st.journal.check();
 const report=st.journal.report(st.journal.rows());
 expect(report.judged).toBe(0);expect(report.items[0].next).toBe('无法核对')
});

it.each(['perp','spot'])('币安 %s 断线期间的成交价极值不能冒充标记价或两次连续采样',async market=>{
 const startAt=Date.now();
 const alert={market,symbol:market==='perp'?'TSLAUSDT':'TSLABUSDT'};
 let reads=0;
 st=new Strategy(b,async()=>({...tick,at:Date.now()}),async()=>{
   reads++;
   return {bars:[{start:startAt+60000,end:startAt+119999,high:'110',low:'89',close:'90',volume:'2'}]}
 });
 const id=await start(alert);
 vi.setSystemTime(startAt+180000);
 await sample({mark:'90',sampleAt:2});
 expect(reads).toBeGreaterThan(0);
 expect(b.get(id,'strategies').state).toBe('运行中');
 expect(st.watch.inbox()[0]?.msg).toContain('无法确认');
 expect(b.get(id,'strategies').lastTrigger).toBeUndefined();
 await sample({mark:'105',sampleAt:3});
 if(market==='spot'){
   expect(b.get(id,'strategies').state).toBe('运行中');
   await sample({mark:'106',sampleAt:4})
 }
 expect(b.get(id,'strategies').state).toBe('已结束')
});

function licensing(){
 const access=new Entitlement();
 const install=(device:string,features=['binance'])=>{
  access.update({state:'ACTIVE',floor:Date.now(),deadline:null,offlineUntil:Date.now()+86400000,device:device.repeat(32),features});
  st.attach(access);
 };
 install('a');
 return install;
}
it('跨设备有未决操作时拒绝恢复，核对后复用当前版本，旧卡不能恢复',async()=>{
 const install=licensing(),id=await start();
 const first=b.get(id,'strategies');
 install('b');
 const moved=b.get(id,'strategies');
 expect(moved).toMatchObject({state:'已暂停',deviceReview:true});
 const resume=(rev:number)=>st.control({op:'resume',id,rev});
 await expect(resume(first.rev)).rejects.toThrow('最新状态');
 expect(b.get(id,'strategies').deviceReview).toBe(true);
 moved.rev++;
 b.save({...moved,pending:'stop'},'strategies');
 await expect(resume(moved.rev)).rejects.toThrow('原设备委托');
 await st.control({op:'cancelPending',id,rev:moved.rev});
 await expect(resume(b.get(id,'strategies').rev)).resolves.toMatchObject({state:'运行中'});
 expect(b.get(id,'strategies').deviceReview).toBeUndefined();
});
it('跨设备仍有模拟委托时禁止恢复，不能改动本地副本',async()=>{
 const install=licensing(),id=await start();
 install('b');
 const moved=b.get(id,'strategies');
 moved.rev++;
 b.save({...moved,paper:{orders:[{id:'pending-order'}]}},'strategies');
 await expect(st.control({op:'resume',id,rev:moved.rev})).rejects.toThrow('原设备委托');
 expect(b.get(id,'strategies')).toMatchObject({deviceReview:true,state:'已暂停',paper:{orders:[{id:'pending-order'}]}});
});
it('先有草稿和已确认提醒再撤模块，两个入口都拒绝，恢复后需要手动操作',async()=>{
 const install=licensing(),id=await start();
 const draft:any=await st.request('draft_alert',packet({...f,value:123}));
 const confirm=()=>st.control({op:'confirm',id:draft.id,rev:draft.rev});
 install('a',[]);
 await expect(confirm()).rejects.toThrow('模块未开通');
 await expect(st.control({op:'resume',id,rev:b.get(id,'strategies').rev})).rejects.toThrow('模块未开通');
 expect((await st.request('draft_alert',packet(f))).ok).toBe(false);
 install('a');
 expect(b.get(id,'strategies').state).toBe('已暂停');
 await expect(st.control({op:'resume',id,rev:b.get(id,'strategies').rev})).resolves.toMatchObject({state:'运行中'});
});
it('股票提醒切换正常开盘时段必须作废旧确认，普通币不能借用此选项',async()=>{
 licensing();
 const a:any=await st.request('draft_alert',packet({...f,regularHoursOnly:false}));
 const toggle=(d:any)=>st.control({op:'toggleHours',id:d.id,rev:d.rev});
 const v=await toggle(a);
 expect(v.fields.regularHoursOnly).toBe(true);
 await expect(toggle(a)).rejects.toThrow('更新');
 expect((await toggle(v)).fields.regularHoursOnly).toBe(false);
 tick.kind='crypto';tick.symbol='BTCUSDT';
 const coin:any=await st.request('draft_alert',packet({...f,symbol:tick.symbol}));
 await expect(toggle(coin)).rejects.toThrow('不适用');
});
