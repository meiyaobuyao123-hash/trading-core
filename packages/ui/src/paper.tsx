import {Mark} from './connections.js';
import {Lines,Meter,percent,Curve,Hours} from './charts.js';
import React,{useEffect,useState} from 'react';
import {useInbox,TopActions,strategyName,type StrategyControl} from './strategy.js';
type R=Record<string,any>;
const labels:R={single:'单笔名义金额',gross:'总投入',leverage:'最大杠杆',loss:'单日最大亏损',count:'运行策略数'};
import {displayMoney as money,displayNumber,pnlText,netEquity} from './format.js';
const date=(n:number)=>new Date(n).toLocaleString('zh-CN',{hour12:false});
import type {TradeClient} from './trade.js'
const keys=['single','gross','loss','leverage','count']
const byKey=(a:number[])=>Object.fromEntries(keys.map((k,i)=>[k,a[i]]))
export function PaperPanel({call,trade,view,tab='事件'}:{trade?:TradeClient;call:StrategyControl,view:string,tab?:string,inbox?:React.ReactNode}){
 const [info,set]=useState<R>(),[prefs,edit]=useState<R>(),[what,confirm]=useState(''),[msg,report]=useState('');
 const feed=useInbox(call);
 const reload=async()=>{
  const paper=await call({op:'paper'})
  if(!trade||view!=='settings')return paper
  const x=await trade('readCaps',{})
  return {...paper,limits:byKey(x.values),ceilings:byKey(x.ceilings)}
 }
 const save=(before:R,next:R,approved:boolean)=>trade?
   trade('setCaps',{before:keys.map(k=>Number(before[k])),value:keys.map(k=>Number(next[k])),approved}):
   call({op:'limits',value:next,approved})
 useEffect(()=>{
  let closed=false;
  const poll=async()=>{
    try{const v=await reload();if(!closed){set(v);edit(p=>p??v.limits??{})}}catch{if(!closed)report('未能读取模拟盘')}
  };
  void poll();const id=setInterval(poll,4500);
  return ()=>{closed=true;clearInterval(id)}
 },[call,trade,view]);
 const [focusId,focusRow]=useState('');
 if(!info||!info.balance)return <p className="tc-muted">{msg||'正在读取模拟盘…'}</p>;
 const {balance:b,journal:j,fills,events}=info;
 const entry=j.items.find((v:R)=>v.id===focusId)??j.items[0]
 const fill=fills.find((v:R)=>v.id===focusId)??fills[0]
 const changeLimit=async(k:string,x:string)=>{
  const next={...prefs,[k]:x}
  edit(next)
  const value=Number(x)
  if(!info.limits||!Number.isFinite(value)||value<=0||value>=info.limits[k]||(['count','leverage'].includes(k)&&!Number.isInteger(value)))return
  try{
   // Apply a single lowered value, never another unconfirmed pending increase.
   await save(info.limits,{...info.limits,[k]:value},false)
   set(await reload());report('限额已调低')
  }catch{report('未能调低，请核对当前限额')}
 }
 const apply=async(op:string)=>{
  try{
   const values=op==='limits'?{value:Object.fromEntries(Object.keys(labels).map(k=>[k,Number(prefs?.[k])]))}:{};
   if(op==='limits')await save(info.limits,values.value!,what==='limits');else await call({op,...values,approved:true});set(await reload());report('已完成')
  }catch{report('操作未完成，请检查参数和当前状态')}
  confirm('')
 };
 return <section className="book34 g7" id={view==='settings'?'pref-限额':undefined} tabIndex={-1}>

 {msg&&<p role="status">{msg}</p>}
 {view==='settings'?<>

 <div className="k7 limitHead34">{[[trade?'平台最多投入':'模拟盘最多投入','gross'],['单日最多亏损','loss'],['最多同时运行','count']].map(([label,k])=><div className="co" key={k}>{label}<b>{k==='count'?info.limits?.[k]+' 个':money(info.limits?.[k])+' USDC'}</b></div>)}</div>
 <section className="c7 block34"><p>{trade?'加密平台模拟 · 调低立即生效，调高需要确认。已有策略保留。实盘最多投入由你在开通实盘时单独设置。':'本机模拟盘参考限额，不修改平台限额。'}</p>
 {Object.keys(labels).map((k,i)=>{
 const ceiling=info.ceilings?.[k]??({leverage:100,count:100} as R)[k]??Math.max(10000,Number(info.limits?.[k]??0))
 const label=['单笔最大金额','总投入上限','最大杠杆','单日最大亏损','同时运行的策略'][i]
 return <div key={k} className="lm34"><label htmlFor={'num-'+k}>{label}<small>{['新单名义金额','所有运行中策略的本金','合约适用','当日亏损达到后停止新开仓','不含盯盘提醒'][i]}</small></label>
 <input type="range" min={1} max={ceiling} aria-label={label+'滑块'} value={prefs?.[k]||1} onChange={e=>edit({...prefs,[k]:e.target.value})} onPointerUp={e=>void changeLimit(k,e.currentTarget.value)} onKeyUp={e=>{if(e.key.startsWith('Arrow'))void changeLimit(k,e.currentTarget.value)}}/>
 <input type="number" min="0" id={'num-'+k} value={prefs?.[k]??''} onBlur={e=>void changeLimit(k,e.target.value)} onChange={e=>edit({...prefs,[k]:e.target.value})}/></div>
 })}
 <footer className="fx"><button className="b7" onClick={()=>edit(info.limits)}>还原</button><span className="sp0"/><button className="b7 p" onClick={()=>Object.keys(labels).some(k=>Number(prefs?.[k])>info.limits[k])?confirm('limits'):void apply('limits')}>保存限额</button></footer></section>
 </>:view==='events'?<Records {...{feed,tab,info}}/>:view==='assets'?<>
 <div className="k7 equity15">
  <div>模拟资产 · USDC<strong>{money(Number(b.cash)+Number(b.floating))}</strong></div>
  <div>可用<strong>{money(b.available)}</strong></div><div>策略占用<strong>{money(b.locked)}</strong></div>
  <div>累计盈亏<strong>{pnlText(netEquity(b))}</strong></div>
 </div>
 <section className="holdings15 c7 block34"><h3>持仓</h3>
 {!info.positions?.length?<p>暂无模拟持仓。成交后可在这里查看数量和市值 USDC。</p>:<>
 {info.positions.some((r:R)=>r.value==null)&&<p role="status">行情中断，资产总额沿用上次估值。</p>}
 <table><thead><tr>{['标的','数量','市值 USDC','行情来源','浮动盈亏'].map(k=><th key={k}>{k}</th>)}</tr></thead>
 <tbody>{info.positions.map((r:R)=><tr key={r.id}><td><strong>{r.symbol} {r.market==='spot'?'现货':Number(r.qty)>0?'永续多仓':'永续空仓'}</strong>{r.stopped&&' · 已停留仓'}</td>
 <td>{displayNumber(r.qty,'size')}</td><td>{r.value==null?'—':money(r.value)}</td>
 <td>{['binance','hyperliquid'].includes(r.source)&&<Mark small id={r.source}/>}{r.source==='binance'?'币安':r.source==='hyperliquid'?'Hyperliquid':r.source??'—'}</td>
 <td className={Number(r.floating)>=0?'v74-gain':'v74-loss'}>{r.floating==null?'—':pnlText(r.floating)}</td></tr>)}</tbody></table>
 <small>按最近标记价估算，模拟盘将 USDT 与 USDC 按 1 比 1 折算。</small></>}
 </section><div className="sb c7 block34"><b>查看真实资产</b><button className="b7 o" onClick={()=>window.dispatchEvent(new Event("ma:assets"))}>切换至实盘</button></div>
 </>:<>
 <div className="k7 v7-performance"><div>总盈亏 · USDC<strong className={Number(netEquity(b))>=0?'v74-gain':'v74-loss'}>{pnlText(netEquity(b))}</strong></div>
 <Curve points={[...info.curve,{stamp:Date.now(),total:String(netEquity(b))}]}/><div>已用本金 · USDC<strong>{money(b.locked)}</strong><Meter label="已用本金" value={percent(b.locked,10000)}/></div></div>
 <div className="portfolio15-pause"><button className="tc-danger" onClick={()=>confirm('pauseAll')}>全部暂停</button></div>
 </>}
 {what&&<section className="ma-review" role="group">
 {what==='limits'?<><p>请核对限额变化</p>{Object.keys(labels).map(k=><span key={k}>{labels[k]} {info.limits?.[k]??'未设置'} → {prefs?.[k]??'未填写'}　</span>)}</>:what==='resetPaper'?<p>将结束所有模拟交易策略，并恢复为 10,000 USDC。历史保留。</p>:<p>暂停全部模拟交易策略，持仓不变，保留止损。盯盘提醒继续运行。</p>}
 <div><button onClick={()=>confirm('')}>取消</button> <button className="tc-primary" onClick={()=>void apply(what)}>确认</button></div></section>}
 </section>
}

