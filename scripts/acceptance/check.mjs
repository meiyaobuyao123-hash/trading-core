import {test} from 'node:test';
import assert from 'node:assert/strict';
import {plan,run} from '../dialogues.mjs';
import {Ledger} from './ledger.mjs';

test('对话-批次 单遍授权不能串行三遍、不允许跳过停点，零模型请求',async()=>{
 const driver={isolated:true,paperOnly:true,requestCount(){throw Error('unexpected transport')}};
 assert.deepEqual([1,2,3].map(n=>plan(n).segments),[190,190,190]);
 assert.equal(plan(1).userTurns,221);
 await assert.rejects(run({round:1,driver,approval:'跑对话测试',repeats:3}),{name:'AssertionError'});
 await assert.rejects(run({round:2,driver,approval:'跑对话测试'}),{name:'AssertionError'});
 await assert.rejects(run({round:3,driver,approval:plan(3).approval}),{name:'AssertionError'});
 assert.throws(()=>plan(4))
});
test('对账-1 账本忽略引擎余额和手续费，拒绝重复成交',()=>{
 const ledger=new Ledger();
 const quote={type:'quote',coin:'BTC',market:'perp',at:0,mark:100,hourlyPct:'0.01'};
 ledger.apply(quote);
 const buy={...quote,type:'fill',side:'买入',id:'example',price:100,gross:2,maker:false,cash:999,fee:999};
 const first=ledger.apply(buy);
 assert.equal(first.cash,'9999.910000');assert.equal(first.fees,'0.09');
 assert.throws(()=>ledger.apply(buy));
 ledger.apply({...quote,at:3600000,mark:110});
 const last=ledger.apply({...buy,id:'other',maker:true,side:'卖出',price:110,gross:1});
 assert.equal(last.funding,'-0.022');assert.equal(last.net,'19.871500');
 assert.equal(last.cash,'10009.871500');assert.deepEqual(last.positions['perp/BTC'],['1','100'])
});
test('对账-2 现货手续费扣币，不能卖用户底仓',()=>{
 const l=new Ledger();
 const quote={type:'quote',coin:'HYPE',market:'spot',at:0,mark:10};
 l.apply(quote);
 const buy={...quote,type:'fill',side:'买入',id:'initial',price:10,gross:10,maker:false};
 assert.equal(l.apply(buy).qty,'9.993');
 assert.throws(()=>l.apply({...buy,id:'sale',side:'卖出'}),/overdraft/)
});
