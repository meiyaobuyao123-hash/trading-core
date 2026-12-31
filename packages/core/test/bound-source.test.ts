import {it,expect,vi,afterEach} from 'vitest'
import {Book} from '../src/strategy/book.js'
import {Strategy} from '../src/strategy/engine.js'
import {preview} from '../src/strategy/preview.js'
const now=Date.UTC(2026,11,31)
const fresh=()=>({source:'hyperliquid',symbol:'ETH',market:'perp',mark:'100',size:4,max:25,at:Date.now()})
function setup(){
 vi.useFakeTimers();vi.setSystemTime(now)
 const b=new Book(':memory:')
 const fields={source:'hyperliquid',symbol:'ETH',market:'perp',action:'open_long',kind:'single',orderType:'market',amount:100,leverage:1,stopLossPct:10}
 let quote=fresh(),depth:any={},lost=false,delay=0
 const service=new Strategy(b,async()=>{if(lost)throw Error('行情中断');return quote},undefined,async()=>{
   vi.setSystemTime(Date.now()+delay)
   return {bids:[[quote.mark,'50']],asks:[[quote.mark,'50']],source:quote.source,market:quote.market,coin:quote.symbol,at:quote.at,...depth}
 })
 const d={id:'s',kind:'order',fields,session:'local',preview:preview('order',fields,quote),rev:1}
 b.tx(()=>service.paper.activate(d,quote,'desktop'))
 return {b,service,async tick(mark:number,tick={},levels={},wait=0,down=false){
  vi.setSystemTime(Date.now()+2500);quote={...fresh(),mark:String(mark),...tick};depth=levels;delay=wait;lost=down
  await service.paper.cycle();return b.get('s','strategies').paper
 }}
}
afterEach(()=>vi.useRealTimers())
it.each([
 ['报价来自另一家',{source:'binance'},{}],['报价串币',{symbol:'SOL'},{}],['报价串市场',{market:'spot'},{}],
 ['报价缺少交易对',{symbol:undefined},{}],['盘口缺少时间',{},{at:undefined}],['行情来自未来',{at:now+90000},{}],
 ['盘口来自另一家',{},{source:'binance'}],['盘口串币',{},{coin:'SOL'}],['盘口串市场',{},{market:'spot'}],
 ['盘口时间过早',{},{at:now-20000}],['行情在等待盘口时过期',{},{},10001],
 ['行情断开',{},{},0,true],['标记价为空',{mark:'0'},{}],
] as const)('%s 时不得触发止损，恢复后只处理新报价',async(_,tick,levels,delay:number=0,down:boolean=false)=>{
 const x=setup()
 try{
  const position=await x.tick(100);expect(+position.qty).toBeGreaterThan(0)
  const frozen=await x.tick(70,tick,levels,delay,down)
  expect(frozen.qty).toBe(position.qty);expect(frozen.stop).toEqual(position.stop);expect(frozen.lost).toBeTruthy()
  expect((await x.tick(101)).qty).toBe(position.qty)
  expect((await x.tick(80)).qty).toBe('0')
  expect(x.b.db.prepare('select count(*) n from fills').get()?.n).toBe(2)
 }finally{x.b.close()}
})
it('已结束的持仓不能由另一平台的策略接管',async()=>{
 const x=setup()
 try{
  const position=await x.tick(100)
  const d=x.b.get('s','strategies')
  d.rev++;d.state='已结束';d.fields.source='binance';d.preview.source='binance'
  x.b.save(d,'strategies')
  const fields={source:'hyperliquid',symbol:'ETH',market:'perp',action:'close',kind:'single',orderType:'market',amount:100,leverage:1}
  const card={id:'protect',kind:'order',fields,rev:1,session:'local',preview:preview('order',fields,fresh())}
  expect(()=>x.b.tx(()=>x.service.paper.activate(card,fresh(),'desktop'))).toThrow(/来源/)
  expect(x.b.get('s','strategies').paper.qty).toBe(position.qty)
 }finally{x.b.close()}
})

