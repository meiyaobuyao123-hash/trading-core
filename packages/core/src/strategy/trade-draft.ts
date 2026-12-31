// This module is safe for the strategy worker: no execution imports or credentials.
import {randomUUID} from 'node:crypto'
import {ensure} from '../market/metrics.js'
import {shape} from '../market/common.js'
const labels:Record<string,RegExp>={hyperliquid:/hyperliquid|\bhl\b/i,binance:/币安|binance/i,okx:/欧易|okx/i,futu:/富途|futu/i}
export function selectPlatform(input:Record<string,any>,lines:string[]){
 const v=input.executionPlatform
 if(v===undefined)return undefined
 ensure(typeof v==='string'&&Object.hasOwn(labels,v)&&lines.some(s=>labels[v].test(s)),'未能核对指定的交易平台')
 return v
}
export function fundDraft(action:string,input:Record<string,unknown>,lines:string[]){
 shape(input,['fundCode','amount'])
 const code=input.fundCode,value=input.amount,line=lines.at(-1)??''
 ensure(typeof code==='string'&&/^\d{6}$/.test(code)&&line.includes(code),'请明确基金代码')
 ensure(typeof value==='number'&&Number.isFinite(value)&&value>0&&value<=1e9,'需要有效金额或份额')
 const purchase=action==='draft_fund_subscribe'
 ensure(purchase||action==='draft_fund_redeem','交易类型不支持')
 ensure((purchase?/买入|申购|购买/:/赎回/).test(line)&&line.replace(code,'').match(/\d+(?:\.\d+)?/g)?.some(n=>+n===value),'请明确申购金额或赎回份额')
 return {draftId:randomUUID(),fundCode:code,action:purchase?'申购':'赎回',amount:value,unit:purchase?'人民币元':'份',
  state:'草稿，未下单',next:'仅生成核对信息，仍需用户在客户端确认。当前未开放交易。'}
}
