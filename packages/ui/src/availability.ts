import {useEffect,useState} from 'react'
import type {StrategyControl} from './strategy.js'
type Snapshot={label:string,perp:boolean}
const pending:Snapshot={label:'检查中',perp:false}
const offline:Snapshot={label:'当前网络无法访问',perp:false}
export function reachability(rows:unknown):Snapshot {
 const fresh=Array.isArray(rows)?rows.filter(r=>!r.stale&&r.markets&&Object.values(r.markets).some(n=>Number(n)>0)):[]
 if(!fresh.length)return offline
 const elapsed=fresh.map(row=>row.latencyMs).filter(Number.isFinite)
 return {perp:fresh.some(r=>r.markets.perp>0),label:elapsed.length?'查询 '+Math.min(...elapsed)+' ms':'公开行情'}
}
const snapshots=new WeakMap<StrategyControl,{at:number,promise:Promise<Snapshot>}>()
export function useBinance(call?:StrategyControl){
 const [status,set]=useState<Snapshot>(pending)
 useEffect(()=>{
  if(!call)return
  let live=true
  const refresh=()=>{
   let entry=snapshots.get(call)
   if(!entry||Date.now()-entry.at>=60000){
    entry={at:Date.now(),promise:call({op:'publicStatus'}).then(reachability,()=>offline)}
    snapshots.set(call,entry)
   }
   void entry.promise.then(s=>{if(live)set(s)})
  }
  refresh()
  const timer=setInterval(refresh,60000)
  return ()=>{live=false;clearInterval(timer)}
 },[call])
 return status
}
