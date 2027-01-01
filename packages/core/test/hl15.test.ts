import {expect,it} from 'vitest'
import {secp256k1} from '@noble/curves/secp256k1.js'
import {Hyperliquid,address,agentDigest,actionHash,validPrice} from '../src/trade/adapters/hyperliquid.js'
import {type Wire} from '../src/trade/adapters/transport.js'
import {fixture} from './sim15.js'
it('official SDK connection id',()=>{
 const action={type:'order',orders:[{a:4,b:true,p:'1670.1',s:'0.0147',r:false,t:{limit:{tif:'Ioc'}}}],grouping:'na'}
 expect(Buffer.from(actionHash(action,1677777606040)).toString('hex')).toBe('0fcbeda5ae3c4950a548021552a4fea2226858c4453571bf3f24ba017eac2908')
 expect(validPrice('1700.1',3)).toBe(true)
 expect(validPrice('1700.11',3)).toBe(false)
})
it('API wallet ownership, signed order and reduce-only protection via isolated broker',async()=>{
 const x=fixture('hyperliquid'),key=secp256k1.utils.randomSecretKey(),owner='0x'+'a'.repeat(40)
 const wallet=address(key),pub=secp256k1.getPublicKey(key)
 const requests:any[]=[]
 const wire:Wire=async r=>{
  expect(r.url.startsWith('https://api.hyperliquid.xyz/')).toBe(true)
  const b=JSON.parse(r.body!)
  let body
  if(b.type==='userRole'){expect(b.user).toBe(wallet);body={role:'agent',data:{user:owner}}}
  else if(b.action){
   const {nonce,expiresAfter,action,signature:s}=b
   expect(expiresAfter-nonce).toBe(15000)
   const sig=Buffer.from(s.r.slice(2)+s.s.slice(2),'hex')
   expect(secp256k1.verify(sig,agentDigest(actionHash(action,nonce,expiresAfter),true),pub,{prehash:false})).toBe(true)
   if(action.type==='updateLeverage'){expect(action.isCross).toBe(false);return {status:200,headers:new Headers(),body:{status:'ok'}}}
   const o=action.orders[0]
   requests.push(o)
   if(!o.r)x.state.qty=o.s
   body={status:'ok',response:{data:{statuses:[o.r?{resting:{oid:2}}:{filled:{totalSz:o.s,avgPx:o.p,oid:1}}]}}}
  }else{
   expect(b.user).toBe(owner)
   body=b.type==='orderStatus'?{status:'order',order:{status:'filled',order:{oid:1}}}:b.type==='userFillsByTime'?[{oid:1,tid:4,sz:'2',px:'10',fee:'0.001',feeToken:'USDC'}]:b.type==='extraAgents'?[{address:wallet,validUntil:x.state.now+900000000}]:b.type==='userFees'?{userCrossRate:'0.001'}:{withdrawable:'500'}
  }
  return {body,headers:new Headers(),status:200}
 }
 const context={time:x.host.time,snapshot:x.api.snapshot,position:x.api.position,target:(id:string)=>x.broker.db.find(id)!}
 const pair={asset:4,symbol:'ETH',szDecimals:3}
 expect(()=>new Hyperliquid(context,wallet,key,true,pair,wire)).toThrow()
 const live=new Hyperliquid(context,owner,key,true,pair,wire)
 x.host.venue=()=>live
 await expect(x.broker.submit(x.intent)).rejects.toThrow()
 await live.verify()
 expect((await x.broker.submit(x.intent)).state).toBe('filled')
 expect(requests).toHaveLength(2)
 expect(requests[1]).toMatchObject({a:4,r:true,b:false,s:'2',p:'7.2',t:{trigger:{triggerPx:'8',isMarket:true,tpsl:'sl'}}})
 expect(requests[1].c).not.toBe(requests[0].c)
 live.destroy();expect(key.every(x=>x===0)).toBe(true)
 x.broker.db.close()
})

it('spot protection uses same source and local exit after threshold',async()=>{
 const f=fixture('hyperliquid')
 const g={...f.grant,market:'spot' as const,strategy:'spot'}
 f.broker.confirm(g)
 await f.broker.submit({...f.intent,strategy:'spot'})
 expect(f.calls).toHaveLength(1)
 f.rules.price='7'
 f.rules.platform='binance'
 await expect(f.broker.reconcile('spot')).rejects.toThrow()
 expect(f.state.qty).toBe('2')
 f.rules.platform=g.platform
 await f.broker.reconcile('spot')
 expect(f.state.qty).toBe('0')
 expect(f.calls[1].intent.purpose).toBe('reduce')
 expect(f.broker.db.getGrant('spot').stopped).toBe(true)
 f.broker.db.close()
})
