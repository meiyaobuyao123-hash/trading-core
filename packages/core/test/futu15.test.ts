import {expect,it} from 'vitest'
import {Futu,stockPreview} from '../src/trade/adapters/futu.js'
import {fixture} from './sim15.js'
const us={lot:1,tick:'0.01'},hk={lot:100,tick:'0.50'}
it('算-1 腾讯',()=>expect(stockPreview({...hk,qty:100,price:'540',stop:'510',target:'600',mark:'548.50'})).toMatchObject({cost:'54000.00',loss:'3255.00',profit:'6000.00',distance:'-1.55'}))
it('算-2 苹果',()=>expect(stockPreview({...us,qty:10,price:'262.40',ask:'262.40'})).toMatchObject({price:'263.71',cost:'2637.10'}))
it('算-3 苹果限价',()=>expect(stockPreview({...us,qty:10,price:'255',stop:'240'})).toMatchObject({cost:'2550.00',loss:'162.00'}))
it('算-4 腾讯一手',()=>expect(stockPreview({...hk,budget:'60000',price:'548.50'})).toMatchObject({qty:100,cost:'54850.00'}))
it('算-5 不足一手',()=>{
 expect(()=>stockPreview({...hk,budget:'50000',price:'548.50'})).toThrow()
 expect(stockPreview({...hk,qty:100,price:'548.50'}).minimum).toBe('54850.00')
})
it('算-6 微软',()=>expect(stockPreview({...us,budget:'1000',price:'480.20'})).toMatchObject({qty:2,cost:'960.40'}))
it('算-7 跳空',()=>expect(stockPreview({...hk,qty:100,price:'540',target:'498.50'}).profit).toBe('-4150.00'))
it('算-8 价位',()=>{
 expect(stockPreview({...hk,qty:100,price:'540.30'}).price).toBe('540')
 expect(stockPreview({...hk,qty:100,price:'580.20',side:'sell'}).price).toBe('580.5')
})
it('算-9 卖出',()=>{
 expect(stockPreview({...hk,qty:100,price:'580',side:'sell'}).cost).toBe('58000.00')
 expect(stockPreview({...hk,qty:100,price:'520',target:'580'}).profit).toBe('6000.00')
})
it('OpenD rejects unsafe access, refreshes by remark, verifies stop',async()=>{
 const x=fixture('futu')
 const ctx={time:x.host.time,position:x.api.position,snapshot:x.api.snapshot,target:(id:string)=>x.broker.db.find(id)!}
 const sent:any[]=[]
 const d={encrypted:true,plainRefused:false,unlocked:false,live:true,account:'123',market:'US' as const,lot:1,instrument:'equity' as const,regular:()=>true,
  packet:()=>({connID:'1',serialNo:sent.length+1}),rpc:async(code:number,m:any)=>{
   if(code===2202){sent.push(m);x.state.qty='2';return {retType:0}}
   if(code!==2201)throw Error()
   return {retType:0,s2c:{orderList:sent.map((o,i)=>({remark:o.remark,code:'A',orderID:i+1,orderStatus:i?5:11,fillQty:i?0:2,fillAvgPrice:i?0:10}))}}
  }}
 expect(()=>new Futu(ctx,d)).toThrow()
 d.plainRefused=true
 const api=new Futu(ctx,d)
 x.host.venue=()=>api
 await expect(x.broker.submit(x.intent)).rejects.toThrow()
 d.unlocked=true;expect((await x.broker.submit(x.intent)).state).toBe('filled')
 expect(sent.map(o=>o.orderType)).toEqual([1,10]);expect(sent[1].timeInForce).toBe(1)
 x.broker.db.close()
})
