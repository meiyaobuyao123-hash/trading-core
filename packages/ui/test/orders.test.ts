import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {it,expect} from 'vitest';
import {Assets} from '../src/index.js';
import {spot,perm,snap} from '../../core/test/fixtures.js';
it('资产页的订单方向、类型、状态采用中文，保留未知原文',()=>{
 const sample=snap();sample.orders=[{side:'BUY',type:'LIMIT',status:'PARTIALLY_FILLED',market:'BTCUSDT',quantity:'1',remaining:'1',id:'1'},{side:'X_DIRECTION',type:'XYZ',status:'UNKNOWN_STATE',market:'ABC',id:'2',quantity:'2',remaining:'1'}];
 const text=renderToStaticMarkup(React.createElement(Assets,{snapshots:[sample],active:[],now:Date.now()}));
 for(const item of ['买入','限价','部分成交','X_DIRECTION','UNKNOWN_STATE'])expect(text).toContain(item);
});
const now=Date.now();
const connection={...spot,id:'synthetic',permission:perm,checkedAt:now,createdAt:now,state:'connected' as const};
function show(age:number,partial=false){
 const s=snap();s.fetchedAt=now-age;s.partial=partial;
 s.estimate.valueUsdt='13.125';s.quoteTotals=[{currency:'USDC',amount:'14'}];
 s.estimate.sources=['@166 (USDT0)'];
 s.warnings=partial?['另有 1 个仓位未显示']:[];
 return renderToStaticMarkup(React.createElement(Assets,{snapshots:[s],active:[connection],now}));
}
it('USDT0 说明和计价币分桶同时显示',()=>{
 const text=show(90000);expect(text).toContain('USDT0/USDC');expect(text).toContain('14.00 USDC');
 expect(text).toContain('title="13.125"');expect(text).not.toContain('可能过期');
});
it('旧快照排除估值，超过五分钟明确标注过期',()=>{
 expect(show(90001)).not.toContain('title="13.125"');
 expect(show(90001)).toContain('（可能过期）');expect(show(300001)).toContain('（已过期）');
});
it('缺失仓位说明保留，恢复时警告清除',()=>{
 expect(show(1,true)).toContain('另有 1 个仓位未显示');expect(show(1)).not.toContain('另有 1 个仓位未显示');
});
it('账户别名中的标记不执行',()=>{
 const s=snap();s.orders=[{id:'1',side:'SELL',status:'NEW',type:'MARKET',market:'BTC',quantity:'1',remaining:'1'}];
 const html=renderToStaticMarkup(React.createElement(Assets,{snapshots:[s],active:[{...connection,alias:'<b>合成</b>'}],now}));
 expect(html).toContain('&lt;b&gt;合成');expect(html).toContain('卖出');expect(html).toContain('市价');
});

it('旧空资产记录缺换算来源时也展示空表，不编造换算途径',()=>{
 const s=snap();s.estimate={valueUsdt:'0',excluded:[],pricedAt:now} as unknown as typeof s.estimate;
 const html=renderToStaticMarkup(React.createElement(Assets,{snapshots:[s],active:[connection],now}));
 expect(html).toContain('当前没有可展示的');expect(html).not.toContain('USDT0/USDC');
});
it('资产余额、占用和挂单显示千分位，原始小数不截断',()=>{
 const sample=snap()
 sample.balances=[{...sample.balances[0],total:'13000.0075',free:'11000.0075',used:'2000',debt:'0'}]
 sample.orders=[{side:'BUY',type:'LIMIT',status:'NEW',market:'BTCUSDT',quantity:'5421',price:'80234.250',remaining:'3123',id:'1'}]
 const text=renderToStaticMarkup(React.createElement(Assets,{snapshots:[sample],active:[],now:Date.now()}))
 for(const display of ['13,000.0075','11,000.0075','2,000','80,234.250','5,421','3,123'])expect(text).toContain(display)
 expect(sample.balances[0].total).toBe('13000.0075')
})
