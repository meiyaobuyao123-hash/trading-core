import {it,expect} from 'vitest'
import {generateKeyPairSync,verify} from 'node:crypto'
import {Binance,checkBinance,signBinance} from '../src/trade/adapters/binance.js'
import {route} from '../src/trade/adapters/transport.js'
import {fixture} from './sim15.js'
const good={enableReading:true,enableSpotAndMarginTrading:true,enableFutures:true,enableWithdrawals:false,enableInternalTransfer:false,permitsUniversalTransfer:false,enableMargin:false}
it('all production permissions must be explicit',()=>{
 checkBinance(good)
 for(const k of Object.keys(good)){
  expect(()=>checkBinance({...good,[k]:undefined})).toThrow()
  expect(()=>checkBinance({...good,[k]:!good[k as keyof typeof good]})).toThrow()
 }
 expect(()=>route('','/unknown','DELETE',['GET /unknown'])).toThrow()
})
for(const market of ['perp','spot'] as const)it('Binance '+market+' signed form and protection',async()=>{
 const {privateKey,publicKey}=generateKeyPairSync('ed25519')
 const secret=privateKey.export({type:'pkcs8',format:'der'}).subarray(-32)
 const msg=new URLSearchParams({symbol:'任意+标的'}).toString()
 expect(verify(null,Buffer.from(msg),publicKey,Buffer.from(signBinance(msg,{secret,live:true}),'base64'))).toBe(true)
 const f=fixture('binance')
 const g={...f.grant,strategy:'bound',market}
 if(market==='spot')f.broker.confirm(g)
 const strategy=market==='spot'?'bound':'s1'
 const sent:URL[]=[]
 f.rules.volume='10000000'
 const api=new Binance({time:f.host.time,position:f.api.position,snapshot:f.api.snapshot,target:id=>f.broker.db.find(id)!},
  {api:'synthetic',secret,live:true,pair:'ETHUSDT',grid:'0.01',orderTypes:['STOP_LOSS_LIMIT'],maxWeight:1200,maxOrders:100},
  async r=>{
   const u=new URL(r.url),q=u.searchParams
   expect(verify(null,Buffer.from(u.search.slice(1).split('&signature=')[0]),publicKey,Buffer.from(q.get('signature')!,'base64'))).toBe(true)
   expect(q.get('recvWindow')).toBe('5000')
   if(/\/(openOrders|openAlgoOrders|positionRisk)$/.test(u.pathname))return {body:[],status:200,headers:new Headers()}
   if(u.pathname.endsWith('/leverage'))return {body:{symbol:'ETHUSDT',leverage:1},status:200,headers:new Headers()}
   if(u.pathname.endsWith('/marginType'))return {body:{code:200},status:200,headers:new Headers()}
   if(u.pathname.endsWith('Trades'))return {body:[{orderId:33,id:1,qty:'2',price:'10',commission:'0.004',commissionAsset:'USDT'}],status:200,headers:new Headers()}
   const body=u.pathname.endsWith('Restrictions')?good:u.pathname.endsWith('dual')?{dualSidePosition:false}:u.pathname.endsWith('Margin')?{multiAssetsMargin:false}:u.pathname.endsWith('/test')?{}:
    q.has('clientAlgoId')?{algoStatus:'NEW',algoId:34}:q.get('side')==='BUY'?{status:'FILLED',orderId:33,avgPrice:'10',executedQty:'2'}:{status:'NEW',orderId:35}
   if(q.has('newClientOrderId')||q.has('clientAlgoId'))sent.push(u)
   if('status' in body&&body.status==='FILLED')f.state.qty='2'
   return {body,status:200,headers:new Headers()}
  })
 f.host.venue=()=>api
 await api.verify({price:'9',quantity:'2'})
 expect((await f.broker.submit({...f.intent,strategy})).state).toBe('filled')
 expect(sent).toHaveLength(2)
 if(market==='perp'){
  expect(sent[1].pathname).toBe('/fapi/v1/algoOrder')
  expect(Object.fromEntries(sent[1].searchParams)).toMatchObject({workingType:'MARK_PRICE',algoType:'CONDITIONAL',reduceOnly:'true',type:'STOP_MARKET',triggerPrice:'8'})
 }else expect(Object.fromEntries(sent[1].searchParams)).toMatchObject({price:'7.84',type:'STOP_LOSS_LIMIT'})
 api.destroy();f.broker.db.close()
})