import {BoundExecution,type VenueFeed} from '../src/strategy/venue.js'
import {PaperGuard} from '../src/strategy/execution.js'
import {DatabaseSync} from 'node:sqlite'
it.each(['perp','spot'])('执行平台绑定到确认的 %s，模拟账户开仓、断线、对账、止损只认该平台',async market=>{
 vi.useFakeTimers();vi.setSystemTime(now)
 const coin=market==='spot'?'@151':'ETH'
 const db=new DatabaseSync(':memory:')
 try{
  const guard=new PaperGuard(db)
  const grant={symbol:'ETH',market,leverage:1,side:'buy',capital:130,expires:now+60000}
  guard.settings({single:101,gross:200,leverage:1,loss:25,count:1})
  guard.confirm('A',grant)
  let quote=fresh(),wrong={},offline=false,ok=false
  const calls:string[]=[]
  const stamp=()=>({...quote,coin,market,at:Date.now()})
  const feed:VenueFeed={source:'hyperliquid',
    async quote(b){expect(Object.isFrozen(b)).toBe(true);calls.push(b.source);if(offline)throw Error('断开');return stamp()},
    async depth(){return {...stamp(),...wrong}}}
  const reconcile=vi.fn(async()=>ok)
  const guardrail=new BoundExecution(feed,'ETH',market,coin,reconcile)
  let qty=0;const protections:number[]=[]
  const settle=vi.fn((q:ReturnType<typeof stamp>|{source:string;mark:string})=>{
   if(!qty){
     guard.reserve({...grant,source:q.source,id:'A',qty:1,price:+q.mark,orderRef:'demo'},0)
     qty=1;protections.push(90)
   }else qty=0
  })
  const step=()=>{vi.setSystemTime(Date.now()+1000);return qty?guardrail.protect('long',String(protections[0]),settle):guardrail.decide(settle)}
  await step();expect(qty).toBe(1)
  quote.mark='80';offline=true
  await expect(step()).rejects.toThrow('断开');offline=false
  for(const data of [{source:'binance'},{market:'other'},{coin:'SOL'},{at:now-11000}]){
    wrong=data;await expect(step()).rejects.toThrow()
  }
  wrong={};await expect(step()).rejects.toThrow('对账')
  expect(settle).toHaveBeenCalledTimes(1);expect(qty).toBe(1);expect(protections).toEqual([90])
  ok=true;quote.mark='101';await step();expect(settle).toHaveBeenCalledTimes(1);expect(qty).toBe(1)
  quote.mark='80';await step();expect(qty).toBe(0)
  expect(new Set(calls)).toEqual(new Set(['hyperliquid']))
  expect(db.prepare('select count(*) as n from reservations').get()?.n).toBe(1)
  expect(()=>new BoundExecution({...feed,source:'binance'} as any,'ETH',market,coin,reconcile)).toThrow()
 }finally{db.close()}
})
it('盘口在途断开，旧响应在恢复后不能提交决定',async()=>{
 vi.useFakeTimers();vi.setSystemTime(now)
 let complete!:(s:ReturnType<typeof fresh>)=>void
 const pending=new Promise<ReturnType<typeof fresh>>(resolve=>{complete=resolve})
 const route=new BoundExecution({source:'hyperliquid',quote:async()=>fresh(),depth:async()=>pending},'ETH','perp','ETH',async()=>true)
 const sink=vi.fn()
 const inflight=route.decide(sink)
 await Promise.resolve();route.interrupt();complete(fresh())
 await expect(inflight).rejects.toThrow()
 expect(sink).not.toHaveBeenCalled()
})

it('中断前的缓存帧在恢复时不能补触发止损',async()=>{
 const x=setup()
 try{
   await x.tick(100)
   const held=await x.tick(100,{},{},0,true)
   const stale=await x.tick(75,{at:held.lost-1})
   expect(stale.qty).toBe(held.qty);expect(stale.lost).toBe(held.lost)
   expect((await x.tick(100)).lost).toBeUndefined()
 }finally{x.b.close()}
})
