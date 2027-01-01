import D from 'decimal.js'
import {ensure} from '../../market/metrics.js'
import {number,type Receipt,type Phase,type Grant,type Order,type Rules,type Venue} from '../types.js'

export class AccountUnavailable extends Error {}
export type Request={url:string;method:'GET'|'POST'|'DELETE';headers:Record<string,string>;body?:string}
export type Reply={status:number;body:any;headers:Headers}
export type Wire=(r:Request,signal:AbortSignal)=>Promise<Reply>
export const direct:Wire=async(r,signal)=>{
 try{
  const res=await fetch(r.url,{method:r.method,body:r.body,headers:r.headers,signal,redirect:'error',credentials:'omit',referrerPolicy:'no-referrer'})
  ensure(res.body&&Number(res.headers.get('content-length')||0)<=8*1024*1024)
  const reader=res.body.getReader(),parts:Buffer[]=[]
  let total=0
  try{
   for(;;){
    const {done,value}=await reader.read()
    if(done)break
    ensure((total+=value.length)<=8*1024*1024)
    parts.push(Buffer.from(value))
   }
  }finally{await reader.cancel()}
  return {status:res.status,headers:res.headers,body:JSON.parse(Buffer.concat(parts).toString('utf8'))}
 }catch{throw Error('平台响应未确认')}
}
const destinations=new Set([
 'https://api.hyperliquid.xyz','https://api.hyperliquid-testnet.xyz',
 'https://api.binance.com','https://fapi.binance.com','https://demo-api.binance.com','https://demo-fapi.binance.com',
 'https://www.okx.com','https://trade.5ifund.com'
])
const approvedPaths=new Set(['/info','/exchange'])
export const diagnosticPath=(s:string)=>approvedPaths.has(s)?s:'/other'
export function route(origin:string,path:string,method:Request['method'],list:readonly string[]){
 ensure(destinations.has(origin)&&path.startsWith('/')&&new URL(path,origin).href===origin+path&&!/[?#]/.test(path)&&list.includes(method+' '+path),'接口未获准')
 approvedPaths.add(path)
 return origin+path
}
export function quantize(value:string,step:string,up=false){
 return number(value).div(number(step)).toDP(0,up?D.ROUND_UP:D.ROUND_DOWN).mul(step).toFixed()
}
export function receipt(phase:Phase,id:unknown,n:unknown,avg:unknown,fee:unknown='0'):Receipt{
 ensure(typeof id==='string'||Number.isSafeInteger(id),'平台订单编号异常')
 return {state:phase,external:String(id),filled:number(n,true).toFixed(),avg:number(avg,true).toFixed(),fee:number(fee,true).toFixed()}
}
export interface Context {
 time():number
 snapshot(g:Grant):Promise<Rules>
 position(g:Grant):Promise<string>
 feeRate?(unit:string):Promise<string>
 target(id:string):Order
}
export abstract class BoundVenue implements Venue{
 constructor(protected readonly ctx:Context, protected readonly wire:Wire=direct){}
 snapshot(g:Grant){return this.ctx.snapshot(g)}
 position(g:Grant){return this.ctx.position(g)}
 abstract lookup(g:Grant,row:Order):Promise<Receipt|null>
 abstract place(g:Grant,row:Order,signal:AbortSignal):Promise<Receipt>
 protected target(g:Grant,row:Order){
  const prior=this.ctx.target(row.intent.target!)
  ensure(prior.id===row.intent.target&&prior.intent.strategy===g.strategy&&prior.intent.symbol===g.symbol,'撤单对象错误')
  return prior
 }
}
