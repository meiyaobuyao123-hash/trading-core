import {createHash} from 'node:crypto'
import D from 'decimal.js'
import {ensure} from '../market/metrics.js'

import {venues,type Environment,type Market,type Platform,type Group} from './limits.js'
export * from './limits.js'
export type Activity='open'|'reduce'|'protect'|'cancel'
export type OrderType='market'|'limit'|'stop'|'takeProfit'|'trailing'
type Terms={orderType?:OrderType;tif?:'IOC'|'GTC'}
export type Grant=Terms & {
 strategy:string;version:number;hash:string;platform:Platform;environment:Environment;
 account:string;market:Market;symbol:string;side:'buy'|'sell';capital:string;single:string;
 local?:true;wholeStop?:true;upperGuard?:string;leverage:number;stop?:string;takeProfit?:string;deviation:string;expires:number;purpose:Activity[];kind:string
}
export type Intent=Pick<Grant,'strategy'|'version'|'symbol'|'side'> & Terms & {
 purpose:Activity;qty:string;price:string;level:number;round:number;attempt:number;target?:string
}
export type Rules={
 platform:Platform;environment:Environment;account:string;market:Market;symbol:string;
 price:string;at:number;serverTime:number;rulesAt:number;preOpen?:boolean;tradable:boolean;tick:string;step:string;
 minimum:string;available:string;volume?:string;authorized:boolean;expires?:number;reserved?:boolean
}
export type Phase='recorded'|'sent'|'pending'|'partial'|'filled'|'rejected'|'cancelled'|'expired'|'unknown'
export type Receipt={state:Phase;filled:string;avg:string;fee:string;baseFee?:string;feeCurrency?:string;childId?:string;liquidated?:boolean;external?:string;reason?:'funds'|'auth'|'rate'|'rule'}
export type Order={requestedQty?:string;id:string;cloid:string;intent:Intent;stamp:number;nonce:number;response:Receipt}
export interface Venue {
 liquidationPrice?(g:Grant):Promise<string|undefined>
 funding?(g:Grant,from:number,to:number):Promise<{at:number;amount:string;id:string}[]>
 verifyFundExit?(g:Grant,i:Intent):void
 snapshot(g:Grant):Promise<Rules>
 place(g:Grant,row:Order,signal:AbortSignal):Promise<Receipt>
 lookup(g:Grant,row:Order):Promise<Receipt|null>
 position(g:Grant):Promise<string>
 isolate?(g:Grant):Promise<void>
 leverage?(g:Grant,nonce:number):Promise<void>
 recentExit?(g:Grant,qty:string,since:number):Promise<{avg:string;fee:string;liquidated:boolean}|undefined>
 inventory?(g:Grant):Promise<(string|{ref:string})[]>
 cancelOrphan?(g:Grant,id:string):Promise<void>
}
export const group=(g:Grant):Group=>g.market==='spot'||g.market==='perp'?'crypto':g.market
export const day=(ms:number,bucket?:Group)=>{
 if(bucket==='US'||bucket==='HK')return new Intl.DateTimeFormat('sv-SE',{timeZone:bucket==='US'?'America/New_York':'Asia/Hong_Kong',year:'numeric',month:'2-digit',day:'2-digit'}).format(ms)
 const d=new Date(ms)
 return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')
}
export const number=(v:unknown,zero=false)=>{
 ensure(typeof v==='string'&&/^(0|[1-9]\d{0,15})(\.\d{1,18})?$/.test(v)&&(zero||+v>0),'数量或价格无效')
 return new D(v)
}
export function shape(value:object,allowed:string){
 ensure(value&&!Array.isArray(value)&&typeof value==='object'&&Object.keys(value).every(k=>allowed.split(' ').includes(k)),'未授权字段')
}
export function validateGrant(g:Grant,now:number){
 shape(g,'strategy version hash platform environment account market symbol side capital single leverage stop deviation expires purpose kind orderType tif takeProfit local wholeStop upperGuard')
 if(g.local!==undefined)ensure(g.local===true&&['grid','dca'].includes(g.kind),'本机价格触发仅适用于网格和补仓')
 if(g.environment==='live'&&['grid','dca'].includes(g.kind))ensure(g.local,'实盘不得预挂开仓单')
 if(g.wholeStop!==undefined)ensure(g.wholeStop===true&&g.market==='perp'&&['grid','dca'].includes(g.kind)&&['hyperliquid','binance','okx'].includes(g.platform)&&g.stop,'仅永续网格与补仓支持整仓止损')
 if(g.upperGuard!==undefined)ensure(g.wholeStop&&g.kind==='grid'&&(g.local||g.platform==='binance')&&g.side==='buy'&&number(g.upperGuard).gt(number(g.stop)),'中性网格需要双侧整仓保护')
 if(g.orderType!==undefined)ensure(['market','limit'].includes(g.orderType)&&g.tif===(g.orderType==='market'?'IOC':'GTC'),'订单类型和期限不匹配')
 else ensure(g.tif===undefined,'缺少订单类型')
 if(g.takeProfit!==undefined)number(g.takeProfit)
 ensure(venues.includes(g.platform)&&['demo','live'].includes(g.environment)&&['buy','sell'].includes(g.side),'环境或方向无效')
 ensure(typeof g.strategy==='string'&&typeof g.account==='string'&&typeof g.hash==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(g.strategy)&&/^[0-9a-f]{64}$/.test(g.hash)&&/^[0-9a-f]{32}$/.test(g.account),'授权信息无效')
 ensure(typeof g.symbol==='string'&&/^[A-Z0-9@._-]{1,32}$/.test(g.symbol)&&typeof g.kind==='string'&&/^[a-z_]{1,24}$/.test(g.kind),'草稿无效')
 ensure(Number.isSafeInteger(g.version)&&g.version>0&&Number.isSafeInteger(g.expires)&&g.expires>now,'版本或期限无效')
 ensure(Array.isArray(g.purpose)&&g.purpose.length>0&&g.purpose.every(x=>['open','reduce','protect','cancel'].includes(x)),'未确认用途')
 ensure(Number.isInteger(g.leverage)&&g.leverage>=1&&g.leverage<=3&&(g.market==='perp'||g.leverage===1),'杠杆无效')
 ensure(number(g.single).lte(number(g.capital).mul(g.leverage))&&number(g.deviation,true).lte('0.1'),'本金或偏离范围无效')
 if(g.platform==='futu')ensure(['US','HK'].includes(g.market)&&['single','trailing','recurring'].includes(g.kind),'股票类型不支持')
 else if(g.platform==='fund')ensure(g.market==='fund'&&g.environment==='live'&&['subscribe','redeem','revoke'].includes(g.kind),'基金需要逐笔确认')
 else ensure(['single','grid','recurring','trailing','add','twap','order','dca','rule'].includes(g.kind)&&['spot','perp'].includes(g.market),'不支持的市场')
 ensure(g.market==='perp'||g.side==='buy'||!g.purpose.includes('open'),'不允许做空')
 if(g.market!=='fund'&&g.purpose.includes('open')){if(g.market!=='spot'||g.stop!==undefined)number(g.stop);ensure(g.purpose.includes('protect')&&g.purpose.includes('reduce'),'必须包含止损和减仓授权')}
}
export function identifiers(g:Grant,i:Intent){
 const digest=createHash('sha256').update(JSON.stringify([g.environment,g.platform,g.account,g.strategy,i.purpose,i.level,i.round,i.attempt])).digest('hex')
 return {id:'ma'+digest.slice(0,28),cloid:'0x'+digest.slice(0,32)}
}
export const initial=(state:Phase):Receipt=>({state,filled:'0',avg:'0',fee:'0'})
export const closed=(s:Phase)=>['filled','rejected','cancelled','expired'].includes(s)
export function reviewLevels(side:Grant['side'],tick:string,stop:string,takeProfit?:string){
 const round=(v:string,up:boolean)=>number(v).div(number(tick)).toDP(0,up?D.ROUND_UP:D.ROUND_DOWN).mul(tick).toFixed()
 return {stop:round(stop,side==='buy'),...(takeProfit?{takeProfit:round(takeProfit,side==='sell')}:{})}
}
export const resting=(g:Grant,i:Intent)=>i.tif==='GTC'||(i.orderType==='limit'&&i.tif!=='IOC')||i.orderType==='takeProfit'||(!i.orderType&&g.kind==='grid')
export function checkIntent(g:Grant,i:Intent){
 shape(i,'strategy version symbol side purpose qty price level round attempt target orderType tif')
 ensure(g.version===i.version&&g.strategy===i.strategy&&g.symbol===i.symbol&&g.purpose.includes(i.purpose),'请求不在授权范围')
 ensure(g.upperGuard&&['buy','sell'].includes(i.side)&&(i.purpose==='protect'||i.purpose==='reduce'||i.purpose==='open'&&i.orderType==='limit')||i.side===(g.market==='fund'||i.purpose==='open'||i.purpose==='cancel'?g.side:g.side==='buy'?'sell':'buy'),'方向越权')
 ensure([i.round,i.level,i.attempt].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=1e9),'意图编号无效')
 number(i.qty);number(i.price)
 if(i.orderType!==undefined){
  ensure(['market','limit','takeProfit','stop','trailing'].includes(i.orderType)&&(i.tif===(i.orderType==='market'?'IOC':'GTC')||g.local===true&&i.orderType==='limit'&&i.tif==='IOC'),'订单类型和期限不匹配')
  ensure(i.purpose==='open'?['market','limit'].includes(i.orderType):i.purpose==='protect'?i.orderType==='stop':i.purpose==='reduce'&&['market','limit','takeProfit'].includes(i.orderType),'未经批准的订单类型')
  if(i.orderType==='takeProfit')ensure(i.price===g.takeProfit,'止盈价未经确认')
 }else ensure(i.tif===undefined,'缺少订单类型')
 if(i.purpose==='open'&&g.orderType)ensure(i.orderType===g.orderType&&i.tif===g.tif,'订单类型越权')
 if(i.purpose==='protect')ensure(i.price===(g.upperGuard&&i.side==='buy'?g.upperGuard:g.stop),'止损价未经确认')
 if(i.purpose==='cancel')ensure(typeof i.target==='string'&&(g.market==='fund'?/^\d{1,36}$/:/^ma[a-f0-9]{28}$/).test(i.target),'必须指定本策略订单')
 else ensure(i.target===undefined,'目标无效')
}
