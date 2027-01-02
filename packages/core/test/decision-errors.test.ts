import {expect,it} from 'vitest'
import {Scheduler} from '../src/trade/scheduler.js'
import {advance} from '../src/strategy/program.js'
it('同一策略连续三次决策错误才暂停，成功回复清零，其他策略照常',async()=>{
 const values=new Map<string,any>(),notes:string[]=[]
 const gs=['grid1','grid2'].map(strategy=>({strategy,version:1,expires:Date.now()+600000,kind:'grid',side:'buy',symbol:'ETH',leverage:1,stop:'2000'}))
 for(const g of gs)values.set('program/'+g.strategy,{p:{kind:'grid',local:true,low:'2400',high:'2600',count:6,total:'400',until:g.expires},c:{index:0,next:0}})
 const db={transaction:(f:()=>void)=>f(),get:(k:string)=>values.get(k),set:(k:string,v:any)=>values.set(k,v),event(){},getGrant:(id:string)=>({g:gs.find(g=>g.strategy===id)}),active:()=>gs,rows:()=>[],ended:()=>false}
 const {default:D}=await import('decimal.js')
 const engine=new Scheduler(db as any,{permits:()=>true,position:()=>({qty:new D(0),cost:new D(0),reserved:new D(0)})} as any,()=>({snapshot:async()=>({price:'2700',at:Date.now(),symbol:'ETH',step:'0.01',tick:'0.1',minimum:'5',tradable:true})} as any),()=>true,(_,n)=>notes.push(n))
 const request=async()=> (await engine.next(['grid2']))!
 for(let i=0;i<2;i++)expect(engine.failed((await request()).ref,'策略决策超时')).toBe(false)
 const good=await request()
 await engine.send(good.ref,advance(good.tick))
 for(let i=0;i<3;i++)expect(engine.failed((await request()).ref,'策略决策超时')).toBe(i===2)
 expect(notes).toHaveLength(1)
 expect(notes[0]).toMatch(/重要.*策略决策超时/)
 expect(values.get('paused/grid1')).toBe(true)
 expect((await engine.next())!.tick.id).toBe('grid2')
})
