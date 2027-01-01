import React from 'react'
import {positions} from './charts.js'
import {displayNumber} from './format.js'

export function Code({symbol}:{symbol:string}){
 const name=String(symbol??'')
 return <span className="cb7" style={{fontSize:Math.max(11,Math.min(12,64/name.length)),overflowWrap:"anywhere"}} aria-hidden="true">{name}</span>
}
export function Field({label,origin,children}:{label:string;origin?:string;children:React.ReactNode}){
 if(children==null||children==='')return null
 const type=origin==='用户原话'||origin==='你设定'?'你设定':origin==='默认值'?'默认':origin
 return <div className="kv7"><dt>{label}</dt><dd className="fx">{children}
 {type&&<span className={'t7 '+(type==='你设定'?'u':type==='AI 建议'?'a':'')}>{type}</span>}</dd></div>
}
export function PriceStrip({levels}:{levels:[string,unknown][]}){
 const marks=positions(levels).sort((a,b)=>a.left-b.left)
 if(!marks.length)return null
 return <><svg viewBox="0 0 270 34" role="img" aria-label={marks.map(m=>m.label+' '+m.n).join('，')}>
  <path d="M5 22H265" stroke="currentColor" opacity=".28" strokeWidth="1.5"/>
  {marks.map(({label,left},i)=>{
    const x=5+2.6*left
    const color=/止损|强平/.test(label)?'#E55044':/止盈/.test(label)?'#19AB76':/卖单/.test(label)?'#9AA5B4':'#477FFF'
    return /现价|标记/.test(label)?<g key={i} fill="currentColor"><path stroke="currentColor" strokeWidth="2.5" d={`M${x} 9v19`}/><circle cx={x} cy="6" r="4"/></g>:
     <rect key={i} x={x-2} width="4" rx="1" height="15" y={8} fill={color}/>
  })}
 </svg><div className="sb f12 scale-caption">{marks.filter(m=>!/买单|卖单/.test(m.label)).map(({label,n},i)=><span key={i}>{label} {displayNumber(n,'price')}</span>)}</div></>
}
export function Ticket({cancelStart,symbol,title,detail,badge,children,action,disabled,busy,discard,edit,accept,cancelText,demo=false}:{
 cancelStart?:()=>void;cancelText?:string;symbol:string;title:string;detail:string;badge:string;children:React.ReactNode;action:string;disabled?:boolean;busy?:boolean;discard?:()=>void;edit?:()=>void;accept:()=>void;demo?:boolean
}){
 return <section className={'c7 cf'+(demo?' trade15-card':'')}>
  <div className="cfh"><Code symbol={symbol}/><div className="co"><h2 className="f18 b6">{title}</h2><span className="f13 su">{detail}</span></div>
  <span className={'t7 '+(demo?'u':'g')}>{badge}</span></div>
  <div className="cfb">{children}</div>
  <footer className="cff">
   {discard&&<button disabled={busy} className="b7 g" onClick={discard}>{cancelText??'放弃'}</button>}
   {edit&&<button disabled={busy} className="b7" onClick={edit}>修改</button>}
   {cancelStart?<button className="b7 d" onClick={cancelStart}>停止启动</button>:
   <button className="b7 p" disabled={busy||disabled} onClick={accept}>{action}</button>}
  </footer>
 </section>
}
export function Risk({left,right,a,b,loss,levels,children}:{children?:React.ReactNode;left:string;right:string;a:React.ReactNode;b:React.ReactNode;loss?:boolean;levels:[string,unknown][]}){
 return <div className="k7 ik"><div className="sb">
  {a!=null&&<div className="co"><span className="f13">{left}</span><b className={loss?'loss':''}>{a}</b></div>}
  {b!=null&&<div className="co rt"><span className="f13">{right}</span><b>{b}</b></div>}
 </div>{children??<PriceStrip levels={levels}/>}</div>
}

// Scale drawings represent the actual price range and schedule, never synthetic history.
export function Ladder({low,high,buys,sells}:{low:unknown;high:unknown;buys:number;sells:number}){
 const count=buys+sells
 if(!(count>0&&Number.isInteger(count)))return null
 const size=Math.min(80,count)
 return <><svg viewBox="0 0 304 48" role="img" aria-label={buys+' 买单，'+sells+' 卖单'}>
  <path d="M4 36H300" stroke="#33405A" strokeWidth={1.5}/>
  {Array.from({length:size},(_,i)=><rect key={i} x={4+296*i/size} y="13" height="23" width={Math.min(7,225/size)} rx="1" fill={i*count<buys*size?'#75A4FF':'#C5CFDF'}/>)}
  <rect x={2+296*buys/count} y="3" width="3" height="38" rx="1" fill="white"/>
 </svg><div className="sb f12"><span>{low!=null?displayNumber(low,'price'):''}</span><span>{buys} 买单　{sells} 卖单</span><span>{high!=null?displayNumber(high,'price'):''}</span></div></>
}
export function Schedule({times,start,end}:{times:number;start:string;end:string}){
 const count=Math.min(60,Math.max(1,Math.floor(times)))
 return <><svg viewBox="0 0 304 48" role="img" aria-label={times+' 次'}>
 {Array.from({length:count},(_,i)=><rect key={i} x={4+i*292/Math.max(1,count-1)} width={Math.min(7,180/count)} y="10" height="28" rx="1" fill={i?'#52617A':'#75A4FF'}/>)}
 </svg><div className="sb f12"><span>{start}</span><span>{times} 次</span><span>{end}</span></div></>
}

export function Pick({label,value,items,choose,disabled=false}:{label:string;value:string;items:[string,string][];choose:(id:string)=>void;disabled?:boolean}){
 const [open,toggle]=React.useState(false)
 const root=React.useRef<HTMLDivElement>(null)
 React.useEffect(()=>{
  if(!open)return
  const close=(e:Event)=>{if(!root.current?.contains(e.target as Node))toggle(false)}
  document.addEventListener('pointerdown',close)
  return ()=>document.removeEventListener('pointerdown',close)
 },[open])
 return <div className="pick74" ref={root} onKeyDown={e=>{if(e.key==='Escape')toggle(false)}} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))toggle(false)}}>
  <button type="button" className="b7 g" disabled={disabled} aria-label={label} aria-expanded={open} onClick={()=>toggle(!open)}>{items.find(([id])=>id===value)?.[1]??value} ﹀</button>
  {open&&<div className="c7" role="group" aria-label={label}>{items.map(([id,name])=><button type="button" className="b7" aria-pressed={id===value} key={id} onClick={()=>{choose(id);toggle(false)}}>{name}</button>)}</div>}
 </div>
}
export function elapsed(since?:number){
 const min=Math.floor((Date.now()-Number(since))/60000)
 if(!Number.isFinite(min)||min<0)return ''
 return min>=1440?Math.floor(min/1440)+' 天':min>=60?Math.floor(min/60)+' 小时':min>0?min+' 分钟':'不足 1 分钟'
}
