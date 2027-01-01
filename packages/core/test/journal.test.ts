import {it,expect,vi,beforeEach,afterEach} from 'vitest';
import {Book} from '../src/strategy/book.js';
import {Journal} from '../src/strategy/journal.js';
let db:Book,j:Journal,price:string,bad:boolean;
const a={symbol:'ETH',direction:'short',basis:'量价不同步',market:'perp',trigger:'跌破开盘价',invalidation:'收复开盘价',stopLossPrice:110};
beforeEach(()=>{
 vi.useFakeTimers();db=new Book(':memory:');price='100';bad=false;
 j=new Journal(db,async f=>({at:Date.now(),mark:price,source:f.market==='cn_stock'?'同花顺':f.market.endsWith('stock')?'富途':'hyperliquid',status:bad?'休市':'正常'}))
});
afterEach(()=>{db.close();vi.useRealTimers()});
const save=(props:Record<string,any>={})=>j.request('journal_add',{...a,...props},'first','记下这次判断');
const close=(id:string)=>j.request('journal_close',{id,note:'主动复核'},'first','提前结算');
for(const [market,symbol] of [['us_stock','US.MSFT'],['hk_stock','HK.00700'],['cn_stock','600519.SH'],['spot','ETH']]){
 it('按市场选源并将震荡结论排除在正确率之外 '+market,async()=>{
   const row:any=await save({market,symbol,direction:'range'});
   expect(j.linked('second',{market,symbol})).toBeUndefined();
   expect(j.linked('first',{market,symbol})).toBe(row.id);
   await expect(j.request('journal_close',{id:row.id},'second','结束')).rejects.toThrow();
   await close(row.id);expect(j.report(j.rows(),{status:'done',symbol}).judged).toBe(0);
   await expect(save({market,symbol:'@<X>'})).rejects.toThrow();
 });
}
it('方向命中与先触发止损分别核算，不让后来的盈利覆盖',async()=>{
 const v:any=await save();
 price='120';await j.check();price='95';
 expect(await close(v.id)).toMatchObject({correct:false,stopSeen:true});
 const w:any=await save();price='85';expect(await close(w.id)).toMatchObject({correct:true,stopSeen:false});
 expect(j.report(j.rows(),{symbol:'ETH',status:'open'}).total).toBe(0);
 expect(j.report(j.rows(),{symbol:'ETH',status:'done'}).correctPct).toBe(50);
 expect(j.report(j.rows(),{symbol:'BTC'}).total).toBe(0);
});
it('行情不可验证时不结算成错误的方向',async()=>{
 const v:any=await save();
 bad=true;await j.check();await expect(save()).rejects.toThrow();
 expect(await close(v.id)).toMatchObject({correct:null,stopSeen:null});
 bad=false;
 const w:any=await save();vi.advanceTimersByTime(92000);
 expect(await close(w.id)).toMatchObject({correct:null,stopSeen:null});
});
it('统计门槛按全部判定计算，输出按字节限制',async()=>{
 for(let n=0;n<20;n++){
   price='100';const v:any=await save({basis:'量价'.repeat(198)});price='92';await close(v.id);
 }
 const report=j.report(j.rows(),{limit:20,status:'done'});
 expect(report.total).toBe(20);expect(report.items.length).toBeLessThan(20);
 expect(Buffer.byteLength(JSON.stringify(report))).toBeLessThan(16000);
 expect(report.next).not.toContain('样本太少');
 for(const count of [0,21,2.5])expect(()=>j.report([],{limit:count})).toThrow();
});
for(const patch of [{days:91},{days:0},{direction:'buy'},{stopLossPrice:-5},{basis:'<b>'},{trigger:' '.repeat(5)},{confidence:'确定'},{symbol:'无效'}]){
 it('非法判断不写入 '+Object.keys(patch)[0],async()=>{await expect(save(patch)).rejects.toThrow();expect(j.rows()).toEqual([])});
}
it('迟到结算固定取原始来源在到期分钟的收盘价，不用恢复时价格',async()=>{
 let due=0
 const service=new Journal(db,async()=>({at:Date.now(),mark:'100',source:'hyperliquid'}),async()=>({bars:[
  {start:due,end:due+59999,close:'88'},{start:due+60000,end:due+119999,close:'105'}
 ]}))
 const row:any=await service.request('journal_add',{...a,stopLossPrice:undefined,days:1},'first','记下这次判断')
 due=Math.floor(row.due/60000)*60000
 vi.setSystemTime(row.due+480000)
 await service.check()
 expect(service.rows()[0]).toMatchObject({note:'按到期时的收盘价判定',last:{price:'88'},correct:true})
})
