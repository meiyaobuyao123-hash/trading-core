import {Markets} from '../packages/core/src/market/index.js'
import assert from 'node:assert/strict'
const endpoint='https://api.hyperliquid.xyz/info'
const capture:any[]=[]
const data=new Markets(async (url:any,init:any)=>{
  assert(String(url)===endpoint && init.method==='POST'&&JSON.parse(init.body).type==='metaAndAssetCtxs')
  const r=await fetch(url,{...init,redirect:'error'})
  capture.push(r.status)
  return r
})
try{
 const r=await data.query('market.overview',{coins:['ETH','BTC']})
 const res=await fetch(endpoint,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({type:'metaAndAssetCtxs'}),redirect:'error',signal:AbortSignal.timeout(10000)})
 capture.push(res.status)
 assert(res.ok)
 const [meta,ctx]=await res.json() as any
 for(const symbol of ['BTC','ETH']){
  const a=Number(r.items.find((x:any)=>x.symbol===symbol).markPrice)
  const b=Number(ctx[meta.universe.findIndex((x:any)=>x.name===symbol)].markPx)
  console.log(new Date().toISOString(),symbol,a,b,100*Math.abs(a/b-1))
  assert(a>0&&a!==102&&Math.abs(a/b-1)<=.005)
 }
}catch(e:any){console.error('verification failed',capture,e.name,e.cause?.code);process.exitCode=1}
