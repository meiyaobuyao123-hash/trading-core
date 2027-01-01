import React from 'react'
import {positions} from './charts.js'
import {displayNumber} from './format.js'

export function Code({symbol}:{symbol:string}){
 const name=String(symbol??'')
 return <span className="cb7" style={{fontSize:name.length>5?11:12}} aria-hidden="true">{name}</span>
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
  {Array.from({length:45},(_,i)=><line key={i} x1={3+6*i} x2={3+6*i} y1={i%4?12:8} y2={i%4?22:26} stroke="#52617A" strokeWidth={2}/>)}
  {marks.map(({label,left},i)=><rect key={i} x={2.64*left+1} width="4" rx="2" height="30" y={2} fill={/止损|强平/.test(label)?'#FF877E':/上限|止盈/.test(label)?'#46D8AA':'#75A4FF'}/>)}
 </svg><div className="sb f12">{marks.map(({label,n},i)=><span key={i}>{label} {displayNumber(n,'price')}</span>)}</div></>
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
