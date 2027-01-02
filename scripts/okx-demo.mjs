// OKX V5 local fixture. Separate order IDs, algo lifecycles and contract accounting.
import {createServer} from 'node:http'
import {createInterface} from 'node:readline'
import {randomBytes,createHmac} from 'node:crypto'
import D from 'decimal.js'
const key=()=>randomBytes(24).toString('hex')
const fixture={api:key(),passphrase:key(),secret:key()}
const replacement={api:key(),passphrase:key(),secret:key()},foreign={api:key(),passphrase:key(),secret:key()}
const events=[],orders=new Map(),algos=new Map(),allOrders=()=>Array.from(orders.values())
const live=x=>['live','partially_filled'].includes(x.state)
const open=()=>allOrders().filter(live),guards=()=>[...algos.values()].filter(live)
const perp='ETH-USDT-SWAP',spot='ETH-USDT'
const unit=x=>x.instId===perp?'0.1':'1'
const locked=()=>guards().filter(x=>x.instId===spot).reduce((s,r)=>s.add(r.sz),new D(0))
let seq=800000,skew=0,offset=0,stale=false,fault='',pressure=false
let eth=new D('2.5'),pos=new D(0),cash=new D(6000),last=2500
const clock=()=>Date.now()+offset
const ack=x=>({...x,sCode:'0',sMsg:''})
function fill(x,px,part=false){
 const buy=x.side==='buy',swap=x.instId===perp
 const n=part?new D(x.sz).div(2).toDP(swap?3:5,D.ROUND_DOWN):new D(x.sz)
 const coins=n.mul(unit(x)),value=coins.mul(px)
 const base=!swap&&buy,fee=(base?coins:value).mul('0.001')
 if(swap){pos=pos.add(buy?n:n.neg());cash=cash.sub(fee)}
 else{eth=eth.add(buy?coins.sub(fee):coins.neg());cash=cash.add(buy?value.neg():value.sub(fee))}
 Object.assign(x,{fillTime:String(clock()),accFillSz:n.toFixed(),avgPx:String(px),fee:fee.neg().toFixed(),feeCcy:base?'ETH':'USDT',state:part?(x.ordType==='ioc'?'canceled':'partially_filled'):'filled'})
}
function submit(x){
 const r={...x,ordId:String(++seq),accFillSz:'0',avgPx:'',fee:'0',feeCcy:'',state:'live'}
 orders.set(r.clOrdId,r)
 return r
}
function trigger(tp){
 for(const a of guards()){
  if(tp&&!a.tpTriggerPx)continue
  if(a.closeFraction&&(a.side==='sell'?!pos.gt(0):!pos.lt(0)))continue
  const child=submit({instId:a.instId,sz:a.closeFraction?pos.abs().toFixed():a.sz,side:a.side,ordType:'market',clOrdId:'child'+a.algoId})
  fill(child,tp?a.tpTriggerPx:new D(a.slTriggerPx).sub('0.1').toFixed())
  Object.assign(a,{state:'effective',ordIdList:[child.ordId],ordId:child.ordId})
 }
}
import {windowBudget} from './mock-rate.mjs'
const charge=windowBudget()
const mainnet=process.argv.includes('--simulate-production')
const server=createServer(async(req,res)=>{
 const send=(data=[],code='0',http=200)=>{
  res.writeHead(http,{'Content-Type':'application/json',...(http===429?{'Retry-After':'1'}:{})})
  res.end(JSON.stringify({code,msg:code==='0'?'':'rejected',data:Array.isArray(data)?data:[data]}))
 }
 const refused=()=>send({sCode:'51000',sMsg:'Parameter error'},'1')
 try{
  const url=new URL(req.url,'http://localhost'),path=url.pathname,m=req.method,h=req.headers
  let raw=''
  for await(const b of req)raw+=b
  const args=raw?JSON.parse(raw):Object.fromEntries(url.searchParams),q=Array.isArray(args)?args[0]:args
  const area=path.slice(8),pub=/^(public|market)\//.test(area)
  const ceiling={'account/balance':10,'account/positions':10,'trade/order':60,'trade/order-algo':20,'trade/orders-pending':60,'trade/orders-algo-pending':20,'trade/fills':60,'market/tickers':20,'market/ticker':20,'public/time':10,'public/instruments':20}[area]
  if(ceiling&&!charge(m+area,1,ceiling,2000))return send([],'50011',429)
  const now=clock()
  events.push({path,method:m,type:q.ordType,side:q.side,when:now,reduce:q.reduceOnly===true,spot:q.instId===spot})
  if((mainnet?h['x-simulated-trading']!==undefined:h['x-simulated-trading']!=='1')||pub&&h['ok-access-key'])return send([],'50101',401)
  if(!pub){
   const selected=[fixture,replacement,foreign].find(x=>x.api===h['ok-access-key'])??fixture
   const stamp=h['ok-access-timestamp']
   const sig=createHmac('sha256',selected.secret).update(stamp+m+req.url+raw).digest('base64')
   if(fault==='auth'||sig!==h['ok-access-sign']||h['ok-access-key']!==selected.api||h['ok-access-passphrase']!==selected.passphrase||Math.abs(Date.parse(stamp)-now)>5000)return send([],'50113',401)
  }
  if(fault==='rate'){fault='';return send([],'50011',429)}
  if(m==='POST'&&(fault==='dropProtect'&&area==='trade/order-algo'||
    fault==='dropClose'&&area==='trade/order'&&q.reduceOnly&&q.ordType==='ioc'||
    fault==='dropCancel'&&area.startsWith('trade/cancel-'))){
   fault='';return req.socket.destroy()
  }
  if(fault==='offline')return req.socket.destroy()
  if(m==='GET'){
   if(area==='public/time')return send({ts:String(now+skew)})
   if(area==='public/instruments')return send({instId:q.instId,instType:q.instType,ctType:'linear',ctValCcy:'ETH',settleCcy:'USDT',baseCcy:'ETH',quoteCcy:'USDT',state:'live',ctVal:'0.1',lotSz:q.instId===perp?'0.001':'0.00001',minSz:q.instId===perp?'0.01':'0.001',tickSz:'0.1'})
   if(area==='market/tickers')return send({instId:q.instType==='SWAP'?perp:spot,last:String(last),volCcy24h:'50000000',ts:String(now)})
   if(area==='account/config')return send({uid:h['ok-access-key']===foreign.api?'20203':'12002',perm:'read_only,trade',posMode:'net_mode',acctLv:'2'})
   if(area==='account/trade-fee')return send({taker:'-0.001'})
   if(area==='account/bills'&&q.type==='8')return send([])
   if(area==='account/balance')return send({totalEq:cash.toFixed(),details:[{ccy:'USDT',availBal:fault==='low'?'0':cash.toFixed()},{ccy:'ETH',availBal:eth.sub(locked()).toFixed(),cashBal:eth.toFixed(),frozenBal:locked().toFixed()}]})
   if(area==='trade/orders-pending')return send(open().filter(r=>r.instId===q.instId))
   if(area==='trade/orders-algo-pending')return send(guards().filter(r=>r.instId===q.instId))
   if(area==='trade/fills')return send(allOrders().filter(r=>r.instId===q.instId&&+r.accFillSz>0).map(r=>({
    instId:r.instId,side:r.side,ordId:r.ordId,fillPx:r.avgPx,fillSz:r.accFillSz,ts:r.fillTime,fee:r.fee,feeCcy:r.feeCcy})))
   if(area==='account/positions')return send(pos.eq(0)?[]:[{instId:perp,posSide:'net',mgnMode:'isolated',pos:pos.toFixed()}])
   if(area==='trade/order-algo')return algos.has(q.algoClOrdId)?send(algos.get(q.algoClOrdId)):send([],'51603')
   if(area==='trade/order'){
    const r=q.ordId?allOrders().find(x=>x.ordId===q.ordId):orders.get(q.clOrdId)
    if(stale&&r?.state==='partially_filled'){stale=false;return send({...r,state:'live',accFillSz:'0',fee:'0',avgPx:''})}
    return r?send(r):send([],'51603')
   }
  }
  if(m!=='POST'||![perp,spot].includes(q.instId))return refused()
  if(area==='account/set-leverage')return q.mgnMode==='isolated'?send(q):refused()
  if(!(Number(h.exptime)>now&&Number(h.exptime)<=now+15000))return refused()
  if(area==='trade/cancel-order'||area==='trade/cancel-algos'){
   const a=q.algoId?guards().find(x=>x.algoId===q.algoId):orders.get(q.clOrdId)
   if(!a||a.instId!==q.instId||!live(a))return refused()
   a.state='canceled';return send(ack(a))
  }
  if(q.tdMode!==(q.instId===perp?'isolated':'cash'))return refused()
  if(q.closeFraction!==undefined){
   if(q.closeFraction!=='1'||q.sz!==undefined||area!=='trade/order-algo'||q.instId!==perp||q.posSide!=='net'||!q.reduceOnly||
      pos.isZero()||guards().some(a=>a.closeFraction&&a.instId===q.instId))return refused()
  }else if(!(q.sz>0))return refused()
  if(q.instId===spot&&q.side==='sell'&&eth.sub(locked()).lt(q.sz))return refused()
  if(area==='trade/order-algo'){
   if(fault==='noStop'||!q.slTriggerPx||q.slOrdPx!=='-1'||q.instId===perp&&!q.reduceOnly||algos.has(q.algoClOrdId))return refused()
   const row={...q,algoId:String(++seq),state:'live',ordIdList:[]}
   algos.set(q.algoClOrdId,row)
   return send(ack({algoId:row.algoId,algoClOrdId:q.algoClOrdId}))
  }
  if(area!=='trade/order'||orders.has(q.clOrdId)||!['limit','ioc'].includes(q.ordType))return refused()
  if(fault==='rejectTick'||(pressure&&q.side==='buy'&&!q.reduceOnly)){fault='';return refused()}
  if(fault==='miss'){fault='';return req.socket.destroy()}
  const row=submit(q)
  if(q.side==='buy'?+q.px>=last:+q.px<=last)fill(row,last,fault==='partial')
  else if(q.ordType==='ioc')row.state='canceled'
  if(fault==='partial')fault=''
  if(fault==='lost'){fault='';return req.socket.destroy()}
  if(fault==='crash'||fault==='crashAfterBuy'&&pos.gt(0)){fault='';return}
  return send(ack({ordId:row.ordId,clOrdId:q.clOrdId}))
 }catch{return refused()}
})
const answer=x=>process.stdout.write(JSON.stringify(x)+'\n')
server.listen(0,'127.0.0.1',()=>answer({port:server.address().port}))
createInterface({input:process.stdin}).on('line',l=>{
 const p=JSON.parse(l)
 if(p.op==='replacement')return answer(replacement)
 if(p.op==='foreign')return answer(foreign)
 if(p.op==='fixture')return answer(fixture)
 if(p.op==='quote')last=p.px
 if(p.op==='sleepThree'||p.op==='crossThree'){
   const side=p.side==='sell'?'sell':'buy',dir=side==='buy'?1:-1
   for(const r of open().filter(r=>r.instId===perp&&r.side===side&&!r.reduceOnly).sort((a,b)=>dir*(b.px-a.px)).slice(0,3))fill(r,r.px)
   if(p.op==='sleepThree')trigger(false)
 }
 if(p.op==='fillTarget'){
  for(const r of open())if(r.instId===perp&&r.side==='sell'&&r.state==='live'&&r.ordType==='limit'&&+r.px>last){last=+r.px;fill(r,last)}
 }
 if(p.op==='crossGrid'){
  last=2480
  for(const r of open())if(r.instId===perp&&r.side==='buy'&&r.state==='live'&&+r.px===last)fill(r,last)
 }
 if(p.op==='advance')offset=p.ms
 if(p.op==='clock')skew=p.ms
 if(p.op==='stale')stale=true
 if(p.op==='fault')fault=p.kind
 if(p.op==='pressure')pressure=p.enabled
 if(['trigger','profit'].includes(p.op))trigger(p.op==='profit')
 if(p.op==='dropStop')for(const a of guards())a.state='canceled'
 if(['manualFlat','liquidate','halve'].includes(p.op)&&!pos.eq(0)){
  const x=submit({instId:perp,side:pos.gt(0)?'sell':'buy',sz:pos.abs().div(p.op==='halve'?2:1).toFixed(),ordType:'market',clOrdId:'manual'+seq,category:p.op==='liquidate'?'full_liquidation':'normal'})
  fill(x,last)
 }
 if(p.op==='manualCancel')for(const o of open())o.state='canceled'
 const pending=isSpot=>guards().filter(a=>(a.instId===spot)===isSpot).map(a=>a.closeFraction?'whole':new D(a.sz).mul(unit(a)).toFixed())
 const count=id=>allOrders().filter(x=>x.instId===id&&+x.accFillSz>0).length
 answer({events,positions:{ETHUSDT:+pos.mul('0.1')},open:open().filter(r=>r.instId===perp).length,protected:pending(false),trades:count(perp),
 spot:{active:guards().filter(a=>a.instId===spot).length+open().filter(r=>r.instId===spot).length,coin:eth.toFixed(),locked:locked().toFixed(),protections:pending(true),count:count(spot)}})
}).on('close',()=>{server.closeAllConnections();server.close()})
