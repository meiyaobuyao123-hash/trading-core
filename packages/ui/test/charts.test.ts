import{it,expect}from 'vitest'
import{percent,daysLeft,components,groupHours,positions,pathData}from '../src/charts.js'
it('模拟盘占用和判断进度不显示负长度或空分母',()=>{
 expect(percent(2800,10000)).toBeCloseTo(28)
 expect(percent(3,20)).toBe(15)
 expect(percent(31,20)).toBe(100)
 expect(percent(7,0)).toBeNull()
 expect(percent(null,2)).toBeNull()
})
it('授权和到期时间采用实际区间，未知不设默认值',()=>{
 expect(daysLeft(10,110,20)).toBe(90)
 expect(daysLeft(undefined,110,20)).toBeNull()
 expect(daysLeft(10,110,120)).toBe(0)
})
it('强平、成交、买卖单和触发值保留微小差异，忽略缺失值',()=>{
 expect(positions([['强平',null],['入场','0.00001234'],['买',0.000012],['触发',0.00001268]])[0].left).toBeCloseTo(50)
 expect(positions([['止损',null]])).toHaveLength(0)
})
it('四项损益精确相加，手续费仅扣一次',()=>{
 const p={realized:'8.30',fees:'0.04',funding:'-0.01',floating:'-1.65',net:'6.60'}
 expect(components(p)).toEqual({sum:'6.6',values:['8.3','-1.65','-0.04','-0.01'],ok:true})
 expect(components({...p,net:'7'}).ok).toBe(false)
})
it('事件与成交以左闭右开区间分桶，不拿睡眠期间缺失补零画线',()=>{
 const data=[-1,0,3599999,3600000,86400000].map(stamp=>({stamp}))
 expect(groupHours(data,0,24).slice(0,2)).toEqual([2,1])
 expect(groupHours(data,0,28)[24]).toBe(1)
 expect(pathData([{stamp:1,total:'9'}])).toBe('')
 expect(pathData([{stamp:1,total:'9'},{stamp:1800002,total:'9'}])).not.toContain('L')
 expect(pathData(Array.from({length:5000},(_,stamp)=>({stamp,total:'0'}))).split('L')).toHaveLength(5000)
})
