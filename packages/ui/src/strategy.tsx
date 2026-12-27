import React,{useEffect,useRef,useState} from 'react';
type Row=Record<string,any>;
export type StrategyControl=(input:Row)=>Promise<Row>;
const names:Record<string,string>={alert:'盯盘提醒',order:'单笔买卖',trailing:'移动止损',protect:'止盈止损',twap:'分批买卖',recurring:'定投',grid:'网格',dca:'补仓',rule:'自定义规则',
kind:'类型',symbol:'标的',market:'市场',lower:'区间下限',upper:'区间上限',lowerStop:'下方止损',upperStop:'上方止损',spacing:'间距',grids:'格数',direction:'方向',amount:'金额',amountType:'金额单位',firstAmount:'首单金额',addAmount:'每次金额',leverage:'杠杆',stopLossPrice:'止损价',stopLossPct:'止损 %',takeProfitPct:'止盈 %',takeProfitAmount:'目标收益',action:'动作',compare:'比较方向',metric:'条件',value:'阈值',window:'周期',expiresAt:'到期',repeat:'重复',reason:'依据',orderType:'委托',limitPrice:'限价',durationMinutes:'时长（分钟）',trailPct:'回撤 %',trailDiff:'回撤价差',maxAdds:'加仓上限',stepPct:'间距 %',times:'次数',every:'周期',time:'时间',until:'截止',rounds:'轮次',conditions:'条件',join:'组合',weekday:'星期',monthDay:'每月几号',hours:'间隔小时',maxPrice:'价格上限',closePct:'平仓 %',reducePct:'减仓 %',activationPrice:'开始跟踪价',neutral:'中性',long:'做多',short:'做空',open_long:'开多',open_short:'开空',buy:'买入',sell:'卖出',close:'平仓',price:'标记价',above:'高于',below:'低于',arithmetic:'等差',geometric:'等比',limit:'限价',single:'单笔',week:'每周',day:'每天',month:'每月',spot:'现货',perp:'永续'};
function show(value:any):string{
  if(Array.isArray(value))return value.map(show).join(' · ');
  if(typeof value==='boolean')return value?'是':'否';
  if(value&&typeof value==='object')return Object.values(value).map(show).join(' ');
  return Object.hasOwn(names,value)?names[value]:String(value);
}
function Sketch({row}:{row:Row}){
  const p=row.preview;
  if(!p?.mark)return null;
  const n=Math.min(40,p.grids??(row.fields.kind==='twap'?24:2));
  return <figure className="ma-sketch" aria-label="参考价格">
    <span>{p.asset} {p.mark}</span>
    <div>{Array.from({length:n+1},(_,i)=><i key={i} data-buy={i<(p.buyCount??1)}/>)}</div>
    <figcaption>{row.fields.lower??row.fields.value} {p.buyCount!=null&&p.buyCount+' 买单 · '+p.sellCount+' 卖单'} {row.fields.upper}</figcaption>
  </figure>;
}
export function Drafts({call}:{call:StrategyControl}){
 const [rows,set]=useState<Row[]>([]),[id,choose]=useState(''),[error,report]=useState(''),[note,hint]=useState(''),[busy,lock]=useState(false),[delayed,delay]=useState(false);
 const active=useRef(false);
 useEffect(()=>{
   let closed=false,running=false;
   const refresh=async()=>{
     if(closed||running||active.current)return;
     running=true;
     try{const r=await call({op:'list'});if(!closed&&!active.current){set(r.items);report('')}}
     catch{if(!closed&&rows.length)report('无法同步，请稍后再试')}
     finally{running=false}
   };
   void refresh();const timer=setInterval(refresh,1800);return ()=>{closed=true;clearInterval(timer)};
 },[call]);
 const row=rows.find(r=>r.id===id)??rows[0];
 if(!row&&!error)return null;
 if(!row)return <aside className="ma-cards" role="status">{error}</aside>;
 const {fields:f,preview:p}=row;
 const doAction=async(op:string)=>{
   if(active.current)return;
   active.current=true;lock(true);hint('');delay(false);
   const timer=setTimeout(()=>delay(true),10000);
   try{
     const r=await call({op,id:row.id,rev:row.rev});
     hint(r.recheck?'价格或时间发生变化，请核对新版本再确认。':r.duplicate?'已在另一个窗口确认':r.next);
     set((await call({op:'list'})).items);
   }catch(e){hint(e instanceof Error?e.message:'操作未完成，请重新查看状态')}
   finally{clearTimeout(timer);active.current=false;lock(false)}
 };
 const waiting=['待确认','行情中断','缺少信息'].includes(row.state);
 return <aside className="ma-cards" aria-label="策略卡片">
  <div className="ma-switch">{rows.map(r=><button key={r.id} aria-pressed={r.id===row.id} onClick={()=>{choose(r.id);hint('')}}>{r.fields.symbol} · {r.state}</button>)}</div>
  <section>
   <div className="ma-title"><strong>{f.symbol} {show(f.kind&&f.kind!=='single'?f.kind:row.kind)}</strong>
   {waiting&&['spot','perp'].includes(f.market)&&<button disabled={busy} onClick={()=>doAction('switch')}>改为{f.market==='perp'?'现货':'永续'}</button>}</div>
   <small>模拟盘 · {show(f.market)} · 第 {row.rev} 版 · {row.state}</small>
   <Sketch row={row}/>
   {p?.capital!=null&&<dl className="ma-grid">{[['本金上限',p.capital],['杠杆',String(f.leverage??1)+' 倍'],['最大仓位',p.notional],['最坏亏损',p.worst],['每格净收益',p.netPct?.join(' – ')+(p.netPct?'%':'')],['在线时止损',p.onlineLoss],['预估强平价',p.liquidation],['每小时资金费',p.ratePct!=null?p.ratePct+'%':null]].map(([label,value])=>value!=null&&value!=='undefined'&&<div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
   {p?.capital!=null&&<small>金额单位 USDC · 含手续费，滑点按 0.5% 估算</small>}
   <dl>{Object.entries(f).map(([key,value])=><div className="ma-param" key={key}><dt>{names[key]??key}</dt><dd>{value==='market'?'市价':show(value)}</dd><small data-origin={row.sources[key]}>{row.sources[key]}</small></div>)}</dl>
   {row.warnings.map((w:string)=><p className="ma-warning" key={w}>{w}</p>)}
   <p role="status">{error||note||row.next}</p>
   <small>只记录确认，策略暂时不会运行。</small>
  </section>
  {waiting&&<footer><button disabled={busy} onClick={()=>doAction('discard')}>放弃</button><button onClick={()=>hint('在左边聊天中说出要修改的字段，再核对新版本。')}>去聊天里改</button>
    <button className="tc-primary" disabled={busy||row.state==='缺少信息'} onClick={()=>doAction(row.state==='行情中断'?'reprice':'confirm')}>{busy?delayed?'正在核对结果':'核对中…':row.state==='行情中断'?'刷新预估':'确认记录'}</button></footer>}
 </aside>;
}
