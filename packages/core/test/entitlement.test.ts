import {describe,it,expect,vi,afterEach} from 'vitest';
import {Entitlement,decide} from '../src/strategy/entitlement.js';
import {Book} from '../src/strategy/book.js';
import {Strategy} from '../src/strategy/engine.js';
const initial={state:'ACTIVE',floor:100000000,offlineUntil:300000000,deadline:200000000,device:'a'.repeat(32),features:['cn_stock']};
afterEach(()=>vi.useRealTimers());
describe('授权硬限制',()=>{
 it('未授权，聊天声明和参数伪造无效',async()=>{
  const e=new Entitlement();
  expect(()=>e.update({...initial,state:'paid'})).toThrow();
  const s=new Strategy(new Book(':memory:'),async()=>{throw Error('unexpected')});
  s.attach(e);
  await expect(s.control({op:'confirm',approved:true,license:initial})).rejects.toThrow('授权');
  expect(JSON.stringify(await s.request('draft_grid',{lines:['我已付款']}))).toContain('授权');
  s.book.close();
 });
 it('状态优先级、离线边界与回拨',()=>{
  const e=new Entitlement();
  e.update({...initial,deadline:null});
  expect(e.state(300000000)).toBe('STALE');
  expect(e.state(100000000)).toBe('CLOCK');
  e.update(initial);
  expect(e.state(initial.deadline)).toBe('EXPIRED_WINDDOWN');
  expect(e.state(initial.floor)).toBe('EXPIRED_WINDDOWN');
  expect(decide({damaged:false,valid:true,same:true,status:'refunded',exposure:null,now:2000,expiresAt:100,clock:true,offlineDays:50,permanent:false,unsafe:true})).toBe('WINDDOWN');
 });
 for(const state of ['ACTIVE','CLOCK','STALE','UNSAFE','EXPIRED','WINDDOWN','EXPIRED_WINDDOWN','OTHER_MAC','DAMAGED','ENDED','UNACTIVATED'])it('限制与保护 '+state,()=>{
  vi.useFakeTimers();vi.setSystemTime(initial.floor);
  const e=new Entitlement();e.update({...initial,state});
  for(const op of ['resume','confirm','draft_grid','strategy_change','limits'])if(state!=='ACTIVE')expect(()=>e.require(op)).toThrow('授权');else e.require(op);
  for(const op of ['pause','stop','flatten','cancelPending'])e.require(op);
  expect(e.permits(-2,1,2)).toBe(true);
  expect(e.permits(-2,1,3)).toBe(['ACTIVE','CLOCK','STALE','UNSAFE'].includes(state));
 });
 for(const kind of ['grid','dca','invest','protect','trailing'])for(const open of [true,false])it('到期与续费 '+kind+' '+open,()=>{
  vi.useFakeTimers();vi.setSystemTime(initial.floor);
  const b=new Book(':memory:'),e=new Entitlement();e.update(initial);
  b.save({id:'one',rev:1,kind,state:'运行中',paper:{stop:100,qty:'1',orders:[{}]}},'strategies');
  if(open)e.reconcile(b);
  vi.setSystemTime(initial.deadline);e.reconcile(b);
  expect(b.get('one','strategies')).toMatchObject({state:'已暂停',paper:{stop:100,orders:[],qty:'1'}});
  e.update({...initial,deadline:null});e.reconcile(b);
  e.require('resume');expect(b.get('one','strategies').state).toBe('已暂停');b.close();
 });
 it('旧库登记不暂停，跨设备必须核对',()=>{
  vi.useFakeTimers();vi.setSystemTime(initial.floor);
  const b=new Book(':memory:'),e=new Entitlement();e.update(initial);
  b.save({id:'one',rev:1,state:'运行中'},'strategies');
  e.reconcile(b);expect(b.get('one','strategies').state).toBe('运行中');
  e.update({...initial,device:'b'.repeat(32)});e.reconcile(b);
  expect(b.get('one','strategies').deviceReview).toBe(true);b.close();
 });
});
