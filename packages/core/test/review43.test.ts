// Claude 对 0.17.0 交易代码的复查用例。放进 packages/core/test/ 运行：
//   npx vitest run packages/core/test/review43.test.ts --maxConcurrency=16
// 走的是客户端真正的流程：开通、试单、预览、确认、执行、每 2 秒推进、对账，平台用仓库里的三家模拟服务器，环境是实盘。
// 在 0.17.0 上大部分不通过。断言不能改低，不能跳过。
// 需要先用同一文件夹里的“模拟服务器.patch”更新三个模拟服务器：币安现货的价格可以改动，
// Hyperliquid 没有成交的 IOC 单按官方方式返回错误。
import {it,expect,describe,afterAll} from 'vitest'
import {createInterface} from 'node:readline'
import {spawn,type ChildProcess} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {Ledger} from '../src/trade/ledger.js'
import {Session} from '../src/trade/session.js'
import {DesktopTrading} from '../src/trade/desktop.js'
import {Activation} from '../src/trade/activation.js'
import {defaults} from '../src/trade/types.js'
import {futuresChannel} from '../src/trade/adapters/binance-channel.js'
import {okxChannel} from '../src/trade/adapters/okx-channel.js'
import {hyperliquidChannel} from '../src/trade/adapters/hl-channel.js'
import {direct,type Wire} from '../src/trade/adapters/transport.js'
import {advance,compile,type Tick} from '../src/strategy/program.js'

const ids=['binance','okx','hyperliquid'] as const
const adapters={binance:futuresChannel,okx:okxChannel,hyperliquid:hyperliquidChannel} as Record<string,any>
const running:ChildProcess[]=[]
afterAll(()=>{for(const p of running.splice(0)){p.stdin?.end();p.kill()}})
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms))
async function server(id:string){
 const p=spawn(process.execPath,[fileURLToPath(new URL('../../../scripts/'+id+'-demo.mjs',import.meta.url)),'--simulate-production'],{env:{}})
 running.push(p)
 const reader=createInterface({input:p.stdout!})[Symbol.asyncIterator]()
 const read=async()=>JSON.parse((await reader.next()).value!)
 const call=async(op:string,more={})=>{p.stdin!.write(JSON.stringify({op,...more})+'\n');return read()}
 const {port}=await read()
 let cut=false
 const wire:Wire=(r,s)=>{
  if(cut)throw Error('断网')
  const u=new URL(r.url)
  return direct({...r,url:'http://127.0.0.1:'+port+u.pathname+u.search},s)
 }
 return {call,wire,cut:(v:boolean)=>{cut=v}}
}

