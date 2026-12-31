import {it,expect} from 'vitest';
import {amount,money,marginMode,localTime,leverage,short} from '../src/format.js';

it('preserves decimal digits, signs and absent values',()=>{
  expect(amount('-12345678901234567.01234567')).toBe('−12,345,678,901,234,567.01234567');
  expect(amount('0')).toBe('0');
  for(const x of [null,undefined,''])expect(amount(x,'USDT')).toBe('—');
  for(const unit of ['USD','USDC','USDT']){
    expect(amount('0',unit)).toBe('0.00');
    expect(amount('2614.8',unit)).toBe('2,614.80');
    expect(amount('2614.80123400',unit)).toBe('2,614.80123400');
  }
  expect(amount('0.01','BTC')).toBe('0.01');
  expect(money('66434.875124875124875')).toBe('66,434.88');
  expect(money('-0.005')).toBe('−0.005');
  expect(money('0.004')).toBe('0.004');
  expect(money('0')).toBe('0.00');
  expect(money('12345678901234567')).toBe('12,345,678,901,234,567.00');
  expect(money('-1.005')).toBe('−1.01');
  expect(money(null)).toBe('—');
  expect(amount('66434.875124875124875')).toBe('66,434.875124875124875');
  expect(['cross','isolated','portfolio',undefined].map(marginMode)).toEqual(['全仓','逐仓','portfolio',undefined]);
  expect(leverage('3')).toBe('3x');
  expect(leverage()).toBe('—');
});
it('chooses local formats at day and year boundaries',()=>{
  const now=new Date(2026,11,25,10).getTime();
  expect(localTime(new Date(2026,11,25,9,2,7).getTime(),now)).toBe('09:02:07');
  expect(localTime(new Date(2026,11,24,18,2).getTime(),now)).toBe('12-24 18:02');
  expect(localTime(new Date(2025,0,1,1,3).getTime(),now)).toBe('2025-01-01 01:03');
  expect(localTime(undefined,now)).toBe('—');
});
it('truncates only beyond 20 code points',()=>{
  expect(short('Hyperliquid 主账户')).toBe('Hyperliquid 主账户');
  const name='甲'.repeat(19)+'🦊';
  expect(short(name)).toBe(name);
  expect(short(name+'乙')).toBe(name+'…');
});
import {displayMoney,displayNumber} from '../src/format.js'
it('统一展示非零小金额、最小单位和费率',()=>{
 expect([0,'18.837955','0.001','-0.001','1234.001'].map(displayMoney)).toEqual(['0.00','18.84','<0.01','>−0.01','1,234.00'])
 expect(displayNumber('1.5000','size','0.01')).toBe('1.5')
 expect(displayNumber('123.478','price','0.05')).toBe('123.50')
 expect(displayNumber('1','funding')).toBe('1.0000%')
})

import {netEquity,quoteUnit,pnlText} from '../src/format.js'
import {reachability} from '../src/availability.js'
it('does not report stale or empty public markets as reachable',()=>{
 for (const value of [null,[],[{markets:{perp:0}}],[{stale:true,markets:{perp:23}}]])
  expect(reachability(value)).toEqual({perp:false,label:'当前网络无法访问'})
 expect(reachability([{markets:{spot:1},latencyMs:23}])).toEqual({perp:false,label:'查询 23 ms'})
 expect(reachability([{markets:{perp:1}}])).toEqual({perp:true,label:'公开行情'})
})
it('uses current capital and quote denomination independently of chart samples',()=>{
 expect(netEquity({cash:'10002.34',floating:'-6.78'})).toBe('-4.44')
 expect(pnlText('1234.57')).toBe('+1,234.57')
 expect(quoteUnit({source:'binance'})).toBe('USDT')
 expect(quoteUnit({source:'hyperliquid'})).toBe('USDC')
 expect(displayNumber('3318','price','0.01')).toBe('3,318.00')
})