const clock=(t:number)=>new Date(t).toTimeString().slice(0,5)
export function dateLabel(t:number){
 const d=new Date(t),now=new Date()
 if(d.toDateString()===now.toDateString())return '今天'
 now.setDate(now.getDate()-1)
 return now.toDateString()===d.toDateString()?'昨天':d.toLocaleDateString('zh-CN')
}
function distribution(stamp:number,min:number,max:number){
 return {left:(max===min?50:Math.min(99,Math.max(1,100*(stamp-min)/(max-min))))+'%'}
}
const urgency=(m:string)=>/强平|止损失败|保护失败|不一致|授权失效/.test(m)?'紧急':/中断|满足|暂停|告警|异常/.test(m)?'重要':'普通'
function Records({feed,tab,info}:{feed:R,tab:string,info:R}){
 const [focus,select]=useState('')
 const name=(id:string)=>{const r=feed.items.find((x:R)=>x.id===id);return r?strategyName(r):'模拟策略'}
 const {journal:j,fills}=info
 const ev=[...feed.events,...info.events.map((x:R)=>({...x,n:'e'+x.seq,msg:x.kind+' · '+x.detail}))].sort((a,b)=>b.stamp-a.stamp)
 const e=ev.find(v=>String(v.n)===focus)??ev[0]
 const f=fills.find((v:R)=>v.id===focus)??fills[0], a=j.items.find((v:R)=>v.id===focus)??j.items[0]
 const data=tab==='事件'?[['时间','级别','说明'],...ev.map(x=>[date(x.stamp),urgency(x.msg),x.msg])]:tab==='成交'?[['时间','标的','方向','数量','成交价','费用','盈亏','策略','成交原因'],...fills.map((x:R)=>[date(x.stamp),x.detail.coin,x.detail.side,x.detail.qty,x.detail.price,x.detail.fee,x.detail.pnl,name(x.strategy),x.detail.reason])]:[['时间','标的','方向','依据','到期','结果'],...j.items.map((x:R)=>[date(x.created),x.symbol,x.direction,x.basis,date(x.due),x.state])]
 const file='data:text/csv;charset=utf-8,'+encodeURIComponent('\uFEFF'+data.map(x=>x.map((v:unknown)=>'"'+String(v??'').replace(/^([\s]*[=+@-])/,"'$1").replaceAll('"','""')+'"').join(',')).join('\n'))
 const tick=Date.now(),min=Math.min(tick,...ev.map(x=>x.stamp),tick-86400000)
 const origin=f?.detail.source==='binance'?'币安':f?.detail.source==='hyperliquid'?'Hyperliquid':'模拟盘'
 return <div className="g7 two ledger34">
 <TopActions><a className="b7" download={tab+'.csv'} href={file}>导出 CSV</a></TopActions>
 {tab==='事件'?<><div className="g7"><section className="c7 block34"><div className="sb"><b>时间轴</b><span className="su">● 普通　<span className="dn">● 紧急</span>　● 重要　◌ 睡眠</span></div>
 <div className="strip34">{ev.map(x=><i key={x.n} title={clock(x.stamp)+' '+x.msg} data-level={urgency(x.msg)} style={distribution(x.stamp,min,tick)}/>)}</div><div className="sb su"><small>{date(min)}</small><small>现在</small></div></section>
 <section className="c7">{!e&&<p className="block34">暂时没有记录</p>}{ev.map((x,i)=><React.Fragment key={x.n}>{(!i||dateLabel(x.stamp)!==dateLabel(ev[i-1].stamp))&&<h3 className="hd7">{dateLabel(x.stamp)}</h3>}
 <button className={'ev '+(x===e?'on':'')} onClick={()=>select(String(x.n))}><time>{clock(x.stamp)}</time><span className={'t7 '+(urgency(x.msg)==='紧急'?'r':'')}>{urgency(x.msg)}</span><span className="co"><b>{x.id?name(x.id):x.kind}</b><span className="su">{x.msg}</span></span>›</button></React.Fragment>)}</section></div>
 {e&&<aside className="c7 block34 g7"><b>{date(e.stamp)}</b><h3>发生了什么</h3><span>{e.msg}</span><h3>系统处理</h3><span>{e.count?'已发送 '+e.count+' 次提醒':e.detail??'已写入本机记录'}</span><h3>是否需要处理</h3><p>{urgency(e.msg)==='紧急'?'请立即到平台核对持仓和保护单':/中断/.test(e.msg)?'请检查行情连接，确认恢复后再继续':'无需操作'}</p></aside>}</>:
 tab==='成交'?<><div className="g7"><section className="c7 block34"><div className="sb"><b>成交分布</b><span className="su legend55"><span>买入</span>　<span>卖出</span>　<span>平仓</span></span></div>
 {Array.from(new Set<string>(fills.map((r:R)=>r.strategy))).map(id=><div key={id} className="fx"><span>{name(id)}</span><div className="strip34 sp0">{fills.filter((x:R)=>x.strategy===id).map((x:R)=><i key={x.id} title={date(x.stamp)} data-level={/平/.test(x.detail.side)?'普通':x.detail.side==='买入'?'买':'紧急'} style={distribution(x.stamp,Math.min(...fills.map((r:R)=>r.stamp)),tick)}/>)}</div></div>)}</section>
 <section className="c7 scx"><table className="tbl"><thead><tr>{data[0].map((x:string)=><th key={x}>{x}</th>)}</tr></thead><tbody><PageRows table rows={fills} draw={(x:R,i:number)=><tr key={x.id} tabIndex={0} aria-selected={f===x} onKeyDown={e=>{if(e.key==='Enter')select(x.id)}} onClick={()=>select(x.id)}>{data[i+1].map((v:unknown,n:number)=><td key={n}>{n>=3&&n<=6?displayNumber(v,'size'):n?String(v??'—'):clock(x.stamp)}</td>)}</tr>}/></tbody></table></section></div>
 {f?<aside className="c7 block34 g7"><h3>成交来源</h3><b>{name(f.strategy)}</b><p>{origin} · {date(f.stamp)}</p>{fills.filter((x:R)=>x.strategy===f.strategy&&x.stamp<=f.stamp).slice(0,6).map((x:R)=><div key={x.id} className="kv7"><span>{clock(x.stamp)} · {x.detail.side}</span><b>{displayNumber(x.detail.qty,'size')} {x.detail.coin}</b></div>)}<p>{f.detail.reason}</p></aside>:<p>暂无成交</p>}</>:
 <><div className="g7"><section className="k7 js7">{[['已记录',j.total],['已有结果',j.judged],['判断正确',j.items.filter((x:R)=>x.correct===true).length]].map(([k,v])=><div className="co" key={k}>{k}<b>{v}</b></div>)}<span>{j.judged<20?'距可统计胜率还需 '+(20-j.judged)+' 条':'胜率 '+(j.correctPct??'—')+'%'}</span></section>
 <section className="c7">{j.items.map((x:R)=><button className={'jd '+(a===x?'on':'')} key={x.id} onClick={()=>select(x.id)}><b>{x.symbol}</b><span className="co">{x.direction==='long'?'看多':x.direction==='short'?'看空':'震荡'}<small>{date(x.created)}</small></span><span>{x.basis}</span><span className="t7">{x.state}</span></button>)}</section></div>
 {a?<aside className="c7 block34 g7"><h3>{a.symbol} · {a.state}</h3><b>依据</b><p>{a.basis}</p>
 <Lines data={[['记录价',a.start.price],['结算价',a.last?.price]]}/>
 {[['把握',({medium:'中',high:'高',low:'低'} as R)[a.confidence]??a.confidence],['到期',date(a.due)],['失效条件',a.invalidation],['记录价',a.start.price],['到期价',a.last?.price],['判定说明',a.note],['资金费率',a.start.ratePct!=null?a.start.ratePct+'%':null],['持仓量',a.start.oi]].map(([k,v])=>v!=null&&<div className="kv7" key={k}><span>{k}</span><b>{v}</b></div>)}<span>{a.next}</span></aside>:<p>还没有判断记录</p>}</>}
 </div>
}
import {PageRows} from './pages.js'
