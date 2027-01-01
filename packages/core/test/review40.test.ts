// Claude 对 0.15.5 实盘代码的复查用例。放进 packages/core/test/ 运行。
// 修改之前全部失败（L3 的“普通账户”除外），修改之后全部通过。断言不能改低。
// 用到的新接口只有三处，按 02 第二节命名：
//   1. 三个通道函数增加第四个参数 environment，'demo' | 'live'，默认 'demo'
//   2. Program 和 Grant 增加 local?: true，表示开仓由本机按价格触发，不在平台上预先挂开仓单
//   3. OKX、Hyperliquid 的 api 增加 inventory、cancelOrphan
import {it,expect,describe,afterEach} from 'vitest'
import {createInterface} from 'node:readline'
import {spawn,type ChildProcess} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {generateKeyPairSync} from 'node:crypto'
import D from 'decimal.js'
import {fixture} from './sim15.js'
import {Ledger} from '../src/trade/ledger.js'
import {Session,draftDigest} from '../src/trade/session.js'
import {Activation} from '../src/trade/activation.js'
import {Scheduler} from '../src/trade/scheduler.js'
import {defaults} from '../src/trade/types.js'
import {futuresChannel} from '../src/trade/adapters/binance-channel.js'
import {okxChannel} from '../src/trade/adapters/okx-channel.js'
import {hyperliquidChannel} from '../src/trade/adapters/hl-channel.js'
import {direct,type Wire} from '../src/trade/adapters/transport.js'
import {advance,compile,type Tick} from '../src/strategy/program.js'
import {lattice,nearest} from '../src/strategy/resting.js'

