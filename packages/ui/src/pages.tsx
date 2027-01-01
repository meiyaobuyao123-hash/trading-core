import React,{useEffect,useRef,useState} from 'react'
export function PageRows<T>({rows,draw,table=false}:{rows:T[],draw:(item:T,i:number)=>React.ReactNode,table?:boolean}){
 const [end,more]=useState(50)
 const target=useRef<HTMLButtonElement>(null)
 const next=()=>more(n=>n+50)
 useEffect(()=>{
  if(!target.current||!window.IntersectionObserver)return
  const observer=new IntersectionObserver(items=>{if(items.some(x=>x.isIntersecting))next()})
  observer.observe(target.current)
  return ()=>observer.disconnect()
 },[end,rows.length])
 const anchor=<button className="b7 g" ref={target} onClick={next}>显示更多记录</button>
 return <>{rows.slice(0,end).map(draw)}{end<rows.length&&(table?<tr><td colSpan={9}>{anchor}</td></tr>:anchor)}</>
}
