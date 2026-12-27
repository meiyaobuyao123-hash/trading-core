import {it,expect} from 'vitest';
import {overview,sharing} from '../src/overview.js';
import {Adapter} from '../src/adapters.js';
import {hl,fixture,synthetic,usdm} from './fixtures.js';
const hidden='PRIVATE-CANARY';
const security={name:'示例证券',qty:4,cost:3,pnl:1,symbol:hidden,suffix:hidden};
const extra={opend:{state:'已连接',items:[{env:'live',positions:[security]},{env:'test',positions:[{name:hidden}]}]},fund:{items:[security]}};
const one={id:hidden,venue:'binance',kind:'usdm',environment:'test',alias:hidden,address:hidden,state:'connected'};
const data={connectionId:hidden,fetchedAt:Date.now(),accountIdentity:hidden,orders:[{id:hidden,market:'BTC',quantity:'0.7'}],balances:[{asset:'USDT',free:'13',id:hidden}],positions:[{market:'BTC',quantity:'3'}]};
const view:any={connections:[one],snapshots:[data]};
for(const v of [null,false,{}, {enabled:'yes'},{enabled:false,securities:true}]){
 it('默认拒绝 '+JSON.stringify(v),()=>{
  expect(sharing(v)).toEqual({enabled:false,securities:false});
  expect(overview(v,'all',view,extra)).toEqual({state:'没有打开'})
 });
}
for(const section of ['all','orders','balances','positions']){
 it('只披露 '+section,()=>{
  const out=overview({enabled:true},section,view,extra);
  expect(JSON.stringify(out)).not.toContain(hidden);expect(out.securities).toBeUndefined();
  expect(out.notice).toContain('条件单');
  for(const x of ['orders','balances','positions'])expect(x in out.accounts[0]).toBe(section===x||section==='all');
 });
}
it('二次同意后证券基金限四字段，排除模拟账户',()=>{
 const out=overview({enabled:true,securities:true},'all',view,extra);
 expect(out.securities.positions).toEqual([{name:security.name,qty:4,cost:3,pnl:1}]);expect(out.securities.funds).toEqual(out.securities.positions);
 expect(JSON.stringify(out)).not.toContain(hidden);
 expect(()=>overview({enabled:true},'keys',view)).toThrow();
});
it('超长截断及计数',()=>{
 const out=overview({enabled:true},'orders',{...view,snapshots:[{...data,orders:Array(1700).fill(data.orders[0])}]});
 expect(out.omitted).toBeGreaterThan(1);
 expect(out.omitted+out.accounts[0].orders.length).toBe(1700);
 expect(Buffer.byteLength(JSON.stringify(out))).toBeLessThan(16000);
});
for(const mode of ['unifiedAccount','portfolioMargin','futureMode']){
 it('抵押余额 '+mode,async()=>{
  const a=new Adapter(hl,'id');
  (a as any).info=async(type:string)=>type==='userAbstraction'?mode:type==='spotClearinghouseState'?{balances:[{coin:'USDC',total:'145',hold:'23'}]}:fixture('https://a/info',{body:JSON.stringify({type})});
  const s=await a.snapshot(new AbortController().signal);
  if(mode==='futureMode')expect(s.partial).toBe(true);
  else expect(s.balances).toEqual([expect.objectContaining({net:'145',free:'122'})]);
  expect(s.positions.length).toBe(1);
 })
}
it('币安 V3 缺失字段补录',async()=>{
 const a=new Adapter(usdm,'id',synthetic);
 (a as any).get=async(path:string)=>{
  if(path==='positionRisk')return [{symbol:'ETHUSDT',positionAmt:'-7'}];
  if(path==='account')return {assets:[]};
  if(path==='symbolConfig')return [{symbol:'ETHUSDT',marginType:'CROSSED',leverage:4}];
  return []
 };
 const s=await a.snapshot(new AbortController().signal);
 expect(s.positions[0]).toMatchObject({marginMode:'cross',leverage:'4'});
});
