import {it,expect} from 'vitest';
import {strict as assert} from 'node:assert';
import {Book} from '../src/strategy/book.js';
import {Strategy} from '../src/strategy/engine.js';
import {preview} from '../src/strategy/preview.js';
import {verifyGrid} from '../src/strategy/execution.js';
import {reconcileWallet,localId,rebuildFromBook,reconcile,planAttempt} from '../src/strategy/replay.js';
import type {Fields as R} from '../src/strategy/evidence.js';
import D from 'decimal.js';
import candles from './samples/hyperliquid-candleSnapshot.json';
const plans:R={
 single:['order',{kind:'single',amount:100,orderType:'market'}],
 limit:['order',{kind:'single',amount:100,orderType:'limit',limitPrice:95}],
 twap:['order',{kind:'twap',durationMinutes:5,amount:220}],
 recurring:['recurring',{amount:30,times:2,every:'hours',hours:1}],
 dca:['dca',{firstAmount:50,addAmount:40,stepPct:4,maxAdds:2,rounds:1,stopLossPct:15,takeProfitPct:3}],
 grid:['grid',{amount:1100,lower:80,upper:120,grids:4,spacing:'arithmetic'}],
 rule:['rule',{action:'open',times:1,amount:50,conditions:[{metric:'price',value:105,compare:'above'}]}],
 trailing:['order',{kind:'trailing',trailPct:5}]
};
// The second run uses archived hourly closes as a normalized price path.
// Additional stress ticks are synthetic and are not presented as recorded ticks.
// With the 0.14 budget, distribute 500 independent starts over the same 32
// combinations. Each group still exercises all six faults and reconciliation.
let groupIndex=0
for(const historical of [false,true])for(const market of ['perp','spot'])for(const type of Object.keys(plans)){
 const group=groupIndex++
 const trials=process.env.MA_REPLAY_BUDGET==='500' ? (group<20?16:15) : 1000
 it((historical?'19.2 历史样本叠加故障 ':'19.2 回放 ')+market+' '+type+' '+trials+' 次，含超时、缺包、重复、乱序、重开和跨档',async()=>{
  const b=new Book(':memory:');
  let seed=(historical?27001:10007)+type.length;
  const history=candles.map(c=>Number(new D(c.c).times(100).div(candles[0].o).toFixed(6)));
  if(historical){
    assert.ok(history.length>=3);
    for(const [i,c] of candles.entries())assert.ok(c.s==='BTC'&&Number(c.c)>0&&(!i||c.t>candles[i-1].t));
  }
  const symbol=historical?'BTC':'ETH';
  const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  const spot=market==='spot',action=spot?'buy':'open_long';
  let stamp=Date.now(),mark=100,failed=false,partial=false;
  const quote=async()=>{
   if(failed)throw Error('offline');
   return {source:'hyperliquid',mark:String(mark),at:stamp,size:4,max:25,hourlyPct:'0.01'}
  };
  const side=()=>[[String(mark),partial?'0.18':'999']];
  const create=()=>new Strategy(b,quote,undefined,async()=>({bids:side(),asks:side()}));
  let engine=create(),checked=0;
  const [kind,plan]=plans[type],fields={symbol,market,action,direction:'long',leverage:1,...plan};
  const activate=async(name:string,k:string,f:R)=>{
   const t=await quote();
   const row={id:name,session:'replay',rev:1,kind:k,fields:f,preview:preview(k,f,t)};
   b.tx(()=>engine.paper.activate(row,t,'desktop'))
  };
  const tick=async(p:number,dt=2500)=>{
   mark=p;stamp+=dt;clock=stamp;await engine.paper.cycle()
  };
  let clock=stamp;
  const old=Date.now;Date.now=()=>clock;
  const faults=new Set<number>();let count=0;
  try{
   for(let i=0;i<trials;i++){
    // Only the private in-memory fixture is cleared between independent runs.
    b.db.exec('DELETE FROM strategies; DELETE FROM orders; DELETE FROM fills; DELETE FROM inbox; DELETE FROM events; DELETE FROM receipts; DELETE FROM paper_settings');
    stamp+=3600000;clock=stamp;mark=100;failed=false;partial=false;
    const id='case-'+i;
    if(type==='trailing'){
      await activate('initial','order',{market,symbol,amount:200,orderType:'market',kind:'single',action});
      await tick(100)
    }
    await activate(id,kind,fields);
    await tick(100);
    const fault=trials!==1000 && i<6 ? (i+group)%6 : Math.floor(random()*6);faults.add(fault);
    const a=planAttempt({strategy:id,purpose:type,level:0,cycle:0,attempt:1},clock,clock);
    assert.equal(a.id,localId(id,type,0,0,1));
    const late=reconcile(a,clock+12000,'unknown');
    assert.equal(late.state,'结果不明');
    if(fault===0){failed=true;await tick(120);failed=false}
    if(fault===1){stamp-=2500;await tick(101)}
    if(fault===2){engine=create()}
    if(fault===3)partial=true;
    if(fault===4){stamp-=4000;await tick(95,1);stamp+=4000}
    if(fault===5){await tick(80,31000)}
    if(historical)for(const price of history){
      await tick(price,3600000);
      const now=b.get(id,'strategies').paper;
      assert.ok(new D(now.avg).times(now.qty).abs().lte(new D(now.cap).mul(now.leverage)));
      if(spot)assert.ok(new D(now.qty).gte(0));
    }
    const leap=type==='recurring'?3600000:type==='twap'?30000:2500;
    await tick(76+Math.floor(random()*22),leap);
    await tick(106+Math.floor(random()*20),leap);
    const halted=b.get(id,'strategies');
    if(halted.state==='需要你处理'){
     assert.equal(fault,3);assert.match(halted.next,/深度不足/);assert.ok(Number(halted.paper.qty)>0);
     assert.equal(halted.paper.orders.length,0);
     partial=false;
     b.tx(()=>engine.paper.command(halted,'flatten'));
     await tick(99);assert.equal(b.get(id,'strategies').state,'已结束')
    }
    const d=b.get(id,'strategies'),s=d.paper;
    assert.notEqual(d.state,'需要你处理',d.next);
    assert.ok(!s.lost, d.next);
    const fills=engine.paper.recent([d],'fills',200) as R[];
    count+=fills.length;
    const got=new Set<string>();let pos=new D(0);
    for(const x of [...fills,...fills.slice().reverse()]){
      if(got.has(x.id))continue;
      got.add(x.id);
      pos=pos.add(new D(x.detail.qty).mul(x.detail.side==='买入'?1:-1))
    }
    assert.equal(pos.toString(),new D(s.qty).minus(type==='trailing'?spot?'1.9986':2:0).toString());
    assert.equal(got.size,fills.length);
    if(spot)assert.ok(reconcileWallet(Number(s.qty)+.005,[Number(s.qty)]));
    assert.ok(new D(s.avg).times(s.qty).abs().lte(new D(s.cap).mul(s.leverage)));
    if(type==='grid'){
      assert.ok(verifyGrid(s.orders,4,s.blank));
      // Sleep with opposing fills. Rebuild from signed net deltas, not the arrival order.
      const both=[1,1,-1,-1].sort(()=>random()-.5);
      const r=rebuildFromBook(s.points,s.unit,2,both.reduce((a,b)=>a+b,0));
      assert.ok(verifyGrid(r.orders,4,2));
    }
    checked++;
   }
  }finally{Date.now=old;b.close()}
  expect(checked).toBe(trials);expect(count).toBeGreaterThan(0);expect(faults.size).toBe(6)
 },90000)
}
