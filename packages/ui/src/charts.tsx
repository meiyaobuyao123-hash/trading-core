import React from 'react'
import {displayNumber,pnlText} from './format.js'
import Decimal from 'decimal.js'
type R=Record<string,any>
export function percent(part:unknown,total:unknown){
 const x=Number(part),y=Number(total)
 if(part==null||!Number.isFinite(x)||!Number.isFinite(y)||y<=0)return null
 return Math.min(100,Math.max(0,x/y*100))
}
export function groupHours(rows:R[],start:number,n:number){
 const result=Array<number>(n).fill(0)
 for(const row of rows){
  const i=Math.floor((row.stamp-start)/3600000)
  if(i>=0&&i<n)result[i]++
 }
 return result
}
export function positions(data:[string,unknown][]){
 const points=data.filter(([,n])=>n!=null&&n!==''&&Number.isFinite(Number(n))&&Number(n)>0)
 const lo=Math.min(...points.map(p=>+Number(p[1]))),hi=Math.max(...points.map(p=>Number(p[1])))
 return points.map(([label,n])=>({label,n:String(n),left:lo===hi?50:100*(Number(n)-lo)/(hi-lo)}))
}
export function components(p:R){
 const values=[p.realized,p.floating,new Decimal(p.fees??0).neg(),p.funding].map(x=>new Decimal(x??0))
 const sum=values.reduce((v,n)=>v.add(n),new Decimal(0))
 return {sum:sum.toString(),values:values.map(x=>x.toString()),ok:p.net==null||sum.eq(p.net)}
}
export function pathData(data:{stamp:number,total:string}[]){
 const rows=data.filter(x=>Number.isFinite(x.stamp)&&Number.isFinite(+x.total)).sort((a,b)=>a.stamp-b.stamp)
 if(rows.length<2)return ''
 let top=-Infinity,bottom=Infinity
 for(const p of rows){top=Math.max(top,+p.total);bottom=Math.min(bottom,+p.total)}
 const left=rows[0].stamp,span=rows.at(-1)!.stamp-left
 if(!span)return ''
 return rows.map(({stamp,total},i)=>(!i||stamp-rows[i-1].stamp>1800000?'M':'L')+((stamp-left)*400/span).toFixed(2)+','+(top===bottom?50:95-90*(+total-bottom)/(top-bottom)).toFixed(2)).join(' ')
}
export function Curve({points=[]}:{points?:{stamp:number,total:string}[]}){
 const path=pathData(points)
 if(!path)return <p>运行一段时间后显示</p>
 const label='模拟策略总盈亏 · 截至 '+new Date(points.at(-1)!.stamp).toLocaleString('zh-CN')
 return <figure className="v7-curve"><svg role="img" aria-label={label} viewBox="0 0 400 100" preserveAspectRatio="none">
 <path d={path} stroke="#8fb3ff" strokeWidth="2" vectorEffect="non-scaling-stroke" fill="none"/></svg><figcaption>{label}</figcaption></figure>
}
export function Meter({value,label}:{value:number|null,label:string}){
 return value==null?<span>{label} · 未知</span>:<div className="v7-meter" role="meter" aria-label={label} aria-valuenow={value} aria-valuemin={0} aria-valuemax={100}><i style={{width:value+'%'}}/></div>
}
export function Lines({data,tick}:{data:[string,unknown][],tick?:string}){
 const rows=positions(data).map(p=>({...p,n:displayNumber(p.n,'price',tick)}))
 if(!rows.length)return null
 const text=rows.map(p=>p.label+' '+p.n).join(' · ')
 return <figure className="v7-levels" title={text}><div role="img" aria-label={text}>{rows.map(({label,left,n},i)=><i key={i} title={label+' '+n} data-side={label} style={{left:left+'%'}}/>)}</div>
 <figcaption>{rows.length<=7?text:rows.slice(0,2).map(p=>p.label+' '+p.n).join(' · ')+' 等 '+rows.length+' 个价位'}</figcaption></figure>
}
export function Hours({data,length=24}:{data:R[],length?:number}){
 const start=new Date()
 if(length===24)start.setHours(0,0,0,0)
 else {start.setMinutes(0,0,0);start.setTime(+start-(length-1)*3600000)}
 const groups=groupHours(data,+start,length),high=Math.max(...groups)
 if(!high)return <p>{length===24?'今天暂无事件':'近 28 小时没有成交'}</p>
 const label=groups.map((n,i)=>new Date(+start+i*3600000).getHours()+'时 '+n+' 条').join('、')
 return <figure className="v7-timeline"><div className="v7-hours" title={label} role="img" aria-label={label}>{groups.map((n,i)=><i key={i} title={new Date(+start+i*3600000).getHours()+'时 '+n+' 条'} style={{height:n?(100*n/high)+'%':'2px',background:n?'var(--blue)':'var(--line)'}}/>)}</div>
 <figcaption>{groups.map((_,i)=>i%4===0&&<span key={i}>{String(new Date(+start+i*3600000).getHours()).padStart(2,'0')}:00</span>)}</figcaption></figure>
}
export function Breakdown({paper:p,unit='USDC'}:{paper:R,unit?:string}){
 const {ok,values,sum}=components(p)
 if(!ok)return <p role="alert">收益构成与总额不符，请核对记录。</p>
 return <div className="v7-parts"><strong>收益构成 · <span className={Number(sum)>=0?'v74-gain':'v74-loss'}>{pnlText(sum)}</span> {unit}</strong>
 {['已实现盈亏','浮动盈亏','手续费','资金费'].map((name,i)=><div key={name}><span>{name}</span><span className="v7-contribution" aria-hidden><i style={{width:Math.abs(Number(values[i]))/Math.max(...values.map(v=>Math.abs(Number(v))),Number.MIN_VALUE)*100+'%',background:Number(values[i])<0?'var(--down)':'var(--up)'}}/></span><span className={Number(values[i])>=0?'v74-gain':'v74-loss'}>{pnlText(values[i])}</span></div>)}</div>
}
export function daysLeft(start:number|undefined,end:number|null,now:number){
 return start!=null&&end!=null&&end>start?percent(end-now,end-start):null
}
