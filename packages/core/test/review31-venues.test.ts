import {it,expect} from 'vitest'
import {fixture} from './sim15.js'
import {initial,type Order} from '../src/trade/types.js'
import {Binance} from '../src/trade/adapters/binance.js'
import {Okx} from '../src/trade/adapters/okx.js'
import {Hyperliquid,address} from '../src/trade/adapters/hyperliquid.js'
const reply=(body:unknown)=>({status:200,body,headers:new Headers()})
const base=(f:ReturnType<typeof fixture>)=>({time:f.host.time,snapshot:f.api.snapshot,position:f.api.position,target:(id:string)=>f.broker.db.find(id)!})
const row=(f:ReturnType<typeof fixture>):Order=>({id:'ma'+'1'.repeat(28),cloid:'0x'+'1'.repeat(32),stamp:f.state.now,nonce:f.state.now,response:initial('pending'),intent:{...f.intent,purpose:'protect',side:'sell',price:'8'}})
it('P5 P6 P7 Binance trigger child fills and GTC limit sell',async()=>{
 const f=fixture('binance'),g={...f.grant,environment:'demo' as const},r=row(f)
 const sent:URLSearchParams[]=[]
 const api=new Binance(base(f),{live:false,api:'synthetic',secret:Buffer.alloc(32,1),pair:'ETHUSDT',grid:'0.01',orderTypes:['STOP_LOSS'],maxWeight:1200,maxOrders:100},async x=>{
  const u=new URL(x.url),p=u.pathname
  if(p.endsWith('/dual'))return reply({dualSidePosition:false})
  if(p.endsWith('Margin'))return reply({multiAssetsMargin:false})
  if(p.endsWith('/test'))return reply({})
  if(x.method==='POST'){sent.push(u.searchParams);return reply({status:'NEW',orderId:1,executedQty:'0'})}
  if(p.endsWith('algoOrder'))return reply({algoStatus:'FINISHED',algoId:5,actualOrderId:77})
  expect(u.searchParams.get('orderId')).toBe('77')
  if(p.endsWith('/userTrades'))return reply([{orderId:77,id:301,qty:'2',price:'7.98',commission:'0.004',commissionAsset:'USDT'}])
  return reply({orderId:77,status:'FILLED',executedQty:'2',avgPrice:'7.98'})
 })
 await api.verify({quantity:'1',price:'10'})
 for(const purpose of ['open','reduce'] as const)await api.place({...g,kind:purpose==='open'?'single':'grid'},{...r,intent:{...f.intent,purpose,price:'12',side:purpose==='open'?'buy':'sell',orderType:'limit',tif:'GTC'}},AbortSignal.timeout(500))
 expect(sent.map(q=>[q.get('type'),q.get('timeInForce'),q.get('price')])).toEqual([['LIMIT','GTC','12'],['LIMIT','GTC','12']])
 expect(await api.lookup(g,r)).toMatchObject({external:'5',filled:'2',avg:'7.98',fee:'0.004',state:'filled'})
})
it('P5 P6 OKX child order, effective quantity, fee and limit type',async()=>{
 const f=fixture('okx'),r=row(f)
 let type=''
 const a=new Okx(base(f),{symbol:'ETH-USDT-SWAP',live:true,api:'fixture',pass:'dummy',secret:Buffer.alloc(8,1),ctVal:'0.1',lot:'1',min:'1',ipBound:false,lastUse:f.state.now},async x=>{
  const u=new URL(x.url),p=u.pathname
  if(x.body)type=JSON.parse(x.body).ordType
  const d=p.endsWith('config')?{perm:'read_only,trade',acctLv:'2',posMode:'net_mode'}:p.endsWith('balance')?{totalEq:'10'}:p.endsWith('fee')?{taker:'-0.0005'}:p.endsWith('order-algo')?{state:'effective',algoId:'9',ordIdList:['88']}:u.searchParams.get('ordId')==='88'?{state:'filled',ordId:'88',accFillSz:'20',avgPx:'7.9',feeCcy:'USDT',fee:'-0.003'}:{state:'live',ordId:'8',accFillSz:'0',sCode:'0'}
  return reply({code:'0',data:[d]})
 })
 await a.verify()
 await a.place(f.grant,{...r,intent:{...f.intent,price:'9',orderType:'limit',tif:'GTC'}},AbortSignal.timeout(500))
 expect(type).toBe('limit')
 expect(await a.lookup(f.grant,r)).toMatchObject({external:'9',state:'filled',filled:'2',avg:'7.9',fee:'0.003'})
})
it('P6 P11 Hyperliquid GTC and terminal statuses',async()=>{
 const f=fixture('hyperliquid'),key=Buffer.alloc(32,7),owner='0x'+'ab'.repeat(20)
 let tif='',status='open'
 const a=new Hyperliquid(base(f),owner,key,true,{asset:1,symbol:'ETH',szDecimals:2},async x=>{
  const b=JSON.parse(x.body!)
  if(b.action){
   tif=b.action.orders[0].t.limit.tif
   return reply({status:'ok',response:{data:{statuses:[{resting:{oid:3}}]}}})
  }
  const data:Record<string,unknown>={userRole:{role:'agent',data:{user:owner}},extraAgents:[{address:address(key),validUntil:f.state.now+9e9}],clearinghouseState:{withdrawable:'5'},userFees:{userCrossRate:'0.0004'},userFillsByTime:[],orderStatus:{status:'order',order:{order:{oid:3},status}}}
  return reply(data[b.type])
 })
 const r:Order={...row(f),intent:{...f.intent,price:'9',orderType:'limit',tif:'GTC'}}
 await a.verify();await a.place(f.grant,r,AbortSignal.timeout(500))
 expect(tif).toBe('Gtc')
 for(status of ['iocCancelRejected','reduceOnlyCanceled','marginCanceled','liquidatedCanceled','minTradeNtlRejected']){
  expect((await a.lookup(f.grant,r))?.state).toBe(status.endsWith('Rejected')?'rejected':'cancelled')
 }
})
