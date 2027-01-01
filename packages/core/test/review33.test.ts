// Claude 对 0.15.1 的复查用例。放进 packages/core/test/ 运行。
// 修复之前全部失败，修复之后全部通过。只描述结果，不限定做法。断言不能改低。
import {it,expect,vi,afterEach} from 'vitest'
import D from 'decimal.js'
import {fixture} from './sim15.js'
import {Session,draftDigest} from '../src/trade/session.js'
import {defaults} from '../src/trade/types.js'
import {compile,advance,type Tick} from '../src/strategy/program.js'
import {Book} from '../src/strategy/book.js'
import {Strategy} from '../src/strategy/engine.js'

afterEach(()=>{vi.useRealTimers()})
type F=ReturnType<typeof fixture>
// 请求没有送达平台：本机收不到回复，平台上也查不到
function lose(f:F,purpose:string,times=1){
 const place=f.api.place.bind(f.api)
 f.api.place=async(g,r,s)=>{if(r.intent.purpose===purpose&&times-->0)throw Error('lost');return place(g,r,s)}
}
const covered=(f:F)=>[...f.broker.db.rows('s1')].filter(r=>r.intent.purpose==='protect'&&f.remote.get(r.id)?.state==='pending').reduce((a,r)=>a.add(r.intent.qty),new D(0)).toString()
async function pass(f:F,seconds:number){
 let last:unknown
 for(let t=0;t<seconds;t+=5){f.state.now+=5000;last=await f.broker.reconcile('s1').catch((e:Error)=>e.message)}
 return last
}
function spot(){
 const f=fixture('binance',':memory:',true)
 Object.assign(f.grant,{market:'spot'});f.broker.db.limits('crypto',[500,2000,200,3,10]);f.broker.confirm(f.grant)
 return f
}
it('R1 止损请求没送到，20 秒内必须重新挂上或者平掉',async()=>{
 const f=fixture('binance');lose(f,'protect')
 await f.broker.submit(f.intent).catch(()=>{})
 const ok=await pass(f,20)
 expect(f.state.qty==='0'||covered(f)===f.state.qty).toBe(true)
 expect(ok).toBe(true)
})
it('R2 现货卖出没送到，止损要恢复，再点平仓要能成功',async()=>{
 const f=spot();await f.broker.submit(f.intent);lose(f,'reduce')
 await f.broker.manage('s1','close').catch(()=>{})
 await pass(f,40)
 expect(f.state.qty==='0'||covered(f)===f.state.qty).toBe(true)
 if(f.state.qty!=='0')await f.broker.manage('s1','close')
 expect(f.state.qty).toBe('0')
})
it('R3 合约平仓没送到，再点平仓要能成功并结束',async()=>{
 const f=fixture('okx');await f.broker.submit(f.intent);lose(f,'reduce')
 await f.broker.manage('s1','close').catch(()=>{});await pass(f,40)
 if(f.state.qty!=='0')await f.broker.manage('s1','close')
 await pass(f,10)
 expect(f.state.qty).toBe('0');expect(f.broker.db.ended('s1')).toBe(true)
})
it('R4 新止损已经挂好，旧止损撤单没送到，不能因此卖掉持仓',async()=>{
 const f=fixture('binance');await f.broker.submit(f.intent);lose(f,'cancel')
 await f.broker.submit({...f.intent,round:1}).catch(()=>{})
 expect(f.calls.filter(c=>c.intent.purpose==='reduce')).toHaveLength(0)
 await pass(f,40)
 expect(f.state.qty).toBe('4');expect(covered(f)).toBe('4')
})
it('R5 用户在平台上自己平仓，策略要结束，标的要能再用',async()=>{
 const f=fixture('binance');await f.broker.submit(f.intent);f.state.qty='0'
 await pass(f,30)
 expect(f.broker.db.ended('s1')).toBe(true);expect(covered(f)).toBe('0')
 expect(()=>f.broker.confirm({...f.grant,strategy:'s2'})).not.toThrow()
})
it('R6 一个平台对不上，不能影响另一个平台开单',async()=>{
 const a=fixture('binance',':memory:',true),b=fixture('okx',':memory:',true)
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(a.state.now)
 const db=a.broker.db,s=new Session(db,true,()=>{})
 await s.control({op:'ticket',value:{state:'ACTIVE',device:'d'.repeat(32),features:['binance'],deadline:null,offlineUntil:a.state.now+1e9,floor:a.state.now}})
 await s.control({op:'limits',value:{group:'crypto',limits:[...defaults.crypto]}})
 for(const [f,p] of [[a,'binance'],[b,'okx']] as const){
  f.grant.environment='demo';f.grant.strategy=p;f.intent.strategy=p
  db.set('trial/'+p+'/demo/'+f.grant.account,{phase:'done',ref:'x'})
  s.restore({platform:p,environment:'demo',account:f.grant.account,api:f.api,destroy(){}})
  f.grant.hash=draftDigest(f.grant)
 }
 await s.poll(true)
 await s.control({op:'confirm',value:a.grant});await s.intent(a.intent)
 a.api.position=async()=>{throw Error('offline')} // 币安这时连不上
 await s.poll(true).catch(()=>{})
 await s.control({op:'confirm',value:b.grant})
 expect((await s.intent(b.intent)).state).toBe('filled')
})
it('R7 订单成交、止损挂好之后取不到行情，返回的仍然是成交',async()=>{
 const f=fixture('binance'),snap=f.api.snapshot.bind(f.api),place=f.api.place.bind(f.api);let fail=false
 f.api.place=async(g,r,s)=>{const x=await place(g,r,s);if(r.intent.purpose==='protect')fail=true;return x}
 f.api.snapshot=async g=>{if(fail){fail=false;throw Error('blip')}return snap(g)}
 expect((await f.broker.submit(f.intent)).state).toBe('filled')
})
it('R8 定投迟到超过 30 分钟要跳过',()=>{
 const at=Date.now(),p=compile('recurring',{amount:50,every:'day',time:'09:30',times:12},at)
 const t:Tick={id:'x',rev:1,symbol:'BTC',program:p,cursor:{index:3,next:at-5*3600000},at,side:'buy',price:'100',step:'0.001',tick:'0.01',minimum:'5',qty:'1',stop:'1',leverage:1,used:'150'}
 expect(advance(t).order).toBeUndefined()
 expect(advance({...t,cursor:{index:3,next:at-10*60000}}).order).toBeDefined()
})
it('R9 平时的说法要能在平台上下单',async()=>{
 const book=new Book(':memory:')
 try{
  const s=new Strategy(book,async(f:any)=>({mark:'100',at:Date.now(),source:f.source??'hyperliquid',tick:'0.01',step:'0.001',minimum:'5',maxLeverage:50}) as any)
  const perp={kind:'single',action:'open_long',symbol:'ETH',market:'perp',amount:100,leverage:1,orderType:'market'}
  const run=async(f:object,line:string)=>{const d:any=await s.make('order',f,'s',[line]);return s.tradeDraft(d.draftId??d.id,d.rev)}
  await expect(run({...perp,stopLossPct:5},'永续市价买 100U ETH，1 倍，止损 5%')).resolves.toBeTruthy()
  await expect(run({kind:'single',action:'buy',symbol:'ETH',market:'spot',amount:100,orderType:'market'},'现货市价买 100U ETH')).resolves.toBeTruthy()
  await expect(run(perp,'永续市价买 100U ETH，1 倍')).rejects.toThrow(/止损/)
 }finally{book.close()}
})
