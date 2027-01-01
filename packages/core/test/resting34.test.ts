import {it,expect} from 'vitest'
import {lattice,nearest,addLines,gridSides,restingMove} from '../src/strategy/resting.js'
import {compile,type Tick} from '../src/strategy/program.js'
import D from 'decimal.js'
it('9.6 中性网格空线由平台净仓推算，唤醒后不能重复补单',()=>{
 const {lines,q}=lattice('90000','105000',20,'1000',1,'0.00001','0.1')
 const origin=nearest(lines,'95000')
 expect(q.toFixed()).toBe('0.00047')
 expect(lines[origin].toFixed()).toBe('95250')
 for(const [delta,bids] of [[0,7],[3,4],[-3,10],[7,0],[-13,20]]){
  const rows=gridSides(lines,q,origin,'0',q.mul(delta).toFixed())
  expect(rows.filter(r=>r.side==='buy')).toHaveLength(bids)
  expect(rows.filter(r=>r.side==='sell')).toHaveLength(20-bids)
  expect(new Set(rows.map(r=>r.level)).size).toBe(20)
 }
 expect(()=>gridSides(lines,q,origin,'0','0.00001')).toThrow()
 expect(nearest(lines,'94875')).toBe(6)
})
it('9.7 第一次成交后六档，以首价而非当前报价定位',()=>{
 const rows=addLines('3000',5,3,'100',1,'buy','0.0001','0.1')
 expect(rows.map(r=>r.price.toNumber())).toEqual([2910,2820,2730,2640,2550])
 expect(rows.map(r=>r.qty.toNumber())).toEqual([.0343,.0354,.0366,.0378,.0392])
 const mean=new D('0.0333').mul(3000).add(rows[0].qty.mul(2910)).div('0.0676')
 expect(mean.toFixed(2)).toBe('2954.33')
 expect(mean.mul('1.02').toFixed(1)).toBe('3013.4')
})
it('合约在未穿线时也发 GTC，未成档位不重复，部分成交先等',()=>{
 const program=compile('grid',{direction:'long',amount:300,lower:2400,upper:2600,grids:10},100)
 const t:Tick={id:'s',rev:1,at:100,symbol:'ETH',program,cursor:{index:0,next:0},step:'0.001',minimum:'10',tick:'0.1',price:'2500',stop:'2300',qty:'0',used:'0',side:'buy',leverage:1,working:[]}
 const initial=restingMove(t)
 expect(initial.order).toMatchObject({qty:'0.055',orderType:'market'})
 t.qty='0.055';t.cursor=initial.state
 for(let i=0;i<10;i++){
  const r=restingMove(t)
  expect(r.order).toMatchObject({tif:'GTC',orderType:'limit'})
  t.working!.push({...r.order!,filled:'0',state:'pending'});t.cursor=r.state
 }
 expect(restingMove(t).order).toBeUndefined()
 t.working![4].state='partial';t.qty='0.056'
 expect(restingMove(t).order).toBeUndefined()
 t.working!.splice(4,1);t.qty='0.066'
 expect(restingMove(t).order).toMatchObject({price:'2500',side:'sell'})
})
import {fixture} from './sim15.js'
import {Scheduler} from '../src/trade/scheduler.js'
import {advance} from '../src/strategy/program.js'
import {initial} from '../src/trade/types.js'
for(const kind of ['grid','dca'] as const)it('独立账本调度、保护、平台限价、重启与暂停 '+kind,async()=>{
 const f=fixture('binance',':memory:',true),db=f.broker.db
 const g={...f.grant,kind,capital:'300',single:'139',stop:'2300',environment:'demo' as const}
 db.limits('crypto',[500,2000,200,3,10])
 Object.assign(f.rules,{price:'2500',step:'0.001',tick:'0.1',minimum:'5'})
 const send=f.api.place
 f.api.place=async(g,r,s)=>{
  if(['limit','takeProfit'].includes(r.intent.orderType??'')){
   const ack={...initial('pending'),external:String(f.remote.size+1)}
   f.remote.set(r.id,ack);return ack
  }
  return send(g,r,s)
 }
 f.broker.confirm(g)
 const make=()=>new Scheduler(db,f.broker,()=>f.api,()=>true,f.host.notify)
 const s=make(),p=compile(kind,kind==='grid'?{direction:'long',amount:300,lower:2400,upper:2600,grids:10}:{firstAmount:35,stepPct:1,maxAdds:2,takeProfitPct:5},Date.now())
 s.attach(g,{...p,resting:true},'平台限价')
 const step=async (runner:Scheduler)=>{
  f.state.now=Date.now()
  const r=await runner.next()
  if(r)await runner.send(r.ref,advance(r.tick))
 }
 const n=kind==='grid'?10:2
 for(let i=0;i<n+1;i++)await step(s)
 const live=()=>db.rows('s1').filter(x=>x.response.state==='pending')
 const pending=()=>live().filter(x=>x.intent.orderType==='limit')
 expect(pending()).toHaveLength(n)
 expect(live().filter(x=>x.intent.purpose==='protect')).toHaveLength(1)
 if(kind==='dca')expect(live().filter(x=>x.intent.orderType==='takeProfit')).toHaveLength(1)
 await step(make())
 expect(pending()).toHaveLength(n)
 await s.manage('s1','pause')
 expect(pending()).toHaveLength(0)
 expect(live().filter(x=>x.intent.purpose==='protect')).toHaveLength(1)
})

