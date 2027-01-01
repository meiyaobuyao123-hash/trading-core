import {expect,it} from 'vitest'
import {fixture} from './sim15.js'
import {Diagnostics,context,codes} from '../src/trade/diagnostics.js'
import {route,type Request} from '../src/trade/adapters/transport.js'
import {DesktopTrading} from '../src/trade/desktop.js'
import {compile} from '../src/strategy/program.js'
import {Scheduler} from '../src/trade/scheduler.js'
import {Binance} from '../src/trade/adapters/binance.js'
import {Okx} from '../src/trade/adapters/okx.js'

it('报价变化重算保护、单价和数量，旧确认失效，现货定投和分批不附加止损',async()=>{
 const f=fixture('binance')
 const trading=new DesktopTrading({valid:()=>true,demoBudget:()=>null,preflight:(g:any)=>expect(g.environment).toBe('demo')} as any,f.broker.db,async()=>{throw Error()})
 Object.assign(trading,{link:{channel:{api:f.api,account:f.grant.account}}})
 f.broker.db.set('connection/binance/demo',{phase:'ready',account:f.grant.account})
 f.rules.step='0.001'
 const draft={draft:'s2',rev:1,market:'perp',symbol:'ETH',amount:'50',leverage:1,orderType:'market',action:'open_long',stop:'',stopPct:5,takePct:10}
 const preview=async(x:any)=>await trading.action('preview',x) as any
 const a=await preview(draft)
 expect(a).toMatchObject({reference:'10',stopLevel:'9.5',takeProfit:'11'})
 f.rules.price='12'
 const b=await preview(draft)
 expect(b).toMatchObject({reference:'12',stopLevel:'11.4',takeProfit:'13.2'})
 expect(+b.quantity).toBeLessThan(+a.quantity)
 await expect(trading.action('approve',{...draft,hash:a.hash})).rejects.toThrow(/过期/)
 const {stopPct,takePct,...spot}=draft
 for(const kind of ['recurring','twap']){
  const schedule=compile(kind,{amount:200,durationMinutes:5,every:'hours',hours:2,times:2},Date.now())
  const c=await preview({...spot,action:'buy',market:'spot',schedule})
  expect(c.stopLevel).toBeUndefined()
  expect(c.stop).toContain('没有止损，最多损失全部本金')
  expect(c.loss).toContain(schedule.total+' USDT')
 }
 expect(f.calls).toHaveLength(0)
})
it('定投缺钱连续三次，第三次暂停，提醒可见，不占用下单序号',async()=>{
 const f=fixture('binance',':memory:',true),db=f.broker.db
 const g={...f.grant,kind:'recurring',environment:'demo' as const}
 db.limits('crypto',[500,2000,200,3,10]);f.broker.confirm(g)
 const s=new Scheduler(db,f.broker,()=>f.api,()=>true,f.host.notify)
 const p=compile('recurring',{amount:40,every:'hours',hours:1,times:4},Date.now())
 s.attach(g,p,'测试')
 f.rules.available='0'
 for(let n=1;n<=3;n++){
  const run=s.read('s1')!
  db.set('program/s1',{...run,c:{...run.c,next:Date.now()-1}})
  f.state.now=Date.now()
  const r=(await s.next())!
  const {advance}=await import('../src/strategy/program.js')
  await s.send(r.ref,advance(r.tick))
  expect(s.read('s1')?.c.index).toBe(0)
  expect(!!db.get('paused/s1')).toBe(n===3)
 }
 expect(f.notes.filter(v=>v.includes('余额不足'))).toHaveLength(3)
 expect(f.calls).toHaveLength(0)
})
it('模拟不验成交量，实盘继续拒绝低成交量',async()=>{
 for(const [name,Ctor] of [['okx',Okx],['binance',Binance]] as const){
  for(const live of [false,true]){
   const f=fixture(name);f.rules.volume='1'
   const ctx={time:f.host.time,position:f.api.position,snapshot:f.api.snapshot,target:()=>{throw Error()}}
   const a=new Ctor(ctx,{symbol:'ETH-USDT-SWAP',pair:'ETHUSDT',maxWeight:1200,maxOrders:100,live} as any)
   Object.assign(a,{ready:true})
   const check=a.snapshot({...f.grant,environment:live?'live':'demo'})
   if(live)await expect(check).rejects.toThrow('成交量不足')
   else expect((await check).volume).toBe('1')
  }
 }
})
it('恢复时区分未登记的保护单和已确认的开仓单',async()=>{
 const f=fixture('binance'),stop='ma'+'1'.repeat(28),open='ma'+'2'.repeat(28)
 f.orphans.push(stop,open)
 f.api.inventory=async()=>[{ref:stop},open]
 expect(await f.broker.reconcile('s1')).toBe(false)
 expect(f.orphans).toEqual([stop])
 expect(f.notes.some(x=>x.includes('未登记'))).toBe(true)
})
it('十类平台错误、并发隔离、诊断字段与留存边界',async()=>{
 const db=fixture('okx').broker.db
 const diag=new Diagnostics(db)
 const url=route('https://www.okx.com','/api/v5/account/config','GET',['GET /api/v5/account/config'])
 const req:Request={url:url+'?synthetic=never-export',headers:{'example':'never-export'},method:'GET'}
 const cases=[['51008','balance'],['-4164','size'],['50105','key'],['50114','permission'],['50110','ip'],['-4061','mode'],['50011','rate'],['-1021','clock'],['-1121','symbol'],['0','network']]
 await Promise.all(cases.map(([code,reason])=>context.run({},async()=>{
  const wire=diag.observe(async()=>({status:code==='0'?503:400,headers:new Headers(),body:{code,msg:'never-export'}}))
  await wire(req,new AbortController().signal)
  expect(context.getStore()?.reason).toBe(reason)
 })))
 const text=diag.page(null).lines.join(' ')
 for(const [,reason] of cases)expect(text).toContain(codes[reason])
 expect(text).not.toContain('never-export')
 expect(text).toContain('/api/v5/account/config')
 db.db.prepare('UPDATE diagnostics SET at=?').run(Date.now()-7*86400000)
 expect(diag.page(null).lines).toHaveLength(0)
 db.db.prepare('INSERT INTO diagnostics(at,entry,n) VALUES(?,?,?)').run(Date.now(),'x'.repeat(999998),999999)
 await expect(diag.observe(async()=>{throw Error('never-export')})(req,new AbortController().signal)).rejects.toThrow()
 expect(diag.page(null).lines).toHaveLength(1)
 expect(diag.page(null).lines[0]).toContain('连不上平台')
})
