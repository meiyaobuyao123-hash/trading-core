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
import {SourceSessions} from '../src/strategy/source-sessions.js'
it('同一对话只弹一次，连接失效不反复推送，退出后改变状态仅提醒原会话一次',()=>{
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'cards14-')))
 try {
   const one=new Book(dir),a=new SourceSessions(one)
   expect(a.update('q',[])).toEqual([])
   expect(a.request('q','ths')).toBe(true)
   expect(a.request('q','ths')).toBe(false)
   expect(a.request('second','ths')).toBe(true)
   expect(()=>a.request('q','arbitrary' as any)).toThrow()
   one.close()
   const two=new Book(dir),b=new SourceSessions(two)
   expect(b.update('q',['ths'])).toEqual([{source:'ths',connected:true}])
   expect(b.update('q',['ths'])).toEqual([])
   expect(b.pending().map(x=>x.connected)).toEqual([false,true])
   b.finish(Number(b.pending()[1].id))
   expect(b.request('q','ths')).toBe(false)
   expect(b.update('q',[])).toEqual([{source:'ths',connected:false}])
   two.close()
 }finally{rmSync(dir,{recursive:true})}
})

it('切换来源重新报价，错源、断线不能成交，启动后不跟默认来源走',async()=>{
 const book=new Book(':memory:')
 let bad=false,down=false
 const s=new Strategy(book,async f=>{
   if(down)throw Error('offline')
   return {mark:'95000',at:Date.now(),size:4,source:bad?'hyperliquid':f.source,identity:'spot/btc',symbol:'BTCUSDT',kind:'crypto',step:'0.1',minimum:'10'}
 })
 try{
 const a:any=await s.make('grid',{market:'spot',symbol:'BTC',lower:90000,upper:105000,amount:1000,grids:4},'only',['BTC 网格 本金 1000 美元'])
 const b:any=await s.control({op:'toggleSource',id:a.id,rev:a.rev})
 expect(b.fields.source).toBe('binance')
 expect(b.preview.source).toBe('binance')
 expect(b.preview.step).toBe('0.1')
 bad=true
 await expect(s.control({op:'confirm',id:b.id,rev:b.rev})).rejects.toThrow()
 bad=false
 await s.control({op:'confirm',id:b.id,rev:b.rev})
 await s.control({op:'chooseHL'})
 down=true
 await s.paper.cycle()
 expect(s.rows()[0].fields.source).toBe('binance')
 expect(book.db.prepare('SELECT count(*) n FROM fills').get()?.n).toBe(0)
 }finally{book.close()}
})
it('股票策略与不符合市场的来源在读取行情前被拒绝',async()=>{
 const book=new Book(':memory:'),s=new Strategy(book,async()=>{throw Error()})
 try{
 await expect(s.make('order',{market:'us_stock',symbol:'US.AAPL'},'x',[])).rejects.toThrow(/股票策略/)
 await expect(s.make('alert',{market:'hk_stock',source:'同花顺',symbol:'HK.00700'},'x',[])).rejects.toThrow(/该来源/)
 }finally{book.close()}
})
