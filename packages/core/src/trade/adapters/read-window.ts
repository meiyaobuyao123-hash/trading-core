import type {Wire} from './transport.js'

// One instance per environment and connected account. Never key by a signed URL.
// Keep urgent reconciliation and reference lookups outside the cache.
export function readingWindow(wire:Wire):Wire{
 const windows=new Map<string,number[]>()
 async function pace(k:string,max:number,signal:AbortSignal){
  for(;;){
   signal.throwIfAborted()
   const now=performance.now(),times=(windows.get(k)??[]).filter(t=>now-t<2010)
   windows.set(k,times)
   if(times.length<max){times.push(now);return}
   await new Promise<void>(r=>setTimeout(r,Math.max(1,2011-now+times[0])))
  }
 }
 const entries=new Map<string,{time:number;task:ReturnType<Wire>}>()
 function invalidate(){
  for(const k of entries.keys())if(/account|positionRisk/.test(k))entries.delete(k)
 }
 return async(r,s)=>{
  if(r.method!=='GET'){
   invalidate()
   try{return await wire(r,s)}finally{invalidate()}
  }
  const u=new URL(r.url)
  if(!/\/(?:time|ticker\/24hr|premiumIndex|account|positionRisk|account\/(?:balance|positions)|market\/tickers|exchangeInfo|public\/instruments)$/.test(u.pathname))return wire(r,s)
  const key=JSON.stringify([u.origin,u.pathname,...['symbol','instId','instType','ccy'].map(k=>u.searchParams.get(k))])
  const now=Date.now(),cached=entries.get(key),age=now-(cached?.time??0)
  if(cached&&age>=0&&age<(/exchangeInfo|instruments/.test(key)?60000:2000))return cached.task
  const task=(async()=>{
   if(u.host==='www.okx.com')await pace(u.pathname,/balance|positions|time$/.test(u.pathname)?5:10,s)
   return wire(r,s)
  })()
  entries.set(key,{task,time:now})
  const forget=()=>{if(entries.get(key)?.task===task)entries.delete(key)}
  try{
   const res=await task
   if(res.status!==200||res.body?.code!=null&&String(res.body.code)!=='0')forget()
   return res
  }catch(e){forget();throw e}
 }
}
