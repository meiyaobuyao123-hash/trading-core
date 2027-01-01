import {it,expect} from 'vitest'
import {Funding,parseFunding} from '../src/trade/funding.js'
import {Ledger} from '../src/trade/ledger.js'
import {day,type Grant} from '../src/trade/types.js'
const t=Date.now(),base={strategy:'one',account:'one',platform:'okx',market:'perp',environment:'demo',symbol:'ETH'} as Grant
it('三种资金费，按账单去重，收入不抵扣止损额度',()=>{
 const b=new Ledger(':memory:'),fees=new Funding(b)
 const ok=parseFunding('okx','ETH',['173','174'].map((subType,i)=>({subType,ccy:'USDT',instId:'ETH-USDT-SWAP',ts:String(t),balChg:i?'0.2':'-0.1',billId:String(i)})))
 fees.add(base,ok);fees.add(base,ok)
 expect(fees.view(base).funding).toBe('0.1')
 expect(b.db.prepare('SELECT loss FROM daily WHERE bucket=? AND day=?').get('crypto/demo',day(t,'crypto'))?.loss).toBe('0.1')
 expect(parseFunding('hyperliquid','ETH',[{time:t,delta:{type:'funding',usdc:'-0.033',coin:'ETH'}}])[0].amount).toBe('-0.033')
 expect(parseFunding('binance','ETH',[{incomeType:'FUNDING_FEE',income:'-1',symbol:'ETHUSDT',tranId:100,asset:'USDT',time:t}])).toEqual([{id:'100',at:t,amount:'-1'}])
 expect(()=>parseFunding('okx','ETH',Array(100))).toThrow()
})