const plans={
 合约做多网格:{market:'perp',action:'open_long',leverage:2,stop:'2200',plan:['grid',{direction:'long',amount:300,lower:2400,upper:2600,grids:6}],orders:6},
 合约做空网格:{market:'perp',action:'open_short',leverage:2,stop:'2800',plan:['grid',{direction:'short',amount:300,lower:2400,upper:2600,grids:6}],orders:6},
 中性网格:{market:'perp',action:'open_long',leverage:2,stop:'2300',plan:['grid',{direction:'neutral',amount:300,lower:2400,upper:2600,grids:6,lowerStop:2300,upperStop:2700}],orders:5},
 跌过几格的网格:{market:'perp',action:'open_long',leverage:2,stop:'2200',plan:['grid',{direction:'long',amount:300,lower:2400,upper:2600,grids:6}],orders:3,from:2560,path:[2425,2425,2605]},
 合约补仓:{market:'perp',action:'open_long',leverage:2,stop:'2000',plan:['dca',{firstAmount:60,stepPct:2,maxAdds:2,takeProfitPct:3}],orders:2},
 现货网格:{market:'spot',action:'buy',leverage:1,stop:'2200',plan:['grid',{direction:'long',market:'spot',amount:400,lower:2400,upper:2600,grids:6}],orders:6},
 现货补仓:{market:'spot',action:'buy',leverage:1,stop:'2000',plan:['dca',{firstAmount:100,stepPct:2,maxAdds:2,takeProfitPct:3}],orders:2},
} as const
describe.concurrent('M1 实盘的网格和补仓能真的下单，持仓和止损始终对得上',()=>{
 for(const id of ids)for(const [name,c] of Object.entries(plans))it(id+' '+name,async()=>{
  const {from=2500,path=[2460,2425,2475,2545,2605,2500]}=c as {from?:number;path?:number[]}
  const s=await server(id),db=new Ledger(':memory:'),now=Date.now(),draft='11111111-1111-4111-8111-111111111111'
  const app=new Session(db,true,()=>{},true)
  await app.control({op:'ticket',value:{state:'ACTIVE',device:'d'.repeat(32),features:['binance'],deadline:null,offlineUntil:now+1e9,floor:now}})
  const desk=new DesktopTrading(app,db,s.wire,id,'live')
  await desk.credentials(await s.call('fixture'),false)
  await desk.action('limits',[{group:'crypto',limits:[500,2000,200,3,10]}])
  const trial=await desk.action('test',null) as any
  await desk.action('confirm',{hash:trial.review.hash})
  if(from!==2500)await s.call('quote',{px:from})
  const {plan,orders,market,action,leverage,stop}=c,schedule=compile(plan[0],plan[1] as any,Date.now())
  const review=await desk.action('preview',{market,action,leverage,stop,draft,rev:1,symbol:'ETH',amount:String(schedule.size),orderType:'market',schedule}) as any
  // 实盘不在平台上预挂开仓单，确认卡不能说会挂
  expect(review.localTrigger).toBe(true)
  expect(review.note).not.toMatch(/限价挂单|平台限价/)
  await desk.action('execute',{hash:review.hash,intent:await desk.action('approve',{hash:review.hash,draft,rev:1})})
  const broker=(app as any).broker
  const round=async(n:number)=>{for(let i=0;i<n;i++){
   const visited:string[]=[]
   for(;;){
    const j=await app.scheduler.next(visited)
    if(!j)break
    visited.push(j.tick.id)
    await app.scheduler.send(j.ref,advance(j.tick))
   }
   await app.poll(true)
   await sleep(2050)
  }}
  const spot=c.market==='spot',start=+(await s.call('status')).spot.coin
  const check=async(at:string)=>{
   const st=await s.call('status'),own=broker.position(db.getGrant(draft).g).signed.toNumber()
   expect(!!db.get('paused/'+draft),at+' 被暂停').toBe(false)
   if(spot){expect(Math.abs(+st.spot.coin-start-own),at+' 持仓不一致').toBeLessThan(1e-9);return}
   expect(Math.abs(st.positions.ETHUSDT-own),at+' 持仓不一致').toBeLessThan(1e-9)
   expect(st.positions.ETHUSDT===0||st.protected.length>0,at+' 有持仓没有止损').toBe(true)
   if(plan[0]==='grid')expect(st.open,at+' 平台上有预挂单').toBe(0)
  }
  await round(2);await check('启动')
  if(name!=='中性网格')expect(db.rows(draft).filter(r=>+r.response.filled>0).length).toBeGreaterThan(0)
  for(const px of path){
   await s.call(id==='hyperliquid'&&spot?'price':'quote',{px});await round(2);await check('价格 '+px)
  }
  const filled=db.rows(draft).filter(r=>['open','reduce'].includes(r.intent.purpose)&&+r.response.filled>0)
  expect(filled.length).toBeGreaterThanOrEqual(orders)
  if(plan[0]==='dca')expect(filled.filter(r=>r.intent.purpose==='open').length).toBe(2)
  if(name==='跌过几格的网格')expect(Math.abs(broker.position(db.getGrant(draft).g).qty.toNumber())).toBe(0)
  // 价格冲出上沿再回来，做多网格要重新买入，不能自己结束
  if(name==='现货网格'||name==='合约做多网格')expect(broker.position(db.getGrant(draft).g).qty.toNumber()).toBeGreaterThan(0.01)
 },120000)
})

