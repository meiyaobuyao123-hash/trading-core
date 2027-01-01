// Independent loopback exchange after the test runner has negotiated synthetic AES material.
import {createServer} from 'node:net'
import {createHash,createDecipheriv,createCipheriv,randomBytes,generateKeyPairSync,publicEncrypt,privateDecrypt,constants} from 'node:crypto'
import assert from 'node:assert/strict'
import pb from '../.build/readonly/order.cjs'
const names={2201:'Trd_GetOrderList',2202:'Trd_PlaceOrder',2205:'Trd_ModifyOrder'}
const clearDemo=process.argv.includes('--loopback-sim')
const {privateKey,publicKey}=clearDemo?{}:generateKeyPairSync('rsa',{modulusLength:1024})
const key=Buffer.from(randomBytes(8).toString('hex')),iv=Buffer.from(randomBytes(8).toString('hex'))
const list=[]
let inventory=8,cash=5000,seq=0,nextDrop
const server=createServer(socket=>{
 let input=Buffer.alloc(0),active=false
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
     const reply=type.encode(type.fromObject({retType:0,s2c:{connID:'71',serverVer:1014,loginUserID:'13',connAESKey:key.toString(),aesCBCiv:iv.toString(),keepAliveInterval:15}})).finish()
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
    const type=pb.lookupType(names[op]+'.Request')
    const {c2s:req}=type.toObject(type.decode(clear),{longs:String})
    const {header}=req
    assert.deepEqual(header,{trdEnv:0,accID:'123',trdMarket:2})
    let state={header},retType=0
    if(op===2202){
     assert.equal(req.packetID.serialNo,seq)
     assert.equal(req.packetID.connID,'71')
     assert.equal(req.orderType,1)
     if(nextDrop==='before'){nextDrop=undefined;return socket.destroy()}
     const orderID=String(5000+list.length)
     const {trdSide,orderType,qty,code,price,remark}=req
     const buy=trdSide===1
     if((buy?cash<qty*price:qty>inventory)||!Number.isInteger(qty)||list.some(x=>x.remark===remark))retType=-1
     else{
      const fillQty=buy&&price<100?0:qty===7?2:qty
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
    const rt=pb.lookupType(names[op]+'.Response')
    const body=rt.encode(rt.fromObject(retType?{retType,errCode:9001}:{retType,s2c:state})).finish()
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
 if(message?.drop)nextDrop=message.drop
 process.send({cash,inventory,count:list.length})
})
process.on('disconnect',()=>{server.close();process.exit()})
