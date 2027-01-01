import {AsyncLocalStorage} from 'node:async_hooks'
import type {Ledger} from './ledger.js'
import {diagnosticPath,type Wire,type Reply} from './adapters/transport.js'
const words={
 balance:'余额不足，请减小金额',size:'金额太小，请核对最小委托额',key:'密钥、签名或口令无效，请检查凭证',
 permission:'缺少交易权限，请检查权限和模拟环境',ip:'地址不在许可范围，请核对平台地址限制',
 mode:'持仓模式不符，请先核对单向持仓设置',rate:'平台限流，请稍后再核对',network:'连不上平台，请检查网络',
 clock:'时间不准，请同步系统时间',symbol:'不支持该标的，请核对市场和代码',
 combined:'请核对密钥、地址限制和交易权限',other:'平台未确认，请核对平台记录，勿重复下单',ok:'成功'
}
type Reason=keyof typeof words
const known:Record<string,Reason>={
 '-2019':'balance','-2018':'balance','51008':'balance','-4164':'size','-1013':'size','51020':'size',
 '-1022':'key','-2014':'key','50105':'key','50113':'key','50119':'key','-2015':'combined',
 '50101':'permission','50114':'permission','50110':'ip','-4061':'mode','51010':'mode',
 '-1003':'rate','50011':'rate','50102':'clock','-1021':'clock','-1121':'symbol','51001':'symbol',
 '-2013':'other','51603':'other','-2010':'other','-1111':'other','-2021':'other'
}
export const context=new AsyncLocalStorage<{reason?:Reason}>()
export const codes:Record<string,string>=Object.fromEntries(Object.entries(words).map(([k,v],i)=>[k,'T'+String(i+1).padStart(2,'0')+' · '+v]))
const line=(status:number,body:any)=>{
 if(!status)return {code:'-',reason:'network' as Reason}
 const first=body?.data?.[0]?.sCode
 const n=String(first&&first!=='0'?first:body?.code??'0')
 const cause=String(body?.response?.data?.statuses?.[0]?.error??(body?.status==='err'?body.response:null)??body?.msg??'')
 // Match stable vocabulary only. No echo of response strings, IDs or user-controlled paths.
 const detail:Reason|undefined=/insufficient|margin is insufficient/i.test(cause)?'balance':
  /minimum notional|too small|minimum value/i.test(cause)?'size':
  /position side|position mode|posSide/i.test(cause)?'mode':
  /invalid api key|invalid signature/i.test(cause)?'key':
  /invalid asset|unknown asset/i.test(cause)?'symbol':undefined
 const custom=Object.hasOwn(known,n)?known[n]:undefined
 const reason:Reason=status===429?'rate':status>=500?'network':detail??custom??(status===403?'permission':
   status<200||status>=300||n!=='0'||body?.status==='err'||body?.response?.data?.statuses?.[0]?.error?'other':'ok')
 return {code:custom?n:n==='0'?'0':'other',reason}
}
const max=1000000
const week=7*86400000
export class Diagnostics{
 constructor(private ledger:Ledger){
  ledger.db.exec('CREATE TABLE IF NOT EXISTS diagnostics(seq INTEGER PRIMARY KEY AUTOINCREMENT,at INTEGER NOT NULL,entry TEXT NOT NULL,n INTEGER NOT NULL)')
  this.trim()
 }
 private trim(){
  const db=this.ledger.db
  db.prepare('DELETE FROM diagnostics WHERE at<=? OR at>?').run(Date.now()-week,Date.now())
  if(Number(db.prepare('SELECT sum(n) AS s FROM diagnostics').get()?.s)>max){
   db.exec('DELETE FROM diagnostics WHERE seq IN (SELECT seq FROM (SELECT seq,sum(n) OVER (ORDER BY seq DESC) AS total FROM diagnostics) WHERE total>1000000)')
  }
 }
 page(before:unknown){
  this.trim()
  const cursor=typeof before==='number'&&Number.isSafeInteger(before)&&before>0?before:Number.MAX_SAFE_INTEGER
  const rows=this.ledger.db.prepare('SELECT seq,entry FROM diagnostics WHERE seq<? ORDER BY seq DESC LIMIT 64').all(cursor)
  return {lines:rows.map(r=>r.entry),next:rows.length===64?rows.at(-1)?.seq:null}
 }
 observe(wire:Wire):Wire{
  return async(req,sig)=>{
   const u=new URL(req.url)
   let r:Reply|undefined
   try{r=await wire(req,sig);return r}
   finally{
    // A local diagnostic failure can never change the outcome of an order.
    try{
     const status=Number.isInteger(r?.status)&&r!.status>=100&&r!.status<=599?r!.status:0
     const platform=u.hostname.endsWith('.binance.com')?'币安':u.hostname==='www.okx.com'?'OKX':u.hostname.endsWith('.hyperliquid.xyz')||u.hostname.endsWith('.hyperliquid-testnet.xyz')?'Hyperliquid':'其他'
     const {code,reason}=line(status,r?.body)
     const scope=context.getStore()
     if(scope&&reason!=='ok')scope.reason=reason
     const at=Date.now()
     const entry=[new Date(at).toISOString(),platform,diagnosticPath(u.pathname),status,code,codes[reason]].join(' ')
     this.ledger.db.prepare('INSERT INTO diagnostics(at,entry,n) VALUES(?,?,?)').run(at,entry,Buffer.byteLength(entry)+1)
     this.trim()
    }catch{/* no fallback raw log */}
   }
  }
 }
}