it('首单数量按保护报价向下取整，每次加仓后整笔重算止盈和保护数量',async()=>{
 const f=fixture('binance',':memory:',true),db=f.broker.db
 const g={...f.grant,kind:'dca' as const,capital:'600',single:'100',stop:'2400',environment:'demo' as const}
 db.limits('crypto',[500,2000,200,3,10])
 Object.assign(f.rules,{price:'3000',step:'0.0001',tick:'0.1',minimum:'5'})
 const send=f.api.place
 f.api.place=async(g,r,s)=>{
  if(['limit','takeProfit'].includes(r.intent.orderType??'')){
   const ack={...initial('pending'),external:String(f.remote.size+1)}
   f.remote.set(r.id,ack);return ack
  }
  const out=await send(g,r,s)
  if(r.intent.purpose==='open')out.avg='3000'
  return out
 }
 f.broker.confirm(g)
 const runner=new Scheduler(db,f.broker,()=>f.api,()=>true,f.host.notify)
 const p=compile('dca',{firstAmount:100,addAmount:100,stepPct:3,maxAdds:5,takeProfitPct:2},Date.now())
 runner.attach(g,{...p,resting:true},'补仓')
 for(let i=0;i<6;i++){
  f.state.now=Date.now()
  const r=await runner.next()
  if(r)await runner.send(r.ref,advance(r.tick))
 }
 const live=()=>db.rows('s1').filter(x=>x.response.state==='pending')
 const legs=live().filter(x=>x.intent.orderType==='limit')
 expect(legs.map(x=>x.intent.price)).toEqual(['2910','2820','2730','2640','2550'])
 expect(f.state.qty).toBe('0.0331')
 let quantity=new D('0.0331'),value=quantity.mul(3000)
 for(const leg of legs){
  f.state.now=Date.now()
  const {qty,price}=leg.intent
  quantity=quantity.add(qty)
  value=value.add(new D(qty).mul(price))
  f.state.qty=quantity.toFixed()
  f.remote.set(leg.id,{...leg.response,state:'filled',filled:qty,avg:price})
  expect(await f.broker.reconcile('s1')).toBe(true)
  const target=live().filter(x=>x.intent.orderType==='takeProfit')
  const stop=live().filter(x=>x.intent.purpose==='protect')
  expect(target).toHaveLength(1)
  expect(stop).toHaveLength(1)
  expect(target[0].intent.qty).toBe(f.state.qty)
  expect(stop[0].intent.qty).toBe(f.state.qty)
  expect(target[0].intent.price).toBe(value.mul('10.2').div(quantity).ceil().div(10).toFixed())
 }
})
