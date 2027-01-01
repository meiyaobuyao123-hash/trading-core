import {createHash} from 'node:crypto'
import D from 'decimal.js'
import {ensure} from '../market/metrics.js'
import {day,type Grant,type Venue} from './types.js'
import type {Ledger} from './ledger.js'

type Row={at:number;amount:string;id:string}
export function parseFunding(platform:Grant['platform'],symbol:string,raw:any):Row[]{
 ensure(Array.isArray(raw)&&raw.length<(platform==='okx'?100:500),'资金费记录需要分段核对')
 return raw.flatMap((r:any)=>{
  let at=0,amount='',id=''
  if(platform==='hyperliquid'){
   if(r.delta?.coin!==symbol||r.delta?.type!=='funding')return []
   at=r.time;amount=r.delta.usdc;id=[symbol,at,r.hash??''].join('/')
  }else if(platform==='binance'){
   if(r.symbol!==symbol+'USDT'||r.incomeType!=='FUNDING_FEE')return []
   ensure(r.asset==='USDT')
   at=r.time;amount=r.income;id=String(r.tranId??'')
  }else{
   if(r.instId!==symbol+'-USDT-SWAP'||!['173','174'].includes(r.subType))return []
   ensure(r.ccy==='USDT')
   at=Number(r.ts);amount=r.balChg;id=r.billId
  }
  ensure(typeof id==='string'&&id.length>0&&Number.isSafeInteger(at)&&at>0&&typeof amount==='string'&&/^-?\d{1,16}(\.\d{1,20})?$/.test(amount),'资金费数据不完整')
  return [{at,amount,id}]
 })
}
export class Funding{
 private next=new Map<string,number>()
 private failures=new Set<string>()
 constructor(readonly book:Ledger){
  book.db.exec('CREATE TABLE IF NOT EXISTS funding(ref TEXT PRIMARY KEY,strategy TEXT,at INTEGER,amount TEXT)')
 }
 add(g:Grant,rows:Row[]){
  const sql=this.book.db
  this.book.transaction(()=>{
   for(const x of rows){
    const ref=createHash('sha256').update(JSON.stringify([g.platform,g.environment,g.account,g.symbol,x.at,x.id])).digest('hex')
    if(!sql.prepare('INSERT OR IGNORE INTO funding VALUES(?,?,?,?)').run(ref,g.strategy,x.at,x.amount).changes)continue
    // Receipts never replenish a loss allowance.
    if(new D(x.amount).isNegative()){
     const key=[day(x.at,'crypto'),'crypto/'+g.environment]
     const last=sql.prepare('SELECT loss FROM daily WHERE day=? AND bucket=?').get(...key)
     sql.prepare('INSERT OR REPLACE INTO daily VALUES(?,?,?)').run(...key,new D(String(last?.loss??0)).minus(x.amount).toFixed())
    }
   }
  })
 }
 async refresh(g:Grant,v:Venue,now:number){
  if(g.market!=='perp'||!v.funding||now<(this.next.get(g.strategy)??0))return
  const start=this.book.rows(g.strategy).find(o=>o.intent.purpose==='open'&&Number(o.response.filled)>0)?.stamp
  if(!start)return
  this.next.set(g.strategy,now+300000)
  try{
   const from=Math.max(start,now-6*86400000)
   const rows=await v.funding(g,from,now)
   this.add(g,rows.filter(x=>x.at>=from&&x.at<=now))
   this.failures.delete(g.strategy)
  }catch{this.failures.add(g.strategy)}
 }
 view(g:Grant){
  if(g.market!=='perp')return {}
  const rows=this.book.db.prepare('SELECT amount FROM funding WHERE strategy=?').all(g.strategy)
  return {fundingPending:this.failures.has(g.strategy),funding:rows.length?rows.reduce((n,x)=>n.plus(String(x.amount)),new D(0)).toFixed():undefined}
 }
}
