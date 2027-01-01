import {Mark} from './connections.js';
import {Lines,Meter,percent,Curve,Hours} from './charts.js';
import React,{useEffect,useState} from 'react';
import type {StrategyControl} from './strategy.js';
type R=Record<string,any>;
const labels:R={single:'单笔名义金额',gross:'总投入',leverage:'最大杠杆',loss:'单日最大亏损',count:'运行策略数'};
import {displayMoney as money,displayNumber,pnlText,netEquity} from './format.js';
const date=(n:number)=>new Date(n).toLocaleString('zh-CN',{hour12:false});
export function PaperPanel({call,view,inbox}:{call:StrategyControl,view:string,tab?:string,inbox?:React.ReactNode}){
 const [info,set]=useState<R>(),[prefs,edit]=useState<R>(),[what,confirm]=useState(''),[msg,report]=useState(''),[tab,pick]=useState('事件');
 useEffect(()=>{
  let closed=false;
  const poll=async()=>{
    try{const v=await call({op:'paper'});if(!closed){set(v);edit(p=>p??v.limits??{})}}catch{if(!closed)report('未能读取模拟盘')}
  };
  void poll();const id=setInterval(poll,4500);
  return ()=>{closed=true;clearInterval(id)}
 },[call]);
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
   await call({op:'limits',value:{...info.limits,[k]:value},approved:false})
   set(await call({op:'paper'}));report('限额已调低')
  }catch{report('未能调低，请核对当前限额')}
 }
 const apply=async(op:string)=>{
  try{
   const values=op==='limits'?{value:Object.fromEntries(Object.keys(labels).map(k=>[k,Number(prefs?.[k])]))}:{};
   await call({op,...values,approved:true});set(await call({op:'paper'}));report('已完成')
  }catch{report('操作未完成，请检查参数和当前状态')}
  confirm('')
 };
 return <section className="ma-paper c7" id={view==='settings'?'pref-限额':undefined} tabIndex={-1}>
 {view==='settings'&&<header><h3>模拟盘</h3><span>使用各策略确认的行情来源</span></header>}
 {msg&&<p role="status">{msg}</p>}
 {view==='settings'?<>
 <div className="v7-limit-summary k7">{['gross','loss','leverage'].map(k=><div key={k}>{labels[k]}<strong>{k==='leverage'?info.limits?.[k]??'—':money(info.limits?.[k])} {k==='leverage'?'倍':'USDC'}</strong></div>)}</div><h3>参考限额</h3><p>超出时模拟盘仍可运行，卡片会提示。本页不会开启实盘。模拟账户以 USDC 计价，USDT 与 USDC 按 1 比 1 计算。</p>
 <div className="ma-settings">{Object.entries(labels).map(([k,label])=>{
 const ceiling=({leverage:100,count:100} as R)[k]??Math.max(10000,Number(info.limits?.[k]??0))
 return <div key={k}><label htmlFor={'num-'+k}>{label}</label><input type="range" min={1} max={ceiling} aria-label={label+'滑块'} value={prefs?.[k]||1} onChange={e=>edit({...prefs,[k]:e.target.value})} onPointerUp={e=>void changeLimit(k,e.currentTarget.value)} onKeyUp={e=>{if(e.key.startsWith('Arrow'))void changeLimit(k,e.currentTarget.value)}}/>
 <input type="number" min="0" id={'num-'+k} value={prefs?.[k]??''} onBlur={e=>void changeLimit(k,e.target.value)} onChange={e=>edit({...prefs,[k]:e.target.value})}/></div>
 })}</div>
 <button className="tc-primary" onClick={()=>confirm('limits')}>保存限额</button> <button className="tc-danger" onClick={()=>confirm('resetPaper')}>重置模拟盘</button>
 </>:view==='events'?<>
 <div className="tc-segments">{['事件','模拟成交','判断','策略过程'].map(n=><button key={n} aria-pressed={tab===n} onClick={()=>pick(n)}>{n}</button>)}</div>
 {tab==='事件'?inbox:tab==='判断'?<>
 <div className="ma-numbers v7-stats k7"><div>判断记录<strong>{j.total} 条</strong></div><div>已判定<strong>{j.judged} 条</strong></div><div>正确率<strong>{j.judged<20||j.correctPct==null?'—':j.correctPct+'%'}</strong></div></div><Meter value={percent(j.judged,20)} label="距统计胜率所需样本"/><p>{j.next}</p>
 {entry?<div className="ma-list"><div>{j.items.map((v:R)=><button key={v.id} aria-pressed={entry.id===v.id} onClick={()=>focusRow(v.id)}><strong>{v.symbol} · {v.direction==='short'?'看空':v.direction==='long'?'看多':'震荡'}</strong><span>{v.state}</span><small>{date(v.created)} · {v.basis}</small></button>)}</div>
 <section><h3>{entry.symbol} · {entry.state}</h3><Lines data={[['记录价',entry.start.price],['结算价',entry.last?.price]]}/><p>{entry.basis}</p><p>{date(entry.created)} 至 {date(entry.due)}</p><p>当时 {displayNumber(entry.start.price,'price')} · 结算 {displayNumber(entry.last?.price,'price')}</p><p>{entry.next}</p></section></div>:<p>还没有判断记录。</p>}
 </>:tab==='模拟成交'?<>
 {Array.from(new Set<string>(fills.map((r:R)=>String(r.strategy)))).map(id=><div key={id}>{id.slice(0,8)} · 近 28 小时<Hours length={28} data={fills.filter((r:R)=>r.strategy===id)}/></div>)}
 {!fills.length&&<p>还没有模拟成交。</p>}
 {fill&&<div className="ma-list v7-trades"><div className="tc-table-wrap"><table aria-label="模拟成交明细"><thead><tr>{['时间','标的','方向','数量','价格','手续费','策略','原因'].map(v=><th key={v}>{v}</th>)}</tr></thead>
 <tbody>{fills.map((r:R)=><tr key={r.id}><td><button aria-pressed={fill.id===r.id} onClick={()=>focusRow(r.id)}>{date(r.stamp)}</button></td><td>{r.detail.coin}</td><td>{r.detail.side}</td><td>{displayNumber(r.detail.qty,'size')}</td><td>{displayNumber(r.detail.price,'price')}</td><td>{displayNumber(r.detail.fee,'size')}</td><td>{r.strategy.slice(0,8)}</td><td>{r.detail.reason}</td></tr>)}</tbody></table></div><section><h3>{fill.detail.coin} · {fill.detail.side}</h3>
 <p>{date(fill.stamp)}</p><dl>{[['来源',fill.detail.source==='binance'?'币安':'Hyperliquid'],['价格',displayNumber(fill.detail.price,'price')],['数量',displayNumber(fill.detail.qty,'size')],['手续费',displayNumber(fill.detail.fee,'size')],['策略',fill.strategy.slice(0,8)],['原因',fill.detail.reason]].map(([key,v])=><div key={key}><dt>{key}</dt><dd>{v??'—'}</dd></div>)}</dl></section></div>}
 <a download="模拟成交.csv" href={'data:text/csv;charset=utf-8,'+encodeURIComponent('\uFEFF时间,策略,币种,数量,价格,费用,原因\n'+fills.map((v:R)=>[date(v.stamp),v.strategy,v.detail.coin,v.detail.qty,v.detail.price,v.detail.fee,v.detail.reason].map(x=>'"'+String(x).replace(/^([=+@-])/,"'$1").replaceAll('"','""')+'"').join(',')).join('\n'))}>导出当前成交</a>
 </>:events.map((v:R)=><p key={v.seq}>{date(v.stamp)} · {v.kind} · {v.detail}</p>)}
 </>:view==='assets'?<>
 <div className="k7 equity15">
  <div>模拟资产 · USDC<strong>{money(Number(b.cash)+Number(b.floating))}</strong></div>
  <div>可用<strong>{money(b.available)}</strong></div><div>策略占用<strong>{money(b.locked)}</strong></div>
  <div>累计盈亏<strong>{pnlText(netEquity(b))}</strong></div>
 </div>
 <section className="holdings15"><h3>持仓</h3>
 {!info.positions?.length?<p>暂无模拟持仓。模拟策略成交后可在这里查看。</p>:<>
 {info.positions.some((r:R)=>r.value==null)&&<p role="status">行情中断，资产总额沿用上次估值。</p>}
 <table><thead><tr>{['标的','数量','市值 · USDC','行情来源','浮动盈亏'].map(k=><th key={k}>{k}</th>)}</tr></thead>
 <tbody>{info.positions.map((r:R)=><tr key={r.id}><td><strong>{r.symbol} {r.market==='spot'?'现货':Number(r.qty)>0?'永续多仓':'永续空仓'}</strong>{r.stopped&&' · 已停留仓'}</td>
 <td>{displayNumber(r.qty,'size')}</td><td>{r.value==null?'—':money(r.value)}</td>
 <td>{['binance','hyperliquid'].includes(r.source)&&<Mark small id={r.source}/>}{r.source==='binance'?'币安':r.source==='hyperliquid'?'Hyperliquid':r.source??'—'}</td>
 <td className={Number(r.floating)>=0?'v74-gain':'v74-loss'}>{r.floating==null?'—':pnlText(r.floating)}</td></tr>)}</tbody></table>
 <small>按最近标记价估算，模拟盘将 USDT 与 USDC 按 1 比 1 折算。</small></>}
 </section>
 </>:<>
 <div className="k7 v7-performance"><div>总盈亏 · USDC<strong className={Number(netEquity(b))>=0?'v74-gain':'v74-loss'}>{pnlText(netEquity(b))}</strong></div>
 <Curve points={info.curve}/><div>已用本金 · USDC<strong>{money(b.locked)}</strong><Meter label="已用本金" value={percent(b.locked,10000)}/></div></div>
 <div className="portfolio15-pause"><button className="tc-danger" onClick={()=>confirm('pauseAll')}>全部暂停</button></div>
 </>}
 {what&&<section className="ma-review" role="group">
 {what==='limits'?<><p>请核对限额变化</p>{Object.keys(labels).map(k=><span key={k}>{labels[k]} {info.limits?.[k]??'未设置'} → {prefs?.[k]??'未填写'}　</span>)}</>:what==='resetPaper'?<p>将结束所有模拟交易策略，并恢复为 10,000 USDC。历史保留。</p>:<p>暂停全部模拟交易策略，持仓不变，保留止损。盯盘提醒继续运行。</p>}
 <div><button onClick={()=>confirm('')}>取消</button> <button className="tc-primary" onClick={()=>void apply(what)}>确认</button></div></section>}
 </section>
}