// 试单的每一步都可能断网。恢复网络以后必须能收尾并重新试单，不能一直停在“试单收尾未确认”
describe.concurrent('M2 试单中途断网，恢复后能收尾并重新试单',()=>{
 const isOrder=(id:string,r:any)=>r.method==='POST'&&(id==='hyperliquid'?/"type":"order"/.test(r.body??''):/\/order$|\/order\?|algo(?:Order)?$/i.test(new URL(r.url).pathname))
 for(const id of ids)for(const mode of ['请求没有到平台','下单回执丢失'])for(const step of mode==='下单回执丢失'?['post','buy','sell']:['post','inspect','cancel','cancelled','buy','protection','sell'])it([id,step,mode].join(' '),async()=>{
  const s=await server(id),db=new Ledger(':memory:'),key=await s.call('fixture')
  db.limits('crypto',[...defaults.crypto])
  let lose=false
  const wire:Wire=async(r,x)=>{
   const reply=await s.wire(r,x)
   if(lose&&isOrder(id,r)){lose=false;s.cut(true);throw Error('断网')}
   return reply
  }
  const c=adapters[id](key,db,wire,'live')
  const a=new Activation(db,c.channel,c.port,Date.now,()=>true,x=>{if(x===step){if(mode==='下单回执丢失')lose=true;else s.cut(true)}})
  let failed=false
  try{const r=await a.prepare();await a.confirm(r.review!.hash)}catch{failed=true}
  expect(failed).toBe(true)
  s.cut(false);lose=false
  const d=adapters[id](key,db,s.wire,'live'),b=new Activation(db,d.channel,d.port,Date.now,()=>true,()=>{})
  let again:any
  for(const end=Date.now()+40000;!again&&Date.now()<end;)try{again=await b.prepare()}catch{await sleep(1500)}
  const left=await s.call('status')
  expect(left.positions.ETHUSDT??0,'还有持仓').toBe(0)
  expect(left.open,'还有挂单').toBe(0)
  expect(left.protected.length,'还有止损单').toBe(0)
  expect(again?.review?.hash,'不能重新试单').toBeTruthy()
  c.channel.destroy();d.channel.destroy();db.close()
 },70000)
})

describe('M3 本机网格遇到零头',()=>{
 const p={...compile('grid',{direction:'long',amount:400,lower:2400,upper:2600,grids:6},Date.now()),local:true} as any
 const tick=(qty:string,price:string,cursor:any,more={})=>({id:'g',rev:1,symbol:'ETH',program:p,cursor,at:Date.now(),side:'buy',price,step:'0.00001',tick:'0.1',minimum:'5',qty,stop:'2200',leverage:1,used:'0',...more}) as unknown as Tick
 const begin=advance(tick('0','2500',{index:0,next:0}))
 const full=Number(begin.order!.qty)
 it('现货买入扣掉手续费以后，差的零头不下单，也不报错',()=>{
  const m=advance(tick(String(full*0.999),'2500',begin.state))
  expect(m.order).toBeUndefined()
 })
 it('价格上穿一格，按步长卖出，不能因为零头卖不出去',()=>{
  const m=advance(tick(String(full*0.999),'2535',begin.state))
  expect(m.order?.purpose).toBe('reduce')
  expect(Math.round(Number(m.order!.qty)*1e5)/1e5).toBe(Number(m.order!.qty))
 })
 it('只成交一部分，剩下不够平台最小金额时先等，不报错',()=>{
  const m=advance(tick(String(full-0.001),'2500',begin.state))
  expect(m.order).toBeUndefined()
 })
})

