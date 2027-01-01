import {it,expect} from 'vitest'
import {fixture} from './sim15.js'
import {exitSummary,ReversedPosition} from '../src/trade/adapters/exit.js'

it('失联的现货止损不得提前重发，跌穿后记住本机触发',async()=>{
 const f=fixture('okx',':memory:',true)
 f.grant.market='spot'
 f.broker.db.limits('crypto',[500,2000,200,3,10]);f.broker.confirm(f.grant)
 const place=f.api.place.bind(f.api)
 let first=true
 f.api.place=async(g,r,s)=>{if(first&&r.intent.purpose==='protect'){first=false;throw Error()}return place(g,r,s)}
 await f.broker.submit(f.intent)
 for(const ms of [1000,2000,4000,8000,4999]){
  f.rules.price=ms===1000?'7':'10';f.state.now+=ms
  expect(await f.broker.reconcile('s1')).toBe(false)
  expect(f.state.qty).toBe('2')
  expect(f.calls).toHaveLength(1)
 }
 f.state.now++
 await f.broker.reconcile('s1')
 expect(f.state.qty).toBe('0')
 expect(f.broker.db.ended('s1')).toBe(true)
 f.broker.db.close()
})
it('外部减半先保留保护，复核后按剩余量挂止损',async()=>{
 const f=fixture('okx');await f.broker.submit(f.intent);f.state.qty='1'
 expect(await f.broker.reconcile('s1')).toBe(false)
 expect(f.calls).toHaveLength(2)
 await expect(f.broker.manage('s1','adopt','2')).rejects.toThrow()
 await f.broker.manage('s1','adopt','1')
 expect(f.broker.position(f.grant).qty.toString()).toBe('1')
 expect(f.calls.filter(c=>c.intent.purpose==='protect').at(-1)?.intent.qty).toBe('1')
 expect(await f.broker.reconcile('s1')).toBe(true)
 f.broker.db.close()
})
it('重试达到三次停止自动补发，用户重试后恢复',async()=>{
 const f=fixture('binance'),place=f.api.place.bind(f.api)
 let failures=0
 f.api.place=async(g,r,s)=>{if(r.intent.purpose==='protect'){failures++;throw Error()}return place(g,r,s)}
 await f.broker.submit(f.intent)
 for(let i=0;i<20;i++){f.state.now+=5000;await f.broker.reconcile('s1')}
 expect(failures).toBe(4);expect(f.notes.some(x=>x.includes('需要你处理'))).toBe(true)
 f.api.place=place;await f.broker.manage('s1','retry')
 f.state.now+=5000;expect(await f.broker.reconcile('s1')).toBe(true)
 expect(f.calls.at(-1)?.intent.purpose).toBe('protect')
 f.broker.db.close()
})
it('强平对账按数量加权，不能拿历史平仓价冒充',async()=>{
 const fills=[{at:1000,qty:'1',price:'8',fee:'0.02',liquidated:true},{at:2000,qty:'1',price:'7',fee:'0.01',liquidated:true}]
 expect(exitSummary(fills,'2',1001)).toBeUndefined()
 const f=fixture('hyperliquid');await f.broker.submit(f.intent);f.state.qty='0'
 f.api.recentExit=async()=>exitSummary(fills,'2',1000)
 expect(await f.broker.reconcile('s1')).toBe(true)
 expect(f.broker.db.get('exit/s1')).toMatchObject({reason:'被强平',avg:'7.5',fee:'0.03'})
 expect(f.notes.some(m=>m.includes('紧急：被强平'))).toBe(true)
 f.broker.db.close()
})
it('丢单判定和重发任务原子落盘，写入中断后依然能恢复',async()=>{
 const f=fixture('binance'),place=f.api.place.bind(f.api)
 await f.broker.submit(f.intent)
 f.api.place=async(g,r,s)=>{if(r.intent.purpose==='reduce')throw Error();return place(g,r,s)}
 await f.broker.manage('s1','close').catch(()=>{})
 const db=f.broker.db
 db.db.exec("CREATE TEMP TRIGGER cut34 BEFORE INSERT ON prefs WHEN NEW.id='resend/s1' BEGIN SELECT RAISE(ABORT,'cut'); END")
 for(let n=0;n<4;n++){f.state.now+=5000;await f.broker.reconcile('s1').catch(()=>{})}
 expect(db.rows('s1').some(r=>r.intent.purpose==='reduce'&&r.response.state==='unknown')).toBe(true)
 db.db.exec('DROP TRIGGER cut34')
 f.api.place=place;f.state.now+=5000
 await f.broker.reconcile('s1')
 expect(f.state.qty).toBe('0')
 db.close()
})
it('反向仓位必须重新确认数量和止损，接管后不允许开仓',async()=>{
 const f=fixture('okx',':memory:',true)
 f.grant.environment=f.rules.environment='demo'
 f.broker.db.limits('crypto',[500,2000,200,3,10]);f.broker.confirm(f.grant)
 await f.broker.submit(f.intent)
 f.api.position=async g=>{if(g.side==='buy')throw new ReversedPosition('1','10');return '1'}
 expect(await f.broker.reconcile('s1')).toBe(false)
 for(const value of ['-1','-2|12','-1|9'])await expect(f.broker.manage('s1','adopt',value)).rejects.toThrow()
 await f.broker.manage('s1','adopt','-1|12')
 const {g,stopped}=f.broker.db.getGrant('s1')
 expect(stopped).toBeTruthy()
 expect(g.purpose).not.toContain('open')
 expect(f.broker.position(g).qty.toFixed()).toBe('1')
 expect(f.calls.filter(x=>x.intent.purpose==='protect').at(-1)?.intent).toMatchObject({qty:'1',price:'12',side:'buy'})
 expect(await f.broker.reconcile('s1')).toBe(true)
 f.broker.db.close()
})
it('保护丢失三次，选择以平台为准只恢复保护，不重放平仓或开仓',async()=>{
 const f=fixture('okx')
 const place=f.api.place.bind(f.api)
 f.api.place=async(g,r,s)=>{if(r.intent.purpose==='protect')throw Error();return place(g,r,s)}
 await f.broker.submit(f.intent)
 for(let n=0;n<20;n++){f.state.now+=5000;await f.broker.reconcile('s1')}
 expect(f.broker.db.get('blocked/s1')).toBeTruthy()
 f.api.place=place
 await f.broker.manage('s1','adopt')
 expect(f.calls.map(x=>x.intent.purpose)).toEqual(['open','protect'])
 expect(f.broker.db.get('blocked/s1')).toBeNull()
 f.broker.db.close()
})
