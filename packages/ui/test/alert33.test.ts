import React from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {it,expect} from 'vitest'
import {Scale15} from '../src/strategy.js'
it('已结束的提醒只显示实际触发时间和价格，历史穿越不编造价格',()=>{
 const row={state:'已结束',fields:{metric:'price',value:2500},observation:{price:2},lastTrigger:1700000000000}
 const show=(r:object)=>renderToStaticMarkup(React.createElement(Scale15,{row:r as any}))
 const normal=show({...row,lastTriggerPrice:'2541'})
 expect(normal).toContain('2541')
 expect(normal).toContain('触发于')
 expect(normal).not.toContain('还差')
 expect(show(row)).not.toContain('触发时价格')
 expect(show({...row,state:'运行中'})).toContain('还差')
})
