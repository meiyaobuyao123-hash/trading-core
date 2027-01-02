// Independent loopback exchange after the test runner has negotiated synthetic AES material.
import {createServer} from 'node:net'
import {createHash,createDecipheriv,createCipheriv,randomBytes,generateKeyPairSync,publicEncrypt,privateDecrypt,constants} from 'node:crypto'
import assert from 'node:assert/strict'
import pb from '../.build/readonly/order.cjs'
import qpb from '../.build/readonly/codec.cjs'
let mark=100,regular=true,unlocked=false,beats=0,beatRequired=false,reverse=false
const names={1004:'KeepAlive',2001:'Trd_GetAccList',2101:'Trd_GetFunds',2102:'Trd_GetPositionList',3203:'Qot_GetSecuritySnapshot',3223:'Qot_GetMarketState',2201:'Trd_GetOrderList',2202:'Trd_PlaceOrder',2205:'Trd_ModifyOrder'}
let preOpen=false,gtcDenied=false,gtcCount=0,dayCount=0
const hk=process.argv.includes('--hk')
const clearDemo=process.argv.includes('--loopback-sim')
const {privateKey,publicKey}=clearDemo?{}:generateKeyPairSync('rsa',{modulusLength:1024})
const key=Buffer.from(randomBytes(8).toString('hex')),iv=Buffer.from(randomBytes(8).toString('hex'))
const list=[]
let inventory=process.argv.includes('--flat')?0:8,cash=5000,seq=0,nextDrop
const clients=new Set()
const server=createServer(socket=>{
 clients.add(socket);socket.once('close',()=>clients.delete(socket))
 let input=Buffer.alloc(0),active=false,lastBeat=Date.now()
 const timer=setInterval(()=>{if(active&&beatRequired&&Date.now()-lastBeat>2500)socket.destroy()},250)
 socket.on('close',()=>clearInterval(timer))
 socket.on('error',()=>{})
 socket.on('data',data=>{
  try{
   input=Buffer.concat([input,data])
   while(input.length>=44){
    const h=Buffer.from(input.subarray(0,44)),n=h.readUInt32LE(12),op=h.readUInt32LE(2)
    assert.ok((active?names[op]:op===1001)&&h.toString('ascii',0,2)==='FT'&&n<100000)
    if(n+44>input.length)return
    if(!active){
     const raw=clearDemo?input.subarray(44,44+n):privateDecrypt({key:privateKey,padding:constants.RSA_PKCS1_PADDING},input.subarray(44,44+n))
     assert.equal(pb.lookupType('InitConnect.Request').decode(raw).c2s.packetEncAlgo,clearDemo?-1:2)
     assert.ok(createHash('sha1').update(raw).digest().equals(h.subarray(16,36)))
     const type=pb.lookupType('InitConnect.Response')
     const reply=type.encode(type.fromObject({retType:0,s2c:{connID:'71',serverVer:1014,loginUserID:'13',connAESKey:key.toString(),aesCBCiv:iv.toString(),keepAliveInterval:beatRequired?1:15}})).finish()
     const out=clearDemo?reply:publicEncrypt({key:publicKey,padding:constants.RSA_PKCS1_PADDING},reply)
     createHash('sha1').update(reply).digest().copy(h,16)
     h.writeUInt32LE(out.length,12)
     socket.write(Buffer.concat([h,out]));input=input.subarray(44+n);active=true;seq=1;continue
    }
    const dec=clearDemo?null:createDecipheriv('aes-128-cbc',key,iv)
    const clear=clearDemo?input.subarray(44,44+n):Buffer.concat([dec.update(input.subarray(44,44+n)),dec.final()])
    input=input.subarray(44+n)
    assert.ok(createHash('sha1').update(clear).digest().equals(h.subarray(16,36)))
    assert.ok(h.readUInt32LE(8)>seq)
    seq=h.readUInt32LE(8)
    const codec=op>=3200?qpb:pb
    const type=codec.lookupType(names[op]+'.Request')
    const {c2s:req}=type.toObject(type.decode(clear),{longs:String})
    const {header}=req
    if([2101,2102,2201,2202,2205].includes(op)){
     assert.equal(header.trdMarket,hk?1:2)
     assert.equal(header.accID,header.trdEnv===1?'56789':'123')
    }
    let state={header},retType=0
    if(op===1004){lastBeat=Date.now();beats++;state={time:req.time}}
    else if(op===2001)state={accList:[{trdEnv:0,accID:'123',trdMarketAuthList:[hk?1:2]},{trdEnv:1,accID:'56789',trdMarketAuthList:[hk?1:2]}]}
    else if(op===2101)state.funds={power:cash,totalAssets:cash+inventory*100,cash,marketVal:inventory*100,frozenCash:0,debtCash:0,avlWithdrawalCash:0}
    else if(op===2102)state.positionList=[{positionID:'5',positionSide:1,code:hk?'00700':'AAPL',name:'Example',qty:inventory,canSellQty:inventory,price:100,val:inventory*100,plVal:0}]
    else if(op===3203)state={snapshotList:[{basic:{security:req.securityList[0],type:3,isSuspend:false,listTime:'2001-01-02',lotSize:1,priceSpread:.01,updateTime:'2027-01-01 11:17:00',updateTimestamp:Date.now()/1000,highPrice:102,openPrice:99,lowPrice:96,lastClosePrice:98,curPrice:mark,volume:71000,turnover:7100000,turnoverRate:2,askPrice:mark+.01,bidPrice:mark-.01}}]}
    else if(op===3223)state={marketInfoList:[{security:req.securityList[0],name:'Example',marketState:regular?3:preOpen?8:6}]}
    else if(op===2202&&header.trdEnv===1&&!unlocked)retType=-1
    else if(op===2202&&!regular&&req.orderType!==10)retType=-1
    else if(op===2202&&req.orderType===10&&req.timeInForce===1&&gtcDenied){gtcCount++;retType=-2}
    else if(op===2202){
     if(req.orderType===10&&req.timeInForce===0)dayCount++
     assert.equal(req.packetID.serialNo,seq)
     assert.equal(req.packetID.connID,'71')
     assert.ok(req.orderType===1||req.orderType===10&&header.trdEnv===1&&req.trdSide===2)
     if(nextDrop==='before'){nextDrop=undefined;return socket.destroy()}
     const orderID=String(5000+list.length)
     const {trdSide,orderType,qty,code,price,remark}=req
     const buy=trdSide===1
     if((buy?cash<qty*price:qty>inventory)||!Number.isInteger(qty)||list.some(x=>x.remark===remark))retType=-1
     else{
      const fillQty=orderType===10||buy&&price<100?0:qty===7?2:qty
      const orderStatus=fillQty===0?5:fillQty<qty?10:11
      cash+=(buy?-1:1)*fillQty*100
      inventory+=(buy?1:-1)*fillQty
      list.push({orderID,orderIDEx:orderID,code,name:'Example',trdSide,orderType,qty,price,remark,orderStatus,fillQty,fillAvgPrice:fillQty?100:0,createTime:'2026-12-18 10:10:01',updateTime:'2026-12-18 10:10:01'})
      if(nextDrop==='after'){nextDrop=undefined;return socket.destroy()}
      Object.assign(state,{orderID,orderIDEx:orderID})
     }
    }else if(op===2205){
     assert.equal(req.forAll,false);assert.equal(req.modifyOrderOp,2)
     const row=list.find(x=>x.orderID===req.orderID)
     if(!row||![5,10].includes(row.orderStatus))retType=-1
     else{row.orderStatus=row.fillQty?14:15;Object.assign(state,{orderID:row.orderID,orderIDEx:row.orderID})}
    }else state.orderList=list
    const rt=codec.lookupType(names[op]+'.Response')
    const body=rt.encode(rt.fromObject(retType?{retType,errCode:9001,retMsg:retType===-2?'GTC not supported':'refused'}:{retType,s2c:state})).finish()
    const enc=clearDemo?null:createCipheriv('aes-128-cbc',key,iv)
    const out=clearDemo?body:Buffer.concat([enc.update(body),enc.final()])
    h.writeUInt32LE(out.length,12);createHash('sha1').update(body).digest().copy(h,16)
    socket.write(h.subarray(0,12));socket.write(Buffer.concat([h.subarray(12),out]))
   }
  }catch{socket.destroy()}
 })
})
server.listen(0,'127.0.0.1',()=>process.send({port:server.address().port,fixture:clearDemo?null:[...privateKey.export({type:'pkcs1',format:'der'})]}))
process.on('message',message=>{
 if(message?.preOpen)preOpen=true
 if(message?.expireDay)for(const o of list)if(o.orderType===10&&o.orderStatus===5)o.orderStatus=22
 if(message?.denyGtc)gtcDenied=true
 if(message?.mark)mark=Number(message.mark)
 if(message?.drop)nextDrop=message.drop
 if(message?.reverse&&list.length)list.at(-1).orderStatus=24
 if(typeof message?.regular==='boolean')regular=message.regular
 if(typeof message?.unlocked==='boolean')unlocked=message.unlocked
 if(typeof message?.heartbeat==='boolean')beatRequired=message.heartbeat
 if(message?.unplug)for(const socket of clients)socket.destroy()
 if(message?.probe){process.send({beats});return}
 process.send({cash,inventory,count:list.length,...(gtcDenied?{dayCount,gtcCount}:{})})
})
process.on('disconnect',()=>{server.close();process.exit()})
