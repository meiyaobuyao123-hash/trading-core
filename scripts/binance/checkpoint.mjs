// A committed result consists of one atomic rename. No partially written result is considered completed.
import {mkdirSync,readFileSync,renameSync,writeFileSync,lstatSync,existsSync} from 'node:fs'
import {createHash,randomUUID} from 'node:crypto'
export function checkpoint(base){
 mkdirSync(base,{recursive:true,mode:0o700})
 if(!lstatSync(base).isDirectory())throw Error('invalid checkpoint directory')
 const file=key=>base+'/'+createHash('sha256').update(key).digest('hex')+'.json'
 return {
  read(key){
   const path=file(key)
   if(!existsSync(path))return null
   if(!lstatSync(path).isFile())throw Error('invalid checkpoint')
   const data=JSON.parse(readFileSync(path,'utf8'))
   if(data.key!==key||!Number.isFinite(data.time))throw Error('invalid checkpoint')
   return data
  },
  save(key,value){
   const path=file(key),tmp=path+'.'+randomUUID()
   writeFileSync(tmp,JSON.stringify({key,time:Date.now(),value}),{flag:'wx',mode:0o600,flush:true})
   renameSync(tmp,path)
  }
 }
}
export function groups(known,symbols){
 const wanted=new Set(known),live=new Set(symbols.map(s=>s.baseAsset))
 return {bundled:wanted.size,total:live.size,missing:[...wanted].filter(x=>!live.has(x)).sort(),extra:[...live].filter(x=>!wanted.has(x)).sort()}
}
export function spread(latest,bid,ask){
 if(![latest,bid,ask].every(n=>Number.isFinite(n)&&n>0)||ask<bid)throw Error('无效盘口')
 const gapPct=100*Math.max(0,bid-latest,latest-ask)/latest
 return {latest,bid,ask,gapPct,pass:gapPct<=0.5}
}
