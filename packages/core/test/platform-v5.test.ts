import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {it,expect,describe,afterAll} from 'vitest'
import {createInterface} from 'node:readline'
import {spawn,type ChildProcess} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {Ledger} from '../src/trade/ledger.js'
import {Session} from '../src/trade/session.js'
import {DesktopTrading} from '../src/trade/desktop.js'
import {direct,type Wire} from '../src/trade/adapters/transport.js'
import {observe} from '../src/strategy/signal.js'
import {advance,compile} from '../src/strategy/program.js'

const ids=['binance','okx','hyperliquid'] as const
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

async function connected(id:typeof ids[number],dir=':memory:'){
  const s=await server(id),db=new Ledger(dir),now=Date.now(),draft='11111111-1111-4111-8111-111111111111'
  const app=new Session(db,true,()=>{},true)
  await app.control({op:'ticket',value:{state:'ACTIVE',device:'d'.repeat(32),features:['binance'],deadline:null,offlineUntil:now+1e9,floor:now}})
  const desk=new DesktopTrading(app,db,s.wire,id,'live')
  await desk.credentials(await s.call('fixture'),false)
  await desk.action('limits',[{group:'crypto',limits:[500,2000,200,3,10]}])
  const trial=await desk.action('test',null) as any
  await desk.action('confirm',{hash:trial.review.hash})

  async function run(args:Record<string,unknown>){
   const review=await desk.action('preview',{market:'perp',action:'open_long',leverage:1,stop:'2000',draft,rev:1,symbol:'ETH',amount:'100',orderType:'market',...args}) as any
   await desk.action('execute',{hash:review.hash,intent:await desk.action('approve',{hash:review.hash,draft,rev:1})})
   return review
  }
  async function tick(px:number){
   await s.call('quote',{px})
   await sleep(2050)
   await app.poll(true)
   const q=await app.scheduler.next()
   if(q)await app.scheduler.send(q.ref,advance(q.tick))
   await app.poll(true)
  }
  const pos=()=>app.owned(db.getGrant(draft).g).qty
  const rows=()=>db.rows(draft)
  return {app,desk,db,draft,run,tick,pos,rows,s}
}
describe.concurrent('同一份确认与平台模拟账本',()=>{
 for(const id of ids){
  it(id+' 收盘 RSI 与负费率同时成立、过期、修改数量、断线不补触发',async()=>{
   const z=await connected(id)
   const schedule=compile('rule',{action:'open',market:'perp',amount:100,times:3,conditions:[
      {metric:'rsi14',window:'4h',compare:'below',value:30},
      {metric:'funding_hourly',compare:'below',value:0}]},Date.now())
   await z.run({schedule})
   const open=()=>z.rows().filter(r=>r.intent.purpose==='open'&&+r.response.filled>0)
   const check=async(rsi:number,rate:number,mode='')=>{
    const q=(await z.app.scheduler.next())!,t=q.tick
    const close=Math.floor(t.at/14400000)*14400000-1
    const values=await observe(t,{feed:async f=>({at:t.at,source:id,mark:t.price,...(f.metric==='funding_hourly'?{hourlyPct:String(rate)}:{})}),
     watch:{history:async()=>({bars:[{start:close+1-14400000,end:close,high:'2',low:'1',close:'1',volume:'1'},...(id==='binance'?[{start:close+1,end:close+14400000,high:'4',low:'1',close:'4',volume:'12'}]:[])],asOf:close,indicators:{rsi14:String(rsi)}})}})
    expect(values).toHaveLength(2)
    const m=advance({...t,readings:mode==='gap'?null:values})
    if(mode==='stale')m.readings![0].at-=65000
    if(mode==='tamper')m.order!.qty='1'
    return z.app.scheduler.send(q.ref,JSON.parse(JSON.stringify(m)))
   }
   await check(21,0.01);await check(42,-0.01)
   expect(open()).toHaveLength(0)
   await expect(check(21,-0.01,'stale')).rejects.toThrow()
   await expect(check(21,-0.01,'tamper')).rejects.toThrow()
   await check(21,-0.01,'gap');await check(21,-0.01)
   expect(open()).toHaveLength(0)
   await check(40,-0.01);await check(21,-0.01);await check(21,-0.01)
   expect(open()).toHaveLength(1)
   expect(z.db.get<any[]>('signals/'+z.draft)?.[0].values.map((r:any)=>r.value)).toEqual(['21','-0.01'])
  },60000)
  it(id+' 对话草稿绑定已有策略，信号减仓后保护同步，其他资产不可操作',async()=>{
   const z=await connected(id)
   await z.run({})
   const before=z.pos()
   const draft='22222222-2222-4222-8222-222222222222',rev=1
   const p=compile('rule',{action:'open',amount:1,conditions:[{metric:'price',compare:'above',value:2550}]},Date.now())
   const data={market:'perp',symbol:'ETH',draft,rev,pct:50,action:'reduce',schedule:{...p,guardOnly:true}}
   await expect(z.desk.action('preview',{...data,symbol:'XYZ'})).rejects.toThrow()
   const review=await z.desk.action('preview',data) as any
   expect(review.target).toBe(z.draft)
   expect(+review.held).toBeCloseTo(+review.left+ +review.quantity)
   const {hash}=review
   await z.desk.action('execute',{hash,intent:await z.desk.action('approve',{hash,draft,rev})})
   for(const px of [2500,2590]){
    await z.s.call('quote',{px});await sleep(2100);await z.app.poll(true)
    const q=(await z.app.scheduler.next())!,t=q.tick
    await z.app.scheduler.send(q.ref,advance(t,[{at:t.at,value:t.price}]))
    if(px===2500)expect(z.pos().eq(before)).toBe(true)
   }
   expect(z.pos().gt(0)&&z.pos().lt(before)).toBe(true)
   expect(z.rows().some(r=>r.intent.purpose==='protect'&&r.response.state==='pending'&&z.pos().eq(r.intent.qty))).toBe(true)
  },60000)
  it(id+' 现货独立限价止盈',async()=>{
   const z=await connected(id)
   const r=await z.run({market:'spot',action:'buy',takeProfit:'2700',stop:''})
   expect(r.stop).toContain('全部本金')
   const tp=z.rows().find(x=>x.intent.orderType==='takeProfit')
   expect(tp?.intent.price).toBe('2700')
   expect(tp?.intent.side).toBe('sell')
   expect(tp?.response.state).toBe('pending')
   expect(+tp!.intent.qty).toBeLessThanOrEqual(z.pos().toNumber())
  },60000)
  it(id+' 单策略减半后仍有保护且旧确认不重放',async()=>{
   const z=await connected(id)
   await z.run({})
   const before=z.pos(),value='50|'+before.toFixed()+'|1'
   const reduce=()=>z.desk.action('manage',{strategy:z.draft,op:'reduce',value})
   await reduce()
   expect(z.pos().gt(0)&&z.pos().lt(before)).toBe(true)
   expect(z.rows().some(r=>r.intent.purpose==='protect'&&r.response.state==='pending'&&z.pos().eq(r.intent.qty))).toBe(true)
   await expect(reduce()).rejects.toThrow()
  },60000)
  it(id+' 更新交接和中断恢复先对账，断线禁止更新',async()=>{
   const z=await connected(id)
   const schedule=compile('grid',{market:'perp',direction:'long',amount:300,grids:6,lower:2400,upper:2600},Date.now())
   await z.run({schedule,stop:'2200'})
   await z.tick(2500)
   const qty=z.pos(),starts=z.rows().map(r=>[r.id,r.intent.qty,r.response.state])
   expect(qty.gt(0)).toBe(true)
   expect(starts.some(x=>x[2]==='pending')).toBe(true)
   for(const mode of ['accept','interrupt','rollback']){
    expect(await z.app.freezeForUpdate(),mode).toBe(true)
    expect(await z.app.scheduler.next()).toBeNull()
    expect(await z.app.resumeAfterUpdate()).toBe(true)
    expect(z.pos().eq(qty)).toBe(true)
    expect(z.rows().map(r=>[r.id,r.intent.qty,r.response.state])).toEqual(starts)
   }
   await z.s.cut(true);await sleep(2100)
   await expect(z.app.freezeForUpdate()).rejects.toThrow()
  },60000)
  it(id+' 进程替换前关库、重建会话、新版启动失败后回到同一交易账本',async()=>{
   const root=mkdtempSync(realpathSync(tmpdir())+'/ma-upgrade-')
   const z=await connected(id,root)
   let db=z.db,app=z.app
   try{
    const schedule=compile('grid',{market:'perp',direction:'long',amount:300,grids:6,lower:2400,upper:2600},Date.now())
    await z.run({schedule,stop:'2200'})
    await z.tick(2500)
    const held=z.pos().toFixed(),rows=z.rows().map(r=>[r.id,r.intent.qty,r.response.state])
    expect(+held).toBeGreaterThan(0)
    for(const mode of ['ordinary','interrupted','rollback']){
     expect(await app.freezeForUpdate()).toBe(true)
     app.close()
     if(mode==='interrupted'){const partial=new Ledger(root);expect(partial.get('update/trades')).toBeTruthy();partial.close()}
     db=new Ledger(root)
     app=new Session(db,true,()=>{},true)
     await app.control({op:'ticket',value:{state:'ACTIVE',device:'d'.repeat(32),features:['binance'],deadline:null,offlineUntil:Date.now()+90000,floor:Date.now()}})
     expect(await app.scheduler.next()).toBeNull()
     const desk=new DesktopTrading(app,db,z.s.wire,id,'live')
     await desk.credentials(await z.s.call('fixture'),true)
     expect(await app.resumeAfterUpdate(),mode).toBe(true)
     expect(app.owned(db.getGrant(z.draft).g).qty.toFixed()).toBe(held)
     expect(db.rows(z.draft).map(r=>[r.id,r.intent.qty,r.response.state])).toEqual(rows)
    }
   }finally{app.close();rmSync(root,{recursive:true})}
  },60000)
  it(id+' 同一账户换凭证，错误输入不会切换或中断保护',async()=>{
   const z=await connected(id)
   await z.run({})
   const before=z.pos(),old=await z.s.call('fixture')
   const invalid=id==='hyperliquid'?{...old,owner:'0x'+'1'.repeat(40)}:{...old,api:'bogus'}
   await expect(z.desk.renew(invalid)).rejects.toThrow()
   expect(z.desk.state()?.rotation).toBeUndefined()
   if(id!=='hyperliquid'){
    await expect(z.desk.renew(await z.s.call('foreign'))).rejects.toThrow('新凭证与原账户不同')
    expect(z.desk.state()?.rotation).toBeUndefined()
   }
   const replacement=await z.s.call('replacement')
   expect(JSON.stringify(replacement)===JSON.stringify(old)).toBe(false)
   await z.desk.renew(replacement)
   expect(await z.desk.action('cancelRenewal',null)).toBe(true)
   expect(z.desk.state()?.rotation).toBeUndefined()
   expect(await z.app.poll(true)).toBe(true)
   expect(z.pos().eq(before)).toBe(true)
   await z.desk.renew(replacement)
   await z.desk.commitRenewal()
   expect(z.desk.state()?.rotation).toBe(1)
   expect(await z.app.poll(true)).toBe(true)
   expect(z.pos().eq(before)).toBe(true)
   expect(z.rows().some(r=>r.intent.purpose==='protect'&&r.response.state==='pending')).toBe(true)
  },70000)
  it(id+' 网格净利润目标结束',async()=>{
   const z=await connected(id)
   const schedule=compile('grid',{market:'perp',direction:'long',amount:300,grids:6,lower:2400,upper:2600,takeProfitAmount:1},Date.now())
   await z.run({schedule,stop:'2200'})
   await z.tick(2500)
   expect(z.pos().gt(0)).toBe(true)
   await z.tick(2590)
   expect(z.db.ended(z.draft)).toBeTruthy()
   expect(z.pos().eq(0)).toBe(true)
  },60000)
  it(id+' 现货止盈按实际成交切到下一轮，不售出账户原有币',async()=>{
   const z=await connected(id)
   const schedule=compile('dca',{firstAmount:100,stepPct:2,maxAdds:2,takeProfitPct:3,rounds:2},Date.now())
   await z.run({market:'spot',action:'buy',schedule})
   await z.tick(2500)
   const own=z.pos()
   expect(own.gt(0)).toBe(true)
   if(id==='hyperliquid')await z.s.call('price',{px:2600})
   await z.tick(2600)
   expect(z.rows().filter(r=>r.intent.purpose==='reduce').every(r=>own.gte(r.intent.qty))).toBe(true)
   expect(z.app.scheduler.read(z.draft)?.c.cycle).toBe(1)
   await z.tick(2600)
   expect(z.pos().gt(0)).toBe(true)
   expect(z.rows().filter(r=>r.intent.purpose==='open'&&+r.response.filled>0)).toHaveLength(2)
  },60000)
  it(id+' 补仓轮次只在止盈确认后递增',async()=>{
   const z=await connected(id)
   const schedule=compile('dca',{firstAmount:60,stepPct:2,maxAdds:2,takeProfitPct:3,rounds:2},Date.now())
   const r=await z.run({schedule})
   expect(r.note).toContain('2 轮')
   await z.tick(2500)
   expect(z.rows().some(r=>r.intent.orderType==='takeProfit'&&r.response.state==='pending')).toBe(true)
   await z.s.call('fillTarget')
   await z.tick(2590)
   await z.tick(2590)
   expect(z.rows().filter(r=>r.intent.purpose==='open'&&+r.response.filled>0)).toHaveLength(2)
   expect(z.app.scheduler.read(z.draft)?.c.cycle).toBe(1)
   await z.s.call('fillTarget')
   await z.tick(2700)
   expect(z.db.ended(z.draft)).toBeTruthy()
   expect(z.pos().eq(0)).toBe(true)
  },60000)
 }
})