describe.concurrent('M5 立即成交的单没有成交，只是这一次没买到，不能当成被拒绝',()=>{
 for(const id of ids)it(id,async()=>{
  const s=await server(id),db=new Ledger(':memory:'),notes:string[]=[],draft='22222222-2222-4222-8222-222222222222'
  const app=new Session(db,true,(_r,m)=>{notes.push(m)},true)
  await app.control({op:'ticket',value:{state:'ACTIVE',device:'d'.repeat(32),features:['binance'],deadline:null,offlineUntil:Date.now()+1e9,floor:Date.now()}})
  // 行情接口还是旧价，下单时盘口已经涨过限价
  let stale=false
  const wire:Wire=async(r,x)=>{
   const ok=id==='hyperliquid'?/"type":"order"/.test(r.body??''):r.method==='POST'&&/\/order(\?|$)/.test(r.url)
   if(stale&&ok){await s.call('quote',{px:2600});const a=await s.wire(r,x);await s.call('quote',{px:2500});return a}
   return s.wire(r,x)
  }
  const desk=new DesktopTrading(app,db,wire,id,'live')
  await desk.credentials(await s.call('fixture'),false)
  await desk.action('limits',[{group:'crypto',limits:[500,2000,200,3,10]}])
  const t=await desk.action('test',null) as any;await desk.action('confirm',{hash:t.review.hash})
  const schedule=compile('grid',{direction:'long',amount:300,lower:2400,upper:2600,grids:6},Date.now())
  const review=await desk.action('preview',{market:'perp',action:'open_long',leverage:2,stop:'2200',draft,rev:1,symbol:'ETH',amount:String(schedule.size),orderType:'market',schedule}) as any
  await desk.action('execute',{hash:review.hash,intent:await desk.action('approve',{hash:review.hash,draft,rev:1})})
  const step=async()=>{const j=await app.scheduler.next();if(j)await app.scheduler.send(j.ref,advance(j.tick));await app.poll(true);await sleep(2050)}
  stale=true;await step();stale=false
  expect(!!db.get('paused/'+draft),'没有成交就暂停了策略').toBe(false)
  expect(notes.some(m=>/被拒绝/.test(m))).toBe(false)
  await step();await step()
  expect((app as any).broker.position(db.getGrant(draft).g).qty.toNumber()).toBeGreaterThan(0)
 },60000)
})

describe.concurrent('M6 单笔市价单没有成交，这一笔要结束，不能一直显示运行中、占用策略数',()=>{
 for(const id of ids)it(id,async()=>{
  const s=await server(id),db=new Ledger(':memory:'),draft='33333333-3333-4333-8333-333333333333'
  const app=new Session(db,true,()=>{},true)
  await app.control({op:'ticket',value:{state:'ACTIVE',device:'d'.repeat(32),features:['binance'],deadline:null,offlineUntil:Date.now()+1e9,floor:Date.now()}})
  let stale=false
  const wire:Wire=async(r,x)=>{
   const ok=id==='hyperliquid'?/"type":"order"/.test(r.body??''):r.method==='POST'&&/\/order(\?|$)/.test(r.url)
   if(stale&&ok){await s.call('quote',{px:2600});const a=await s.wire(r,x);await s.call('quote',{px:2500});return a}
   return s.wire(r,x)
  }
  const desk=new DesktopTrading(app,db,wire,id,'live')
  await desk.credentials(await s.call('fixture'),false)
  await desk.action('limits',[{group:'crypto',limits:[500,2000,200,3,10]}])
  const t=await desk.action('test',null) as any;await desk.action('confirm',{hash:t.review.hash})
  const r=await desk.action('preview',{market:'perp',action:'open_long',leverage:2,stop:'2200',draft,rev:1,symbol:'ETH',amount:'100',orderType:'market'}) as any
  stale=true
  const out=await desk.action('execute',{hash:r.hash,intent:await desk.action('approve',{hash:r.hash,draft,rev:1})}) as any
  stale=false
  expect(out.filled).toBe('0')
  await app.poll(true);await sleep(1500);await app.poll(true)
  expect(db.active()).toHaveLength(0)
  expect(db.ended(draft)).toBeTruthy()
 },30000)
})

it('M4 Hyperliquid 多个策略同时对账，挂单列表只查一次',async()=>{
 const seen:string[]=[],db=new Ledger(':memory:')
 const wire:Wire=async r=>{
  const q=JSON.parse(r.body??'{}');seen.push(q.type)
  if(q.type==='metaAndAssetCtxs')return {status:200,headers:new Headers(),body:[{universe:['ETH','BTC','SOL'].map(name=>({name,szDecimals:4}))},['ETH','BTC','SOL'].map(()=>({markPx:'100',dayNtlVlm:'50000000'}))]}
  return {status:200,headers:new Headers(),body:[]}
 }
 const c=adapters.hyperliquid({owner:'0x'+'1'.repeat(40),seed:Buffer.alloc(32,7).toString('base64')},db,wire,'live')
 const g=(symbol:string)=>({platform:'hyperliquid',environment:'live',account:c.channel.account,market:'perp',symbol,strategy:symbol}) as any
 await Promise.all(['ETH','BTC','SOL'].map(x=>c.channel.api.inventory(g(x))))
 expect(seen.filter(x=>x==='frontendOpenOrders')).toHaveLength(1)
 c.channel.destroy();db.close()
})
