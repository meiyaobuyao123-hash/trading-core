import {it,expect} from 'vitest'
import {createInterface} from 'node:readline'
import {spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {fixture} from './sim15.js'
import {futuresChannel} from '../src/trade/adapters/binance-channel.js'
import {okxChannel} from '../src/trade/adapters/okx-channel.js'
import {hyperliquidChannel} from '../src/trade/adapters/hl-channel.js'
import {direct} from '../src/trade/adapters/transport.js'
import {Scheduler} from '../src/trade/scheduler.js'
import {advance,compile} from '../src/strategy/program.js'
const adapters={binance:futuresChannel,hyperliquid:hyperliquidChannel,okx:okxChannel}
for(const id of ['binance','hyperliquid','okx'] as const)for(const kind of ['grid','dca'] as const){
 for(const direction of id==='binance'&&kind==='grid'?['long','neutral-buy','neutral-sell']:['long']){
 const neutral=direction.startsWith('neutral')
 it(id+' '+kind+' '+direction+' 睡眠三档成交后触发，不经本机补单亦须清仓',async()=>{
  const server=spawn(process.execPath,[fileURLToPath(new URL('../../../scripts/'+id+'-demo.mjs',import.meta.url))],{env:{}})
  const reader=createInterface({input:server.stdout})[Symbol.asyncIterator]()
  const read=async()=>JSON.parse((await reader.next()).value!)
  const call=async(op:string)=>{server.stdin.write(JSON.stringify({op,side:direction==='neutral-sell'?'sell':'buy'})+'\n');return read()}
  const f=fixture(id,':memory:',true),db=f.broker.db
  try{
   const {port}=await read()
   expect(Number.isSafeInteger(port)).toBe(true)
   const {channel}=adapters[id](await call('fixture'),db,(r,s)=>{
    const url=new URL(r.url)
    return direct({...r,url:'http://127.0.0.1:'+port+url.pathname+url.search},s)
   })
   f.host.time=Date.now;f.host.venue=()=>channel.api
   const g={...f.grant,account:channel.account,kind,capital:'300',single:'150',stop:'2200',...(neutral?{upperGuard:'2800'}:{}),wholeStop:true as const,environment:'demo' as const}
   db.limits('crypto',[500,2000,200,3,10])
   f.broker.confirm(g)
   const scheduler=new Scheduler(db,f.broker,()=>channel.api,()=>true,f.host.notify)
   const plan=compile(kind,kind==='grid'?{direction:neutral?'neutral':'long',lowerStop:2200,upperStop:2800,amount:300,lower:2400,upper:2600,grids:10}:{firstAmount:35,stepPct:1,maxAdds:3,takeProfitPct:5},Date.now())
   scheduler.attach(g,{...plan,resting:true},'sleep')
   for(let i=0;i<(neutral?10:kind==='grid'?11:4);i++){
    const job=await scheduler.next()
    expect(job).toBeTruthy()
    await scheduler.send(job!.ref,advance(job!.tick))
   }
   const before=await call('status')
   expect(before.protected).toEqual(neutral?['whole','whole']:['whole'])
   if(neutral)expect(before.positions.ETHUSDT??0).toBe(0)
   const end=await call('sleepThree')
   expect(end.trades-before.trades).toBe(4)
   expect(end.positions.ETHUSDT).toBe(0)
   expect(await f.broker.reconcile(g.strategy)).toBe(true)
   expect(f.broker.position(g).qty.toNumber()).toBe(0)
   expect((await call('status')).open).toBe(0)
   expect((await call('status')).protected).toEqual([])
   expect(db.getGrant(g.strategy).stopped).toBe(true)
   channel.destroy()
  }finally{server.stdin.end();server.kill();db.close()}
 },15000)
}
}
