import {createHash} from 'node:crypto'
import D from 'decimal.js'
import {ensure} from '../market/metrics.js'

export const venues=['hyperliquid','binance','okx','futu','fund'] as const
export type Platform=typeof venues[number]
export type Environment='live'|'demo'
export type Market='spot'|'perp'|'US'|'HK'|'fund'
export type Activity='open'|'reduce'|'protect'|'cancel'
export type Grant={
 strategy:string;version:number;hash:string;platform:Platform;environment:Environment;
 account:string;market:Market;symbol:string;side:'buy'|'sell';capital:string;single:string;
 leverage:number;stop?:string;deviation:string;expires:number;purpose:Activity[];kind:string
}
export type Intent=Pick<Grant,'strategy'|'version'|'symbol'|'side'> & {
 purpose:Activity;qty:string;price:string;level:number;round:number;attempt:number;target?:string
}
export type Rules={
 platform:Platform;environment:Environment;account:string;market:Market;symbol:string;
 price:string;at:number;serverTime:number;rulesAt:number;tradable:boolean;tick:string;step:string;
 minimum:string;available:string;volume?:string;authorized:boolean;expires?:number;reserved?:boolean
}
export type Phase='recorded'|'sent'|'pending'|'partial'|'filled'|'rejected'|'cancelled'|'expired'|'unknown'
export type Receipt={state:Phase;filled:string;avg:string;fee:string;external?:string;reason?:'funds'|'auth'|'rate'|'rule'}
export type Order={id:string;cloid:string;intent:Intent;stamp:number;nonce:number;response:Receipt}
export interface Venue {
 snapshot(g:Grant):Promise<Rules>
 place(g:Grant,row:Order,signal:AbortSignal):Promise<Receipt>
 lookup(g:Grant,row:Order):Promise<Receipt|null>
 position(g:Grant):Promise<string>
 inventory?(g:Grant):Promise<string[]>
 cancelOrphan?(g:Grant,id:string):Promise<void>
}
export const defaults={crypto:[50,200,20,1,3],US:[300,1000,50,1,3],HK:[10000,30000,1000,1,3],fund:[1000,5000,0,1,0]} as const
export const ceilings={crypto:[500,2000,200,3,10],US:[1000,5000,250,1,10],HK:[20000,60000,5000,1,10],fund:[5000,20000,0,1,0]} as const
export type Group=keyof typeof defaults
export const group=(g:Grant):Group=>g.market==='spot'||g.market==='perp'?'crypto':g.market
export const day=(ms:number)=>new Date(ms+28800000).toISOString().slice(0,10)
export const number=(v:unknown,zero=false)=>{
 ensure(typeof v==='string'&&/^(0|[1-9]\d{0,15})(\.\d{1,18})?$/.test(v)&&(zero||+v>0),'数量或价格无效')
 return new D(v)
}
export function shape(value:object,allowed:string){
 ensure(value&&!Array.isArray(value)&&typeof value==='object'&&Object.keys(value).every(k=>allowed.split(' ').includes(k)),'未授权字段')
}
export function validateGrant(g:Grant,now:number){
 shape(g,'strategy version hash platform environment account market symbol side capital single leverage stop deviation expires purpose kind')
 ensure(venues.includes(g.platform)&&['demo','live'].includes(g.environment)&&['buy','sell'].includes(g.side),'环境或方向无效')
 ensure(typeof g.strategy==='string'&&typeof g.account==='string'&&typeof g.hash==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(g.strategy)&&/^[0-9a-f]{64}$/.test(g.hash)&&/^[0-9a-f]{32}$/.test(g.account),'授权信息无效')
 ensure(typeof g.symbol==='string'&&/^[A-Z0-9@._-]{1,32}$/.test(g.symbol)&&typeof g.kind==='string'&&/^[a-z_]{1,24}$/.test(g.kind),'草稿无效')
 ensure(Number.isSafeInteger(g.version)&&g.version>0&&Number.isSafeInteger(g.expires)&&g.expires>now,'版本或期限无效')
 ensure(Array.isArray(g.purpose)&&g.purpose.length>0&&g.purpose.every(x=>['open','reduce','protect','cancel'].includes(x)),'未确认用途')
 ensure(Number.isInteger(g.leverage)&&g.leverage>=1&&g.leverage<=3&&(g.market==='perp'||g.leverage===1),'杠杆无效')
 ensure(number(g.single).lte(number(g.capital).mul(g.leverage))&&number(g.deviation,true).lte('0.1'),'本金或偏离范围无效')
 if(g.platform==='futu')ensure(['US','HK'].includes(g.market)&&['single','trailing','recurring'].includes(g.kind),'股票类型不支持')
 else if(g.platform==='fund')ensure(g.market==='fund'&&g.environment==='live'&&['subscribe','redeem','revoke'].includes(g.kind),'基金需要逐笔确认')
 else ensure(['single','grid','recurring','trailing','add','twap'].includes(g.kind)&&['spot','perp'].includes(g.market),'不支持的市场')
 ensure(g.market==='perp'||g.side==='buy'||!g.purpose.includes('open'),'不允许做空')
 if(g.market!=='fund'&&g.purpose.includes('open')){number(g.stop);ensure(g.purpose.includes('protect')&&g.purpose.includes('reduce'),'必须包含止损和减仓授权')}
}
export function identifiers(g:Grant,i:Intent){
 const digest=createHash('sha256').update(JSON.stringify([g.environment,g.platform,g.account,g.strategy,i.purpose,i.level,i.round,i.attempt])).digest('hex')
 return {id:'ma'+digest.slice(0,28),cloid:'0x'+digest.slice(0,32)}
}
export const initial=(state:Phase):Receipt=>({state,filled:'0',avg:'0',fee:'0'})
export const closed=(s:Phase)=>['filled','rejected','cancelled','expired'].includes(s)
export function checkIntent(g:Grant,i:Intent){
 shape(i,'strategy version symbol side purpose qty price level round attempt target')
 ensure(g.version===i.version&&g.strategy===i.strategy&&g.symbol===i.symbol&&g.purpose.includes(i.purpose),'请求不在授权范围')
 ensure(i.side===(i.purpose==='open'||i.purpose==='cancel'?g.side:g.side==='buy'?'sell':'buy'),'方向越权')
 ensure([i.round,i.level,i.attempt].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=1e9),'意图编号无效')
 number(i.qty);number(i.price)
 if(i.purpose==='protect')ensure(i.price===g.stop,'止损价未经确认')
 if(i.purpose==='cancel')ensure(typeof i.target==='string'&&/^ma[a-f0-9]{28}$/.test(i.target),'必须指定本策略订单')
 else ensure(i.target===undefined,'目标无效')
}
