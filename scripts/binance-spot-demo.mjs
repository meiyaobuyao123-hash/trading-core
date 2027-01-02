// Independent SPOT order book for the Binance loopback server. No internet transport.
import D from 'decimal.js'
export function spotBook(stamp){
 const orders=new Map(),lists=new Map(),fills=new Map()
 let balance=new D('2.500000'),stable=new D(6000),id=10100,mark=2500
 const live=o=>['NEW','PARTIALLY_FILLED'].includes(o.status)
 const open=()=>Array.from(orders.values()).filter(live)
 const protection=()=>open().filter(o=>o.type.startsWith('STOP_LOSS'))
 const reserved=()=>protection().reduce((s,x)=>s.add(x.origQty),new D(0))
 const cash=()=>open().filter(o=>o.side==='BUY').reduce((s,x)=>s.add(new D(x.origQty).sub(x.executedQty).mul(x.price)),new D(0))
 const state=()=>({coin:balance.toFixed(),free:balance.sub(reserved()).toFixed(),locked:reserved().toFixed(),usd:stable.toFixed(),
  active:open().length,protections:protection().map(x=>x.origQty),count:fills.size})
 function order(q,tag,type,price='0',list=-1){
  const row={symbol:q.symbol,orderId:id++,orderListId:list,clientOrderId:tag,origQty:q.quantity,
   type,price,side:q.side,stopPrice:q.belowStopPrice||q.stopPrice||'0',timeInForce:q.timeInForce||'GTC',
   executedQty:'0',cummulativeQuoteQty:'0',status:'NEW',transactTime:stamp(),updateTime:stamp()}
  orders.set(tag,row);return row
 }
 function settle(row,price,partial=false){
  const buy=row.side==='BUY'
  const qty=partial?new D(row.origQty).div(2).toDP(5,D.ROUND_DOWN):new D(row.origQty)
  const cost=qty.mul(price),fee=(buy?qty:cost).mul('.001')
  balance=buy?balance.add(qty.sub(fee)):balance.sub(qty)
  stable=buy?stable.sub(cost):stable.add(cost.sub(fee))
  row.status=partial?(row.timeInForce==='IOC'?'EXPIRED':'PARTIALLY_FILLED'):'FILLED'
  row.executedQty=qty.toFixed();row.cummulativeQuoteQty=cost.toFixed()
  fills.set(row.orderId,[{orderId:row.orderId,id:id++,symbol:row.symbol,qty:qty.toFixed(),price:String(price),quoteQty:cost.toFixed(),commission:fee.toFixed(),commissionAsset:buy?'ETH':'USDT',time:stamp()}])
  return row
 }
 function cancel(row){
  for(const o of orders.values())if(live(o)&&(o===row||row.orderListId!==-1&&o.orderListId===row.orderListId))o.status='CANCELED'
 }
 function control(a,px){
  if(a==='quote'&&px>0)mark=px
  if(a==='trigger'||a==='profit')for(const row of protection()){
   const leg=a==='profit'?open().find(x=>x.orderListId===row.orderListId&&x.type==='LIMIT_MAKER'):row
   if(!leg)continue
   cancel(row);settle(leg,a==='profit'?leg.price:new D(row.stopPrice).sub('.1').toFixed())
  }
  if(a==='dropStop')protection().forEach(cancel)
  if(a==='manualCancel')open().filter(x=>x.side==='BUY').forEach(cancel)
 }
 function handle(name,method,q,opt,send){
  const now=stamp(),symbol='ETHUSDT'
  const bad=(code=-2013)=>send({code,msg:'Rejected'},400)
  const data=()=>({symbol,status:'TRADING',baseAsset:'ETH',quoteAsset:'USDT',isSpotTradingAllowed:true,ocoAllowed:true,
   orderTypes:['LIMIT','LIMIT_MAKER','MARKET',opt.fault==='stopLimit'?'STOP_LOSS_LIMIT':'STOP_LOSS'],filters:[
    {filterType:'PRICE_FILTER',tickSize:'0.10'},{filterType:'LOT_SIZE',stepSize:'0.00001',minQty:'0.00001',maxQty:'1000'},
    {filterType:'NOTIONAL',minNotional:'5'}]})
  if(q.symbol&&q.symbol!==symbol)return bad(-1121)
  if(method==='GET'){
   if(name==='time')return send({serverTime:now+opt.skew})
   if(name==='exchangeInfo')return send({symbols:[data()],rateLimits:[{rateLimitType:'REQUEST_WEIGHT',intervalNum:1,interval:'MINUTE',limit:6000},{rateLimitType:'ORDERS',intervalNum:10,interval:'SECOND',limit:100}]})
   if(name==='ticker/24hr')return send({symbol,closeTime:now,lastPrice:String(mark),quoteVolume:'71234567'})
   if(name==='account')return send({uid:opt.uid??12001,accountType:'SPOT',canTrade:true,balances:[
    {asset:'USDT',free:opt.fault==='low'?'0':stable.sub(cash()).toFixed(),locked:cash().toFixed()},
    {asset:'ETH',free:state().free,locked:state().locked}]})
   if(name==='myTrades')return send(fills.get(+q.orderId)??[])
   if(name==='openOrders')return send(open())
   if(name==='orderList'){
    const info=lists.get(q.origClientOrderId)
    if(!info)return bad()
    return send({...info,listOrderStatus:info.orders.some(o=>live(orders.get(o.clientOrderId)))?'EXECUTING':'ALL_DONE'})
   }
   if(name==='order'){
    const o=orders.get(q.origClientOrderId)
    if(o&&opt.stale){opt.resetStale();return send({...o,status:'NEW',executedQty:'0',cummulativeQuoteQty:'0'})}
    return o?send(o):bad()
   }
  }
  if(method==='DELETE'){
   if(name==='orderList'){
    const list=lists.get(q.listClientOrderId);if(!list)return bad()
    cancel(orders.get(list.orders[0].clientOrderId))
    return send({...list,listOrderStatus:'ALL_DONE',listStatusType:'ALL_DONE'})
   }
   if(name==='order'){
    const row=orders.get(q.origClientOrderId)
    if(!row||!live(row))return bad()
    cancel(row);return send(row)
   }
  }
  if(method!=='POST')return bad()
  if(name==='order/test')return send({})
  if(name!=='order'&&name!=='orderList/oco')return bad()
  if(opt.fault==='miss'){opt.clear();return opt.drop()}
  if(opt.fault==='rejectTick'){opt.clear();return bad(-1111)}
  const qty=new D(q.quantity)
  if(qty.lte(0)||!qty.mod('.00001').isZero())return bad(-1111)
  if(q.side==='SELL'&&qty.gt(state().free))return bad(-2010)
  if(q.side==='BUY'&&qty.mul(q.price).gt(stable.sub(cash())))return bad(-2010)
  if(opt.fault==='noStop'&&(q.stopPrice||q.belowStopPrice))return bad(-2010)
  if(name==='orderList/oco'){
   if(!q.listClientOrderId||lists.has(q.listClientOrderId)||q.aboveType!=='LIMIT_MAKER'||!q.belowType?.startsWith('STOP_LOSS')||+q.abovePrice<=mark||+q.belowStopPrice>=mark)return bad(-1102)
   const orderListId=id++
   const legs=[order(q,q.aboveClientOrderId,q.aboveType,q.abovePrice,orderListId),order(q,q.belowClientOrderId,q.belowType,q.belowPrice,orderListId)]
   const pair={orderListId,contingencyType:'OCO',listClientOrderId:q.listClientOrderId,symbol,listOrderStatus:'EXECUTING',
    orders:legs.map(({symbol,orderId,clientOrderId})=>({symbol,orderId,clientOrderId}))}
   lists.set(q.listClientOrderId,pair);return send(pair)
  }
  if(orders.has(q.newClientOrderId)||!data().orderTypes.includes(q.type))return bad(-2010)
  const row=order(q,q.newClientOrderId,q.type,q.price)
  if(!q.stopPrice&&(q.type==='MARKET'||(q.side==='BUY'?+q.price>=mark:+q.price<=mark)))settle(row,mark,opt.fault==='partial')
  if(opt.fault==='partial')opt.clear()
  if(opt.fault==='crash'){opt.clear();return}
  if(opt.fault==='lost'){opt.clear();return send({msg:'Unknown error'},503)}
  return send(row)
 }
 return {handle,control,state}
}
