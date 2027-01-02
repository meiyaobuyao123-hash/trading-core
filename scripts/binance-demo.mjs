// Synthetic exchange, loopback only. No proxies or upstream connections.
import {spotBook} from './binance-spot-demo.mjs'
import {createServer} from 'node:http'
import {createHmac,randomBytes,generateKeyPairSync,verify} from 'node:crypto'
import {createInterface} from 'node:readline'
const key=randomBytes(24).toString('hex'), secret=randomBytes(32).toString('hex')
const orders=new Map(),algos=new Map(),fills=new Map(),positions=new Map(),leverage=new Map(),isolated=new Set()
const wall=Date.now
let offset=0
const stamp=()=>wall()+offset
const spot=spotBook(stamp)
let skew=0,pressure=false,stale=false
let serial=101,event=0,fault='',price=2500,period='',mode=false
const pack=(n)=>String(Number(n.toFixed(8)))
const events=[]
const conditional=x=>x.algoStatus==='NEW'
const resting=x=>['NEW','PARTIALLY_FILLED'].includes(x.status)
function trade(q,kind,avg=price){
 const direction=q.side==='BUY'?1:-1,qty=Number(q.quantity),o=positions.get(q.symbol)||0
 const f=kind==='empty'?0:kind==='partial'?Math.floor(qty*500)/1000:qty
 const done=q.reduceOnly==='true'?(o*direction<0?Math.min(Math.abs(o),f):0):f
 const orderId=serial++
 const r={symbol:q.symbol,orderId,clientOrderId:q.newClientOrderId||'trigger'+orderId,origQty:q.quantity,
  avgPrice:done?String(avg):'0',executedQty:pack(done),side:q.side,type:q.type,price:q.price||'0',reduceOnly:q.reduceOnly==='true',
  status:done===qty?'FILLED':q.timeInForce==='GTC'?(done?'PARTIALLY_FILLED':'NEW'):'EXPIRED',timeInForce:q.timeInForce||'GTC',updateTime:stamp()}
 positions.set(q.symbol,Number(pack(o+direction*done)))
 if(done)fills.set(orderId,[{orderId,id:serial++,symbol:q.symbol,side:q.side,qty:pack(done),price:pack(avg),commission:pack(done*avg*.0004),commissionAsset:'USDT',time:stamp()}])
 orders.set(r.clientOrderId,r)
 return r
}
function trigger(){
 for(const a of algos.values())if(conditional(a)){
  const position=positions.get(a.symbol)||0
  if(a.closePosition&&(a.side==='SELL'?position<=0:position>=0))continue
  const t=trade({...a,type:'MARKET',reduceOnly:'true',quantity:a.closePosition?pack(Math.abs(position)):a.quantity},'full',Number(a.triggerPrice)-.1)
  a.algoStatus='FINISHED';a.actualOrderId=String(t.orderId);a.actualPrice=t.avgPrice;a.triggerTime=stamp()
 }
}
import {windowBudget} from './mock-rate.mjs'
const charge=windowBudget()
const mainnet=process.argv.includes('--simulate-production')
const signing=generateKeyPairSync('ed25519')
const rotation=['replacement','foreign'].map(name=>({name,api:randomBytes(24).toString('hex'),pair:generateKeyPairSync('ed25519')}))
const server=createServer((req,res)=>{
 function end(x,status=200,extra={}){
  res.writeHead(status,{'Content-Type':'application/json','X-MBX-ORDER-COUNT-10S':pressure?'999':'3','X-MBX-ORDER-COUNT-1D':'80',...extra})
  res.end(JSON.stringify(x))
 }
 try{
  const u=new URL(req.url,'http://localhost'),q=Object.fromEntries(u.searchParams),path=u.pathname
  if(!charge('ip',/v3\/(account|positionRisk)$/.test(path)||path.endsWith('/userTrades')?5:1,2400)){
   res.writeHead(429,{'Content-Type':'application/json','Retry-After':'1'});return res.end(JSON.stringify({code:-1003}))
  }
  const symbol=q.symbol,now=stamp(),method=req.method
  const pub=['time','premiumIndex','ticker/24hr','exchangeInfo'].includes(path.slice(path.startsWith('/api/v3/')?8:9))
  if(!pub){
   const content=u.search.slice(1).split('&signature=')[0]
   const pair=rotation.find(x=>x.api===req.headers['x-mbx-apikey'])?.pair??signing
   const valid=mainnet?verify(null,Buffer.from(content),pair.publicKey,Buffer.from(q.signature??'','base64')):q.signature===createHmac('sha256',secret).update(content).digest('hex')
   if(req.headers['x-mbx-apikey']!==key&&(!mainnet||pair===signing)||!valid||Math.abs(now-Number(q.timestamp))>5000||q.recvWindow!=='5000')return end({code:-1022},400)
  }else if(req.headers['x-mbx-apikey']||q.signature)return end({code:-2015},401)
  events.push({path,method,type:q.type,side:q.side,when:now,reduce:q.reduceOnly==='true'})
  if(fault==='rate'){fault='';return end({code:-1003},429,{'Retry-After':'1'})}
  if(fault==='auth'&&!pub)return end({code:-2015,msg:'Rejected'},401)
  if(fault==='dropProtect'&&method==='POST'&&path==='/fapi/v1/algoOrder'||
     fault==='dropClose'&&method==='POST'&&path==='/fapi/v1/order'&&q.reduceOnly==='true'&&q.timeInForce==='IOC'||
     fault==='dropCancel'&&method==='DELETE'){
   fault='';return req.socket.destroy()
  }
  if(fault==='holdCancel'&&method==='DELETE')return end({code:-1003},429,{'Retry-After':'1'})
  if(fault==='offline')return req.socket.destroy()
  if(mainnet&&path==='/sapi/v1/account/apiRestrictions'&&method==='GET')return end({enableReading:true,enableSpotAndMarginTrading:true,enableFutures:true,enableWithdrawals:false,enableInternalTransfer:false,permitsUniversalTransfer:false,enableMargin:false})
  if(path.startsWith('/api/v3/'))return spot.handle(path.slice(8),method,q,{uid:rotation[1].api===req.headers['x-mbx-apikey']?20202:12001,skew,stale,fault,clear:()=>fault='',resetStale:()=>stale=false,drop:()=>req.socket.destroy()},end)
  if(method==='GET'){
   if(path==='/fapi/v1/time')return end({serverTime:now+skew})
   if(path==='/fapi/v1/income'&&q.incomeType==='FUNDING_FEE')return end([])
   if(path==='/fapi/v1/exchangeInfo')return end({timezone:'UTC',serverTime:now+skew,rateLimits:[
      {rateLimitType:'REQUEST_WEIGHT',interval:'MINUTE',intervalNum:1,limit:2400},
      {rateLimitType:'ORDERS',interval:'SECOND',intervalNum:10,limit:100},
      {rateLimitType:'ORDERS',interval:'DAY',intervalNum:1,limit:200000}],
    symbols:['ETHUSDT','BTCUSDT','SOLUSDT'].map(symbol=>({symbol,baseAsset:symbol.slice(0,-4),quoteAsset:'USDT',marginAsset:'USDT',
    status:'TRADING',contractType:'PERPETUAL',orderTypes:['LIMIT','MARKET','STOP_MARKET'],filters:[
     {filterType:'PRICE_FILTER',tickSize:'0.10'},{filterType:'LOT_SIZE',minQty:'0.001',maxQty:'10000',stepSize:'0.001'},
     {filterType:'MIN_NOTIONAL',notional:'5'}]}))})
   if(path==='/fapi/v1/ticker/24hr')return end({symbol,closeTime:now,lastPrice:String(price),quoteVolume:'55500000.5'})
   if(path==='/fapi/v1/premiumIndex')return end({symbol,time:now,markPrice:String(price)})
   if(path==='/fapi/v1/positionSide/dual')return end({dualSidePosition:mode})
   if(path==='/fapi/v1/multiAssetsMargin')return end({multiAssetsMargin:false})
   if(path==='/fapi/v3/account')return end({assets:[{asset:'USDT',walletBalance:'1000',availableBalance:fault==='low'?'0':'950',openOrderInitialMargin:'50'}]})
   if(path==='/fapi/v3/positionRisk')return end(positions.get(symbol)?[{symbol,positionAmt:String(positions.get(symbol)),positionSide:'BOTH',markPrice:String(price),isolatedMargin:'10'}]:[])
   if(path==='/fapi/v1/openOrders')return end([...orders.values()].filter(x=>x.symbol===symbol&&resting(x)))
   if(path==='/fapi/v1/openAlgoOrders')return end([...algos.values()].filter(x=>x.symbol===symbol&&conditional(x)))
   if(path==='/fapi/v1/userTrades')return end(q.orderId?fills.get(+q.orderId)??[]:[...fills.values()].flat().filter(f=>f.symbol===symbol))
   if(path==='/fapi/v1/order'){
    const row=q.orderId?[...orders.values()].find(x=>x.orderId===+q.orderId):orders.get(q.origClientOrderId)
    if(row&&stale){stale=false;return end({...row,status:'NEW',executedQty:'0',avgPrice:'0'})}
    return row?end(row):end({code:-2013},400)
   }
   if(path==='/fapi/v1/algoOrder')return algos.has(q.clientAlgoId)?end(algos.get(q.clientAlgoId)):end({code:-2013},400)
  }
  if(method==='POST'){
   if(path==='/fapi/v1/order/test')return end({})
   if(path==='/fapi/v1/marginType'&&q.marginType==='ISOLATED'){isolated.add(symbol);return end({code:200,msg:'success'})}
   if(path==='/fapi/v1/leverage'){leverage.set(symbol,+q.leverage);return end({symbol,leverage:+q.leverage})}
   if(!leverage.has(symbol)||!isolated.has(symbol))return end({code:-4047},400)
   if(path==='/fapi/v1/order'){
    if(fault==='miss'){fault='';return req.socket.destroy()}
    if(fault==='rejectTick'){fault='';return end({code:-1111},400)}
    if(orders.has(q.newClientOrderId))return end({code:-4116},400)
    const crosses=q.type==='MARKET'||(q.side==='BUY'?+q.price>=price:+q.price<=price)
    const row=trade(q,crosses?(fault==='partial'?'partial':'full'):'empty')
    if(fault==='crash'||fault==='crashAfterBuy'&&(positions.get(symbol)??0)>0){fault='';return}
    if(fault==='lost'){fault='';return end({msg:'Unknown error'},503)}
    if(fault==='partial')fault=''
    return end(row)
   }
   if(path==='/fapi/v1/algoOrder'&&q.type==='STOP_MARKET'&&(q.closePosition==='true'?q.quantity===undefined&&q.reduceOnly===undefined:q.reduceOnly==='true'&&+q.quantity>0)&&q.workingType==='MARK_PRICE'){
    if(fault==='noStop')return end({code:-2021},400)
    const row={algoId:serial++,clientAlgoId:q.clientAlgoId,symbol,side:q.side,closePosition:q.closePosition==='true',quantity:q.quantity??'0',triggerPrice:q.triggerPrice,reduceOnly:true,algoStatus:'NEW',createTime:now}
    algos.set(row.clientAlgoId,row);return end(row)
   }
  }
  if(method==='DELETE'){
   if(path==='/fapi/v1/order'){
    const r=orders.get(q.origClientOrderId)
    if(r&&resting(r)){r.status='CANCELED';return end(r)}
   }
   if(path==='/fapi/v1/algoOrder'){
    const r=algos.get(q.clientAlgoId)
    if(r&&conditional(r)){r.algoStatus='CANCELED';return end({code:'200',msg:'success'})}
   }
   return end({code:-2011},400)
  }
  end({code:-1000},404)
 }catch{end({code:-1000},500)}
})
server.listen(0,'127.0.0.1',()=>{
 const answer=x=>process.stdout.write(JSON.stringify(x)+'\n')
 answer({port:server.address().port})
 // Auth material is random per process and handed to the synthetic native helper via pipe only.
 createInterface({input:process.stdin}).on('line',line=>{
  const p=JSON.parse(line)
  if(mainnet&&['replacement','foreign'].includes(p.op)){
   const alt=rotation.find(x=>x.name===p.op)
   return answer({api:alt.api,seed:alt.pair.privateKey.export({format:'der',type:'pkcs8'}).subarray(-32).toString('base64')})
  }
  if(p.op==='fixture')return answer(mainnet?{api:key,seed:signing.privateKey.export({format:'der',type:'pkcs8'}).subarray(-32).toString('base64')}:{api:key,secret})
  spot.control(p.op,p.px)
  if(p.op==='trigger')trigger()
  if(p.op==='dropStop')for(const o of algos.values())if(conditional(o))o.algoStatus='CANCELED'
  if(p.op==='manualCancel')for(const o of orders.values())if(resting(o))o.status='CANCELED'
  if(p.op==='quote')price=p.px
  if(p.op==='sleepThree'||p.op==='crossThree'){
   const side=p.side==='sell'?'sell':'buy',dir=side==='buy'?1:-1
   const ladder=[...orders.values()].filter(r=>r.status==='NEW'&&r.side===side.toUpperCase()&&!r.reduceOnly).sort((a,b)=>dir*(b.price-a.price)).slice(0,3)
   for(const r of ladder){
    const n=+r.origQty
    positions.set(r.symbol,Number(pack((positions.get(r.symbol)||0)+dir*n)))
    Object.assign(r,{status:'FILLED',avgPrice:r.price,executedQty:r.origQty,updateTime:stamp()})
    fills.set(r.orderId,[{orderId:r.orderId,id:serial++,symbol:r.symbol,side:r.side,qty:r.origQty,price:r.price,commission:pack(n*r.price*.0004),commissionAsset:'USDT',time:stamp()}])
   }
   if(p.op==='sleepThree')trigger()
 }
 if(p.op==='fillTarget'){
  for(const r of orders.values()){
   if(!resting(r)||!r.reduceOnly||r.type!=='LIMIT'||r.side!=='SELL')continue
   const qty=Math.min(+(positions.get(r.symbol)||0),+r.origQty-Number(r.executedQty))
   if(qty<=0)continue
   const stampMs=stamp()
   price=Number(r.price)
   positions.set(r.symbol,Number(pack(positions.get(r.symbol)-qty)))
   Object.assign(r,{status:'FILLED',avgPrice:r.price,executedQty:pack(qty),updateTime:stampMs})
   fills.set(r.orderId,[{orderId:r.orderId,id:serial++,symbol:r.symbol,side:r.side,qty:pack(qty),price:r.price,commission:pack(qty*price*.0004),commissionAsset:'USDT',time:stampMs}])
  }
 }
 if(p.op==='crossGrid'){
   price=2480
   for(const r of orders.values()){
    if(r.status!=='NEW'||r.side!=='BUY'||Number(r.price)!==price||r.reduceOnly)continue
    const n=+r.origQty
    positions.set(r.symbol,Number(pack((positions.get(r.symbol)||0)+n)))
    Object.assign(r,{status:'FILLED',avgPrice:pack(price),executedQty:r.origQty,updateTime:stamp()})
    fills.set(r.orderId,[{orderId:r.orderId,id:serial++,symbol:r.symbol,side:r.side,qty:r.origQty,price:pack(price),commission:pack(n*price*.0004),commissionAsset:'USDT',time:stamp()}])
   }
  }
  if(p.op==='advance')offset=p.ms
  if(p.op==='clock')skew=p.ms
  if(p.op==='pressure')pressure=p.enabled
  if(p.op==='stale')stale=true
  if(p.op==='fault')fault=p.kind
  if(p.op==='mode')mode=p.dual
  if(['manualFlat','liquidate','halve'].includes(p.op)){
  const size=positions.get('ETHUSDT')??0
  if(size)trade({symbol:'ETHUSDT',side:size>0?'SELL':'BUY',quantity:pack(Math.abs(size)/(p.op==='halve'?2:1)),type:'MARKET',reduceOnly:'true',newClientOrderId:(p.op==='liquidate'?'autoclose-':'manual-')+serial},'full')
 }
 if(p.op==='position')positions.set('ETHUSDT',p.size)
  answer({spot:spot.state(),events,positions:Object.fromEntries(positions),open:[...orders.values()].filter(resting).length,
   protected:[...algos.values()].filter(conditional).map(x=>x.closePosition?'whole':x.quantity),trades:fills.size})
 }).on('close',()=>{server.closeAllConnections();server.close()})
})