const adapters={binance:futuresChannel,okx:okxChannel,hyperliquid:hyperliquidChannel} as Record<string,any>
const ids=['binance','okx','hyperliquid'] as const
const running:ChildProcess[]=[]
afterEach(()=>{for(const p of running.splice(0)){p.stdin?.end();p.kill()}})
async function server(id:string){
 const p=spawn(process.execPath,[fileURLToPath(new URL('../../../scripts/'+id+'-demo.mjs',import.meta.url))],{env:{}})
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
const begin=(db:Ledger,c:{channel:any;port:any},note:(s:string)=>void=()=>{})=>new Activation(db,c.channel,c.port,Date.now,()=>true,note)
// 第一次没有确认的步骤允许重试。平台上的持仓和挂单最后必须都是 0
async function settle(f:()=>Promise<unknown>){for(let i=0;i<8;i++){try{return await f()}catch{await new Promise(r=>setTimeout(r,400))}}}

// 官方权重。Hyperliquid 每个网络地址每分钟 1,200，币安合约 2,400，OKX 按接口每 2 秒计次
const hlWeight=(t:string)=>['l2Book','allMids','clearinghouseState','spotClearinghouseState','orderStatus','exchangeStatus'].includes(t)?2:t==='userRole'?60:20
const bnWeight=(p:string)=>/v3\/(account|positionRisk)$/.test(p)?5:1
const okLimit:Record<string,number>={'account/balance':10,'account/positions':10,'trade/order':60,'trade/order-algo':20,'trade/orders-pending':60,'trade/orders-algo-pending':20,'trade/fills':60,'market/tickers':20,'market/ticker':20,'public/time':10,'public/instruments':20}
describe('L0 一个 10 格网格稳定运行时，请求量不能超过平台上限的一半',()=>{
 for(const id of ids)it(id,async()=>{
  const s=await server(id),db=new Ledger(':memory:'),log:{at:number;key:string;type?:string}[]=[]
  const wire:Wire=(r,x)=>{const u=new URL(r.url);log.push({at:Date.now(),key:u.pathname,type:u.pathname==='/info'?JSON.parse(r.body!).type:undefined});return s.wire(r,x)}
  const {channel}=adapters[id](await s.call('fixture'),db,wire),app=new Session(db,false,()=>{},true)
  await app.control({op:'ticket',value:{state:'ACTIVE',device:'d'.repeat(32),features:['binance'],deadline:null,offlineUntil:Date.now()+1e9,floor:Date.now()}})
  db.limits('crypto',[500,2000,200,3,10])
  db.set('trial/'+id+'/demo/'+channel.account,{phase:'done',ref:'x'});app.restore(channel);await app.poll(true)
  const g:any={...fixture(id,':memory:',true).grant,environment:'demo',account:channel.account,kind:'grid',capital:'300',single:'150',stop:'2200',wholeStop:true,expires:Date.now()+1e9}
  g.hash=draftDigest(g);app.register(g)
  app.scheduler.attach(g,{...compile('grid',{direction:'long',amount:300,lower:2400,upper:2600,grids:10},Date.now()),resting:true} as any,'x')
  const step=async()=>{const j=await app.scheduler.next();if(j)await app.scheduler.send(j.ref,advance(j.tick))}
  for(let i=0;i<14;i++)await step()
  await app.poll(true)
  // 和正式程序一样：每秒检查一次是否要对账，每 2 秒推进一次策略
  const poll=setInterval(()=>void app.poll().catch(()=>{}),1000),run=setInterval(()=>void step().catch(()=>{}),2000)
  await new Promise(r=>setTimeout(r,3000));const from=Date.now();log.length=0
  await new Promise(r=>setTimeout(r,20000));clearInterval(poll);clearInterval(run)
  const minute=60000/(Date.now()-from)
  if(id==='okx'){
   for(const [k,max] of Object.entries(okLimit)){const at=log.filter(x=>x.key.endsWith('/'+k)).map(x=>x.at),peak=Math.max(0,...at.map(t=>at.filter(u=>u>=t&&u<t+2000).length));expect(peak,k).toBeLessThanOrEqual(max/2)}
  }else{
   // 20 秒里只出现一次的查询按每分钟一次算，其余按比例换算成一分钟
   const times=new Map<string,number>();for(const x of log){const k=x.type??x.key;times.set(k,(times.get(k)??0)+1)}
   const used=Math.round([...times].reduce((a,[k,n])=>a+(id==='hyperliquid'?hlWeight(k):bnWeight(k))*(n>1?n*minute:1),0))
   expect(used,'每分钟权重').toBeLessThanOrEqual(600)
  }
  expect(log.length).toBeGreaterThan(0)
  await new Promise(r=>setTimeout(r,300));channel.destroy()
 },45000)
})
describe('L1 试单买入以后止损没挂上，必须自动平掉，不能把持仓留在账户里',()=>{
 for(const id of ids)it(id,async()=>{
  const s=await server(id),db=new Ledger(':memory:')
  db.limits('crypto',[...defaults.crypto])
  const c=adapters[id](await s.call('fixture'),db,s.wire),flow=begin(db,c)
  const r=await flow.prepare()
  await s.call('fault',{kind:'noStop'})
  await flow.confirm(r.review!.hash).catch(()=>{})
  const left=await s.call('status')
  expect(Math.abs(left.positions.ETHUSDT??0)).toBe(0)
  expect(left.open).toBe(0)
  c.channel.destroy();db.close()
 },20000)
})
describe('L2 试单买入以后软件被强制退出，重新打开时先平掉再继续',()=>{
 for(const id of ids)it(id,async()=>{
  const s=await server(id),db=new Ledger(':memory:'),key=await s.call('fixture')
  db.limits('crypto',[...defaults.crypto])
  const first=adapters[id](key,db,s.wire)
  const a=begin(db,first,step=>{if(step==='protection')s.cut(true)})
  const r=await a.prepare()
  await a.confirm(r.review!.hash).catch(()=>{})
  s.cut(false)
  expect((await s.call('status')).positions.ETHUSDT).toBeGreaterThan(0)
  const again=adapters[id](key,db,s.wire),b=begin(db,again)
  const out=await settle(()=>b.prepare()) as any
  const left=await s.call('status')
  expect(left.positions.ETHUSDT).toBe(0)
  expect(left.open).toBe(0)
  expect(out?.review?.hash).toBeTruthy()
  first.channel.destroy();again.channel.destroy();db.close()
 },30000)
})
describe('L3 Hyperliquid 统一账户的余额在现货账户里',()=>{
 const run=async(mode:string)=>{
  const s=await server('hyperliquid'),db=new Ledger(':memory:')
  const wire:Wire=async(r,x)=>{
   const q=JSON.parse(r.body??'{}')
   if(q.type==='userAbstraction')return {status:200,headers:new Headers(),body:mode}
   const ans=await s.wire(r,x)
   if(q.type==='clearinghouseState')ans.body.withdrawable=mode==='disabled'?'55':'0'
   if(q.type==='spotClearinghouseState')ans.body.balances=[{coin:'USDC',total:'100',hold:'20'}]
   return ans
  }
  const c=adapters.hyperliquid(await s.call('fixture'),db,wire)
  const g={...fixture('hyperliquid',':memory:',true).grant,environment:'demo',account:c.channel.account}
  try{return (await c.channel.api.snapshot(g)).available}finally{c.channel.destroy();db.close()}
 }
 it('统一账户用现货里的 USDC，减去占用',async()=>{expect(await run('unifiedAccount')).toBe('80')})
 it('普通账户仍然用永续账户的可用余额',async()=>{expect(await run('disabled')).toBe('55')})
 it('组合保证金账户不支持，不能开通',async()=>{await expect(run('portfolioMargin')).rejects.toThrow()})
})
describe('L4 实盘和平台模拟不能连错地址',()=>{
 const seed=generateKeyPairSync('ed25519').privateKey.export({format:'der',type:'pkcs8'}).subarray(-32).toString('base64')
 const key={binance:{live:{api:'k'.repeat(40),seed},demo:{api:'k'.repeat(40),secret:'s'.repeat(40)}},
  okx:{live:{api:'k'.repeat(40),secret:'s'.repeat(40),passphrase:'p'.repeat(12)},demo:{api:'k'.repeat(40),secret:'s'.repeat(40),passphrase:'p'.repeat(12)}},
  hyperliquid:{live:{owner:'0x'+'1'.repeat(40),seed},demo:{owner:'0x'+'1'.repeat(40),seed}}} as any
 const hosts={binance:{live:['fapi.binance.com','api.binance.com'],demo:['demo-fapi.binance.com','demo-api.binance.com']},
  okx:{live:['www.okx.com'],demo:['www.okx.com']},hyperliquid:{live:['api.hyperliquid.xyz'],demo:['api.hyperliquid-testnet.xyz']}} as any
 for(const id of ids)for(const env of ['demo','live'] as const)for(const market of ['perp','spot'] as const)it([id,env,market].join(' '),async()=>{
  const seen:{host:string;sim:boolean}[]=[],db=new Ledger(':memory:')
  const c=adapters[id](key[id][env],db,(async(r:any)=>{
   seen.push({host:new URL(r.url).host,sim:Object.keys(r.headers).some(h=>h.toLowerCase()==='x-simulated-trading')});throw Error('停在第一步')
  }) as Wire,env)
  expect(c.channel.environment).toBe(env)
  const g={...fixture(id,':memory:',true).grant,environment:env,market,account:c.channel.account}
  await c.channel.api.snapshot(g).catch(()=>{})
  await c.channel.api.position(g).catch(()=>{})
  expect(seen.length).toBeGreaterThan(0)
  for(const x of seen){
   expect(hosts[id][env]).toContain(x.host)
   if(id==='okx')expect(x.sim).toBe(env==='demo')
  }
  c.channel.destroy();db.close()
 })
 it('两种环境的账户编号不同，记录不会混在一起',()=>{
  const db=new Ledger(':memory:'),w=(async()=>{throw Error()}) as Wire
  const a=adapters.okx(key.okx.demo,db,w,'demo'),b=adapters.okx(key.okx.live,db,w,'live')
  expect(a.channel.account).not.toBe(b.channel.account)
  a.channel.destroy();b.channel.destroy();db.close()
 })
})
describe('L5 实盘的网格和补仓不在平台上预挂开仓单',()=>{
 const make=(kind:'grid'|'dca')=>{
  const f=fixture('binance',':memory:',true)
  f.host.time=Date.now
  Object.assign(f.grant,{kind,wholeStop:true,local:true,capital:'300',single:'150',stop:'8'})
  f.broker.db.limits('crypto',[500,2000,200,3,10])
  const p=compile(kind,kind==='grid'?{direction:'long',amount:300,lower:9,upper:11,grids:4}:{firstAmount:35,stepPct:1,maxAdds:3,takeProfitPct:5},Date.now())
  return {f,p,s:new Scheduler(f.broker.db,f.broker,()=>f.api,()=>true,()=>{})}
 }
 for(const kind of ['grid','dca'] as const){
  it(kind+'：预挂方式用在实盘会被拒绝',()=>{
   const {f,p,s}=make(kind)
   f.broker.confirm(f.grant as any)
   expect(()=>s.attach(f.grant as any,{...p,resting:true} as any,'x')).toThrow()
  })
  it(kind+'：本机触发方式可以用在实盘',()=>{
   const {f,p,s}=make(kind)
   f.broker.confirm(f.grant as any)
   expect(()=>s.attach(f.grant as any,{...p,local:true} as any,'x')).not.toThrow()
  })
 }
})
// 用随机价格对照：本机触发的网格，任何时候的持仓都要等于“网格线推出来的持仓”
describe('L6 本机触发的网格和挂单的网格，持仓一致',()=>{
 const rnd=(seed:number)=>()=>{seed=(seed*1664525+1013904223)%4294967296;return seed/4294967296}
 for(const direction of ['long','short','neutral'])it(direction,()=>{
  for(let run=0;run<60;run++){
   const r=rnd(run*7919+17),n=4+Math.floor(r()*12),lev=1+Math.floor(r()*3)
   const p=compile('grid',{direction,amount:600,lower:2400,upper:2600,grids:n,...(direction==='neutral'?{lowerStop:2300,upperStop:2700}:{})},Date.now())
   const side=direction==='short'?'sell' as const:'buy' as const
   const {lines,q}=lattice(p.low!,p.high!,n,p.total,lev,'0.001','0.1')
   let px=new D(2420+Math.floor(r()*160)),held=new D(0),used=new D(0),cursor:any={index:0,next:0}
   const start=nearest(lines,px.toFixed())
   let gap=start
   for(let i=0;i<80;i++){
    while(gap>0&&px.lte(lines[gap-1]))gap--
    while(gap<n&&px.gte(lines[gap+1]))gap++
    for(let k=0;k<n+3;k++){
     const t={id:'g',rev:1,symbol:'ETH',program:{...p,local:true},cursor,at:Date.now(),side,price:px.toFixed(),step:'0.001',tick:'0.1',minimum:'5',
      qty:(direction==='neutral'?held:held.abs()).toFixed(),stop:direction==='short'?'2700':'2300',leverage:lev,used:used.toFixed()} as unknown as Tick
     const m=advance(t);cursor=m.state
     if(!m.order)break
     expect(m.order.tif).toBe('IOC')
     expect(m.cancelLevel).toBeUndefined()
     const d=new D(m.order.qty).mul(m.order.side==='buy'?1:-1)
     if(m.order.purpose==='reduce')expect(held.mul(d).lt(0)&&d.abs().lte(held.abs())).toBe(true)
     else expect(held.mul(d).gte(0)).toBe(true)
     held=held.add(d);used=held.abs().mul(px)
    }
    const want=direction==='long'?q.mul(n-gap):direction==='short'?q.mul(-gap):q.mul(start-gap)
    expect(held.toFixed()).toBe(want.toFixed())
    px=D.min(2640,D.max(2360,px.add(Math.round((r()-.5)*90))))
   }
  }
 })
})
it('L7 本机触发的补仓：价格没到不下单，每一档只买一次，不留挂单',()=>{
 const p=compile('dca',{firstAmount:50,addAmount:50,stepPct:2,maxAdds:3,takeProfitPct:5},Date.now())
 let held=new D(0),cost=new D(0),cursor:any={index:0,next:0};const orders:any[]=[],working:any[]=[]
 const tick=(px:string)=>{
  for(let k=0;k<6;k++){
   const t={id:'d',rev:1,symbol:'ETH',program:{...p,local:true},cursor,at:Date.now(),side:'buy',price:px,step:'0.0001',tick:'0.1',minimum:'5',qty:held.toFixed(),
    stop:'2000',leverage:1,used:cost.toFixed(),working,...(held.gt(0)?{first:'2500',mean:cost.div(held).toFixed()}:{})} as unknown as Tick
   const m=advance(t);cursor=m.state
   if(!m.order)break
   orders.push(m.order);held=held.add(m.order.qty);cost=cost.add(new D(m.order.qty).mul(px))
   working.push({side:'buy',level:m.order.level,price:m.order.price,qty:m.order.qty,purpose:'open',state:'filled',filled:m.order.qty})
  }
 }
 tick('2500');expect(orders).toHaveLength(1)
 tick('2470');expect(orders).toHaveLength(1)
 tick('2449');expect(orders).toHaveLength(2)
 tick('2460');tick('2449');expect(orders).toHaveLength(2)
 tick('2340');expect(orders).toHaveLength(4)
 tick('2300');expect(orders).toHaveLength(4)
 expect(orders.every(o=>o.tif==='IOC'&&o.purpose==='open')).toBe(true)
})
it('L8 OKX、Hyperliquid 也要能发现本机没有记录的开仓单',()=>{
 const db=new Ledger(':memory:'),w=(async()=>{throw Error()}) as Wire
 const o=adapters.okx({api:'k'.repeat(40),secret:'s'.repeat(40),passphrase:'p'.repeat(12)},db,w)
 const h=adapters.hyperliquid({owner:'0x'+'1'.repeat(40),seed:Buffer.alloc(32,7).toString('base64')},db,w)
 for(const c of [o,h]){expect(typeof c.channel.api.inventory).toBe('function');expect(typeof c.channel.api.cancelOrphan).toBe('function');c.channel.destroy()}
 db.close()
})
describe('L9 实盘连接要能在重启后恢复',()=>{
 const make=(live:boolean)=>{
  const db=new Ledger(':memory:'),s=new Session(db,live,()=>{},true),account='b'.repeat(32)
  const channel={platform:'binance',environment:'live',account,api:fixture('binance',':memory:',true).api,destroy(){}} as any
  db.set('trial/binance/live/'+account,{phase:'done',ref:'x'});db.set('stop/binance/live/'+account,false)
  return {s,channel}
 }
 it('通过试单的实盘连接可以恢复，状态里能看到',async()=>{
  const {s,channel}=make(true)
  expect(()=>s.restore(channel)).not.toThrow()
  const row=(await s.control({op:'status',value:null}) as any[]).find(r=>r.platform==='binance')
  expect(row.environments).toContain('live')
 })
 it('没有放开实盘的版本，仍然拒绝',()=>{const {s,channel}=make(false);expect(()=>s.restore(channel)).toThrow()})
})
