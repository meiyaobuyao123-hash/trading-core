import {it,expect} from 'vitest'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Book} from '../src/strategy/book.js'
import {Strategy} from '../src/strategy/engine.js'
it('只隔离成对模拟种子，保留相同条件的用户提醒、原始通知和计数，重开不重复升级',()=>{
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'ma14-')))
 try{
 const a=new Book(dir,8),s=new Strategy(a,async()=>{throw Error()})
 for(const id of ['watch','grid','real']){
   const d={id,rev:1,state:'运行中',session:id==='real'?'me':'qa',kind:id==='grid'?'grid':'alert',paper:id==='grid'?{realized:20}:undefined,
     fields:{market:'perp',symbol:'ETH',repeat:true,value:101,amount:2400,grids:4,lower:80,upper:120}}
   a.save(d,'strategies');s.watch.notify(d,Date.now(),'提醒')
 }
 a.db.prepare('insert into paper_curve values(?,?)').run(Date.now(),'20')
 a.close()
 for(let n=0;n<2;n++){
 const b=new Book(dir),service=new Strategy(b,async()=>{throw Error()})
 expect(b.list('strategies')).toHaveLength(3)
 expect(b.get('real','strategies')).toMatchObject({state:'运行中',fields:{source:'hyperliquid',value:101}})
 expect(b.get('watch','strategies')).toMatchObject({state:'已结束',testData:true})
 expect(service.paper.balance().cash).toBe('10000.000000')
 expect(service.paper.curve()).toEqual([])
 expect(service.watch.inbox().map(x=>x.id)).toEqual(['real'])
 expect(b.db.prepare('select * from inbox').all()).toHaveLength(3)
 b.close()
 }
 }finally{rmSync(dir,{recursive:true,force:true})}
})
