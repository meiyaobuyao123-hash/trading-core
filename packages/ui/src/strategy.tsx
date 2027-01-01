import {sources,type SourceId} from '../../core/src/registry.js';
import {Mark} from './connections.js';
import {displayMoney,displayNumber,pnlText,quoteUnit} from './format.js';
import {positions,Lines,Breakdown,Hours,Meter,percent} from './charts.js';
import React,{useEffect,useRef,useState} from 'react';
type Row=Record<string,any>;
export type StrategyControl=(input:Row)=>Promise<Row>;
const names:Record<string,string>={alert:'盯盘提醒',order:'单笔买卖',trailing:'移动止损',protect:'止盈止损',twap:'分批买卖',recurring:'定投',grid:'网格',dca:'补仓',rule:'自定义规则',
source:'来源',regularHoursOnly:'仅开盘时提醒',binance:'币安',hyperliquid:'Hyperliquid',kind:'类型',symbol:'标的',market:'市场',lower:'区间下限',upper:'区间上限',lowerStop:'下方止损',upperStop:'上方止损',spacing:'间距',grids:'格数',direction:'方向',amount:'金额',amountType:'金额单位',firstAmount:'首单金额',addAmount:'每次金额',leverage:'杠杆',stopLossPrice:'止损价',stopLossPct:'止损 %',takeProfitPct:'止盈 %',takeProfitAmount:'目标收益',action:'动作',compare:'比较方向',metric:'条件',value:'阈值',window:'周期',expiresAt:'到期',repeat:'重复',reason:'依据',orderType:'委托',limitPrice:'限价',durationMinutes:'时长（分钟）',trailPct:'回撤 %',trailDiff:'回撤价差',maxAdds:'加仓上限',stepPct:'间距 %',times:'次数',every:'周期',time:'时间',until:'截止',rounds:'轮次',conditions:'条件',join:'组合',weekday:'星期',monthDay:'每月几号',hours:'间隔小时',maxPrice:'价格上限',closePct:'平仓 %',reducePct:'减仓 %',activationPrice:'开始跟踪价',neutral:'中性',long:'做多',short:'做空',open_long:'开多',open_short:'开空',buy:'买入',sell:'卖出',close:'平仓',price:'标记价',above:'高于',below:'低于',arithmetic:'等差',geometric:'等比',limit:'限价',single:'单笔',week:'每周',day:'每天',month:'每月',spot:'现货',perp:'永续'};
function show(value:any):string{
  if(value==null)return '—';
  if(typeof value==='number'||typeof value==='string'&&/^-?\d+(?:\.\d+)?$/.test(value))return displayNumber(value,'price')
  if(Array.isArray(value))return value.map(show).join(' · ');
  if(typeof value==='boolean')return value?'是':'否';
  if(value&&typeof value==='object')return Object.values(value).map(show).join(' ');
  return Object.hasOwn(names,value)?names[value]:String(value);
}
function Sketch({row}:{row:Row}){
 const {fields:f,paper:p,preview:q}=row;
 const levels:[string,unknown][]=[
  ['现价',p?.mark??q?.mark],['止损',p?.stop??q?.stopPrice??f.lowerStop],
  ['止盈',p?.takeProfit??f.takeProfit],['上限',f.upper],['下限',f.lower]
 ];
 for(const o of p?.levels??[])levels.push([o.side===1?'买单':'卖单',o.price])
 return <Lines data={levels} tick={q?.tick??q?.tickSize}/>
}
function MarketNotice({row,busy,error}:{row:Row,busy:boolean,error:string}){
 const p=row.preview;
 const quoteTime=p?.time;
 const last=useRef('');
 const valid=typeof quoteTime==='string'&&Number.isFinite(Date.parse(quoteTime))&&Number(p.mark)>0;
 useEffect(()=>{if(valid)last.current=quoteTime},[valid,quoteTime]);
 const partial=['stock','fx','commodity'].includes(p?.kind)&&!p.session;
 const reason=error?'全部取不到，无法同步提醒':row.state==='行情中断'?'全部取不到，行情中断':
   partial?'部分取不到，无法确认开盘时间':'';
 if(busy)return <p role="status">正在刷新提醒…</p>;
 if(!reason)return null;
 const time=valid?quoteTime:last.current;
 return <p role="status">{reason}。{time?'上次成功取得报价 '+new Date(time).toLocaleString('zh-CN',{hour12:false}):'本页尚未成功取得报价'}</p>
}
import {useBinance} from './availability.js'
export function PricePreferences({call}:{call:StrategyControl}){
 const [current,update]=useState(''),[issue,error]=useState('')
 const ready=useBinance(call).perp
 useEffect(()=>{void call({op:'defaultSource'}).then(r=>update(r.source),()=>error('暂时无法读取'))},[call])
 return <section className="tc-ths"><h3>通用 · 行情来源</h3><label>加密货币　<select value={current} disabled={!current} onChange={e=>{const op=e.target.value==='binance'?'chooseBinance':'chooseHL';void call({op}).then(r=>{update(r.source);error('')},()=>error('无法更新，已保留原设置'))}}>
 <option value="hyperliquid">Hyperliquid</option><option value="binance" disabled={!ready}>{ready?'币安':'币安 · 当前网络无法访问'}</option></select></label>
 <p>美股和港股 · 富途　　A 股 · 同花顺</p><small>只影响新建的提醒和模拟策略，已有策略沿用确认时的来源。</small>{issue&&<p role="alert">{issue}</p>}</section>
}
import {Code,Field,Ticket,Risk,PriceStrip} from './ticket.js'
import {Ladder,Schedule} from './ticket.js'
import {PlatformOrder,DecisionDialog,type Decision,type TradeClient} from './trade.js'
export function Drafts({call,go,trade,visit,edit}:{visit?:(id?:string)=>void;edit?:()=>void;call:StrategyControl,trade?:TradeClient,go?:(source:string)=>void}){
 const available=useBinance(call).perp
 const [cards,showCards]=useState<Row[]>([])
 const [rows,set]=useState<Row[]>([]),[id,choose]=useState(''),[error,report]=useState(''),[note,hint]=useState(''),[busy,lock]=useState(false),[delayed,delay]=useState(false);
 const active=useRef(false);
 useEffect(()=>{
   let closed=false,running=false;
   const refresh=async()=>{
     if(closed||running||active.current)return;
     running=true;
     try{const r=await call({op:'list'});if(!closed&&!active.current){set(r.items);showCards(r.cards??[]);report('')}}
     catch{if(!closed&&!active.current)report('无法同步，请稍后再试')}
     finally{running=false}
   };
   void refresh();const timer=setInterval(refresh,1800);return ()=>{closed=true;clearInterval(timer)};
 },[call]);
 const [tab,switchTab]=useState<'待确认'|'运行中'>();
 const [ticket,setTicket]=useState<{id:string;demo:boolean}>()
 const [sending,submitting]=useState(false)
 const [previous,compare]=useState<Row>()
 const [starting,begin]=useState('')
 const awaiting=useRef<AbortController|null>(null)
 const [stoppable,mayStop]=useState(false)
 useEffect(()=>()=>awaiting.current?.abort(),[])
 const [cannot,denyStart]=useState('')
 const [sourcePanel,panel]=useState(false)
 const picker=useRef<HTMLDivElement>(null)
 React.useLayoutEffect(()=>{
  const menu=picker.current, area=menu?.closest('.cfb'),anchor=menu?.parentElement
  if(!sourcePanel||!menu||!area||!anchor)return
  // Retain the warning inside the scrollable card, above its sticky action buttons.
  const fit=()=>{
   const bounds=area.getBoundingClientRect(),trigger=anchor.getBoundingClientRect()
   const below=bounds.bottom-trigger.bottom-12,above=trigger.top-bounds.top-12
   const up=below<220&&above>below
   menu.style.top=up?'auto':'calc(100% + 8px)'
   menu.style.bottom=up?'calc(100% + 8px)':'auto'
   menu.style.maxHeight=Math.max(152,Math.floor(up?above:below))+'px'
  }
  const observer=new ResizeObserver(fit)
  observer.observe(area);observer.observe(anchor)
  area.addEventListener('scroll',fit)
  fit()
  return ()=>{observer.disconnect();area.removeEventListener('scroll',fit)}
 },[sourcePanel])
 const [review,ask]=useState<Decision>()
 const [why,explainRequote]=useState('')
 const pending=rows.filter(r=>['待确认','缺少信息','行情中断'].includes(r.state))
 const running=rows.filter(r=>!pending.includes(r)&&!['已结束','已归档'].includes(r.state))
 const group=tab??(pending.length?'待确认':'运行中')
 const list=group==='待确认'?pending:running
 const row=list.find(r=>r.id===id)??list[0];
 const tabs=<div className="s7 ma-tabs">{(['待确认','运行中'] as const).map(n=><button key={n} disabled={busy||sending} className={n===group?'on':''} aria-pressed={n===group} onClick={()=>{switchTab(n);hint('');panel(false)}}>{n} · {n==='待确认'?pending.length:running.length}</button>)}</div>
 const manage=(r:Row)=>{
  const resume=['已暂停','需要你处理'].includes(r.state)
  const position=r.paper?.qty!=null&&+r.paper.qty!==0
  const act=async(op:string)=>{
   if(active.current)return
   active.current=true;lock(true)
   try{await call({op,id:r.id,rev:r.rev});set((await call({op:'list'})).items)}
   catch{hint('未完成，请核对最新策略状态。')}
   finally{active.current=false;lock(false)}
  }
  return <div className="fx"><button className="b7" disabled={busy} onClick={()=>ask({title:(resume?'恢复':'暂停')+r.fields.symbol,message:resume?'核对行情后继续运行。':'暂停新开仓，已有持仓不变。',confirmText:resume?'恢复':'暂停',accept:()=>void act(resume?'resume':'pause')})}>{resume?'恢复':'暂停'}</button>
  <button className="b7 d" disabled={busy} onClick={()=>ask({title:'停止 '+r.fields.symbol+' '+show(r.kind),stop:position?'stop':undefined,spotPaper:r.fields.market==='spot',details:position?['持仓 '+r.paper.qty+' '+r.fields.symbol+'，预计盈亏 '+pnlText(r.paper.floating)]:[],message:position?'请选择如何处理模拟持仓。':'停止后不再检查信号。',danger:true,confirmText:'停止策略',accept:value=>void act(value==='close'?'flatten':'stop')})}>停止</button>
  <button className="b7 o" onClick={()=>visit?.(r.id)}>详情</button></div>
 }
 if(tab==='运行中'||group==='运行中'&&running.length)return <aside className="agr ma-cards" aria-label="运行中的策略">
  {tabs}{review&&<DecisionDialog choice={review} onClose={()=>ask(undefined)}/>}
  {!running.length&&<p className="tile c7">暂无运行中的策略</p>}
  {running.map(r=><section key={r.id} className="c7 tile"><div className="fx"><Code symbol={r.fields.symbol}/>
    <div className="co"><b className="b6 f16">{r.fields.symbol} {show(r.kind)}</b><span className="f13 su fx"><i className={'dot '+(r.state==='运行中'?'':'off')}/>{r.state}</span></div>
    {r.paper?.net!=null&&<b className={'b6 f18 rt '+(r.paper.net>=0?'up':'dn')}>{pnlText(r.paper.net)}</b>}</div>
    <PriceStrip levels={[['止损',r.paper?.stop],['现价',r.paper?.mark],['止盈',r.paper?.takeProfit]]}/>{manage(r)}
  </section>)}
  <button className="b7 o" onClick={()=>visit?.()}>查看全部策略</button>
  <p role="status">{error||note}</p>
 </aside>
 const card=cards[0]
 if(card&&!row){
  const key:SourceId=card.source==='futu'||card.source==='ht'||card.source==='ths'?card.source:'hyperliquid'
  const item=sources[key]
  const needs=key==='ths'?['A 股与指数报价、日线','选股、涨停与龙虎榜','财务数据与新闻']:item.ability.split('、')
  return <aside className="ma-cards" aria-label="待确认">
   <div className="s7 ma-tabs"><button aria-pressed="true">待确认 · {cards.length}</button><button aria-pressed="false" onClick={()=>switchTab('运行中')}>运行中 · {running.length}</button></div>
   <section className="v74-request"><header><Mark id={key}/><div><h3>{card.connected?card.name+'已连接':'连接'+card.name}</h3><small>{item.ability}</small></div></header>
   {card.connected?<><p>请在原对话发送以下内容。</p><p>{card.name}已连接，请继续</p><button onClick={()=>void navigator.clipboard.writeText(card.name+'已连接，请继续').then(()=>hint('已复制，请在原会话发送'),()=>hint('请手动复制'))}>复制继续提问的内容</button></>:<>
   <div className="k7"><small>连接后，Agent 可以查询</small>{needs.map(v=><p key={v}>✓　{v}</p>)}</div>
   <dl><div><dt>需要</dt><dd>{card.name} {item.fields.join('、')||'OpenD 已登录'}</dd></div><div><dt>权限</dt><dd>只做查询，不能交易</dd></div><div><dt>保存位置</dt><dd>{key==='futu'?'本机连接设置':'本机钥匙串'}</dd></div></dl>
   <small>只在 Mac 的系统安全窗口填写，连接后在原对话继续。</small></>}
   <footer><button className="v74-text" onClick={()=>void call({op:'dismissCard',id:card.id}).then(()=>showCards(cards.slice(1)),()=>hint('请重试'))}>{card.connected?'关闭':'暂不连接'}</button>
   {!card.connected&&<button className="tc-primary" onClick={()=>go?.(card.source)}>{item.mode}</button>}</footer>{note}</section></aside>
 }
 if(!row&&!error&&rows.length)return <aside className="ma-cards">{tabs}<section>暂无{group}的卡片</section></aside>
 if(!row&&!error)return null;
 if(!row)return <aside className="ma-cards" role="status">{error}</aside>;
 const {fields:f,preview:p}=row;
 const doAction=async(op:string,next?:string)=>{
   if(active.current)return;
   active.current=true;lock(true);hint('');delay(false);denyStart('');begin(op==='confirm'?row.id:'');
   const timer=setTimeout(()=>delay(true),10000);
   try{
     if(op==='confirm'){
       // Only the local preflight can be cancelled. A dispatched order must be reconciled.
       const gate=new AbortController()
       awaiting.current=gate;mayStop(true)
       try{
         const result=await Promise.race([call({op:'list'}),new Promise<null>(resolve=>
           gate.signal.addEventListener('abort',()=>resolve(null),{once:true}))])
         if(!result||gate.signal.aborted){hint('已停止启动，未发送确认。');return}
         const match=result.items.find((item:Row)=>item.id===row.id)
         if(!match||match.rev!==row.rev||match.state!==row.state){set(result.items);hint('草稿已变化，请重新核对。');return}
       }finally{mayStop(false);awaiting.current=null}
     }
     let r=await call({op,id:row.id,rev:row.rev});
     if(next){const updated=(await call({op:'list'})).items.find((v:Row)=>v.id===row.id)
       if(updated?.rev!==row.rev+1)throw Error('草稿已经变化，请重新核对市场。')
       r=await call({op:next,id:row.id,rev:updated.rev})}
     if(r.recheck){compare(row.preview);explainRequote(row.id)}
     else explainRequote('')
     hint(r.recheck?'价格或时间发生变化，请核对新版本再确认。':r.duplicate?'已在另一个窗口确认':r.next);
     set((await call({op:'list'})).items);
   }catch(e){
      if(op==='confirm')denyStart(row.id+'@'+row.rev)
      hint(e instanceof Error?e.message:typeof e==='string'?e:'操作未完成，请重新查看状态')
   }
   finally{clearTimeout(timer);active.current=false;lock(false);begin('')}
 };
 const waiting=['待确认','行情中断','缺少信息'].includes(row.state);
 if(row.kind==='fund'||row.executionPlatform==='futu'&&waiting&&row.state!=='缺少信息'){
  const fund=row.kind==='fund',buy=f.action==='申购'
  const qty=p?.quantity,stop=f.stopLossPrice
  const curr=fund?'CNY':p?.currency
  const estimate=!fund&&f.limitPrice&&qty&&stop&&Number(f.limitPrice)>Number(stop)&&Number(qty)>0
   ?displayMoney((Number(f.limitPrice)-Number(stop))*Number(qty)):null
  return <aside className="ma-cards agr" aria-label={fund?'基金确认卡':'富途确认卡'}>
    {tabs}
    {pending.length>1&&<select aria-label="选择待确认草稿" disabled={busy} value={row.id} onChange={e=>{choose(e.target.value);hint('')}}>{pending.map(r=><option key={r.id} value={r.id}>{r.fields.action} {r.fields.symbol}</option>)}</select>}
    <div className="s7 channel"><button disabled>模拟盘</button><button className={fund?'':'on'} disabled>平台模拟</button><button disabled>实盘</button></div>
    <section className="cf c7">
     <div className="cfh"><Mark id={fund?'fund':'futu'}/><div className="co"><h3 className="f18 b6">{fund?f.action+' '+f.symbol:f.symbol+' '+show(f.action??row.kind)}</h3>
      <span className="f13 su">{fund?'同花顺基金，场外基金':f.market==='us_stock'?'富途，美股':'富途，港股'} · 未提交</span></div></div>
     <div className="cfb">
      {fund?<Risk left={buy?'申购金额':'赎回份额'} right={buy?'币种':'单位'} a={buy?displayMoney(f.amount):show(f.amount)} b={buy?'CNY':f.unit} levels={[]}/>:
       <Risk left="止损时估算" right={'本金 · '+(curr??'待核对')} a={estimate?'−'+estimate:null} b={p?.amount!=null?displayMoney(p.amount):null} loss levels={[['止损',stop],['限价',f.limitPrice],['现价',p?.mark]]}/>}
      {fund?<><dl><Field label="基金" origin="你设定">{f.symbol}</Field></dl>
       <p className="nt w">基金没有模拟账户。{buy?'起购金额、风险等级和协议尚未核对。':'可赎回份额与持有期尚未核对。'}费率与确认日期以平台为准。</p></>:
       <><dl><Field label="下单平台">富途</Field>{qty!=null&&<Field label="数量">{qty} 股</Field>}
        {f.limitPrice!=null&&<Field label="限价" origin={row.sources?.limitPrice}>{displayMoney(f.limitPrice)} {curr}</Field>}
        <Field label="止损" origin={row.sources?.stopLossPrice}>{stop}</Field>
        {f.stopLossPct!=null&&<Field label="止损比例" origin={row.sources?.stopLossPct}>{f.stopLossPct}%</Field>}</dl>
        <p className="nt w">富途模拟交易未开通。隔夜跳空可能使亏损超过估算，估算未计费用。</p></>}
      <p className="nt" role="status">实盘 · 完成代码复查后开放</p>
      {note&&<p role="status">{note}</p>}
     </div>
     <footer className="cff">
      <button className="b7 g" aria-label="放弃草稿" disabled={busy} onClick={()=>doAction('discard')}>放弃</button>
      <button className="b7" disabled={busy} onClick={()=>{edit?.();hint(fund?'请放弃原草稿后重新说明基金和金额。':'请在对话中说明要修改的数量或限价。')}}>修改</button>
      <button className="b7 p" disabled>{fund?buy?'同意协议并申购':'确认赎回':'确认下单'}</button>
     </footer>
    </section>
   </aside>
 }
 const kind=f.kind&&f.kind!=='single'?f.kind:row.kind
 const alert=kind==='alert'||f.action==='alert'
 const crypto=['spot','perp'].includes(f.market)
 const allowPlatform=!!trade&&waiting&&crypto&&(row.kind==='order'&&['single','twap','trailing'].includes(f.kind)||['recurring','grid','dca'].includes(row.kind)||row.kind==='rule'&&f.action==='open')&&(!row.executionPlatform||['binance','okx','hyperliquid'].includes(row.executionPlatform))
 const demo=allowPlatform&&(ticket&&ticket.id===row.id?ticket.demo:!!row.executionPlatform)
 const modify=()=>{edit?.();hint('在原对话说“把'+(alert?'提醒条件':'金额或止损')+'改成…”再核对。')}
 const discard=()=>void doAction('discard')
 const inProgress=starting===row.id
 const changes=why===row.id
 const changing=!!row.replaces
 const blocked=cannot===row.id+'@'+row.rev
 const missing=row.state==='缺少信息'
 const priceAlert=alert&&f.metric==='price'
 const title=row.replaces?'修改 '+f.symbol+' '+show(kind):priceAlert?[f.symbol,f.compare==='below'?'跌至':'涨至',show(f.value)].join(' '):[f.symbol,show(kind)].join(' ')
 const detail=[priceAlert?'盯盘提醒':null,show(f.market),f.direction?show(f.direction):null,f.leverage?f.leverage+' 倍':null,'第 '+row.rev+' 版'].filter(Boolean).join('，')
 const mark=p?.mark, stop=p?.stopPrice??f.lowerStop??f.stopLossPrice??f.upperStop
 const src=f.source??p?.source??'hyperliquid'
 const label=(exchange:string,market:string)=>(exchange==='binance'?'币安':'Hyperliquid ')+show(market)
 const switchMarket=(exchange:string,market:string)=>{
  panel(false)
  if(src!==exchange)void doAction('toggleSource',market!==f.market?'switch':undefined)
  else if(market!==f.market)void doAction('switch')
 }
 const blocks:Record<string,[string,string,unknown,unknown]>={
  grid:['最坏亏损','本金',p?.worst,p?.capital],
  dca:[f.market==='spot'?'最坏亏损，Mac 离线':'最坏亏损','本金上限',p?.worst,p?.capital],
  alert:priceAlert?['触发价','距现价',f.value,Number(mark)>0&&f.value!=null?(Math.abs(f.value/mark-1)*100).toFixed(2)+'%':null]:[names[f.metric]??'当前值','触发条件',mark,show(f.compare)+' '+show(f.value)],
  twap:['最坏亏损','总金额',p?.worst,f.amount],
  recurring:['最坏亏损','总投入',p?.worst,p?.capital],
  trailing:['当前止损价','回撤',stop,f.trailPct?f.trailPct+'%':f.trailDiff],
  order:['最坏亏损','本金',p?.worst,p?.capital],
  rule:p?.worst!=null?['最坏亏损','最多投入',p.worst,p.capital]:['满足条件后','条件数',show(f.action),f.conditions?.length]
 }
 const age=p?.time?Math.floor((Date.now()-Date.parse(p.time))/1000):NaN
 const [left,right,a,b]=blocks[kind]??blocks.order
 const loss=left.startsWith('最坏亏损')
 const params:Record<string,string[]>={grid:['lower','upper','grids','spacing','lowerStop','upperStop'],alert:['metric','compare','value','window','repeat','expiresAt'],recurring:['amount','every','weekday','monthDay','time','times','maxPrice'],twap:['durationMinutes','times','orderType','limitPrice'],dca:['firstAmount','addAmount','stepPct','maxAdds','takeProfitPct'],trailing:['activationPrice','trailPct','trailDiff','closePct'],rule:['conditions','join','action','amount'],order:['action','orderType','limitPrice','amount']}
 const keys=[...new Set([...(params[kind]??[]),...Object.keys(f).filter(k=>!['kind','symbol','source','market','direction','leverage','regularHoursOnly','amountType'].includes(k))])]
 const notes=row.warnings??[]
 const todo:string[]=[...new Set<string>(row.missing?.length?row.missing:Object.keys(f).filter(k=>f[k]==null))]
 const provided=keys.filter(k=>f[k]!=null&&!todo.includes(k))
 const badge=(k:string)=>k==='stop'?'止损':k==='trail'?'回撤':names[k]??k
 const periods=Number(f.times)
 const schedule=['twap','recurring'].includes(kind)&&periods>0
 const prior=row.replaces?rows.find(r=>r.id===row.replaces):null
 const delta=prior?.preview?.worst!=null&&p?.worst!=null?Number(p.worst)-Number(prior.preview.worst):null
 const moved=provided.filter(k=>!prior?.fields||JSON.stringify(f[k])!==JSON.stringify(prior.fields[k]))
 const visibleKeys=changing&&moved.length?moved:provided
 const riskBefore=prior?.preview?.worst
 const valueText=(k:string,value:unknown)=>show(value)+(k.endsWith('Pct')?'%':'')
 const diff=why===row.id&&previous?.mark&&mark?Math.abs(Number(mark)/Number(previous.mark)-1)*100:0
 return <aside className="ma-cards agr" aria-label="策略卡片">
  {tabs}
  {pending.length>1&&<select disabled={busy||sending} aria-label="选择待确认草稿" value={row.id} onChange={e=>{choose(e.target.value);panel(false);hint('')}}>{pending.map(v=><option key={v.id} value={v.id}>{v.fields.symbol} · {show(v.kind)}</option>)}</select>}
  {allowPlatform&&!missing&&<div className="s7 channel"><button aria-pressed={!demo} className={!demo?'on':''} disabled={busy||sending} onClick={()=>setTicket({id:row.id,demo:false})}>模拟盘</button>
   <button aria-pressed={demo} className={demo?'on':''} disabled={busy||sending} onClick={()=>setTicket({id:row.id,demo:true})}>平台模拟</button>
   <button disabled title="完成代码复查后开放">实盘</button></div>}
   {missing?<section className="c7 cf">
     <div className="cfh"><Code symbol={f.symbol}/><div className="co"><h2 className="f18 b6">{title}</h2><span className="f13 su">草稿，{detail}</span></div><span className="t7 g">模拟盘</span></div>
     <div className="cfb"><div className="sb f13"><b>已完成 {provided.length} / {provided.length+todo.length}</b><span>还需 {todo.length||'补充'} 项</span></div>
     <progress className="missing74" max={provided.length+todo.length||1} value={provided.length}/>
     <dl>{todo.map(k=><Field key={k} label={badge(k)}><span className="t7 a">待补充</span></Field>)}
     {provided.map(k=><Field key={k} label={badge(k)} origin={row.sources?.[k]}>{show(f[k])}{/Pct$/.test(k)?'%':''}</Field>)}</dl>
     <p className="nt">在对话中补充即可。{row.next}</p>{note&&<p role="status">{note}</p>}</div>
     <footer className="cff"><button className="b7 g" onClick={discard} disabled={busy}>放弃</button><button className="b7 p" onClick={modify}>还需补充 {todo.length||''} 项</button></footer>
   </section>:demo&&trade?<><PlatformOrder onSending={submitting} leverage={f.leverage} symbol={f.symbol} working={busy} discard={discard} edit={modify}
    limit={f.orderType==='limit'} detail={kind==='order'?[f.orderType==='limit'?'限价':'市价',show(f.action)].join(''):show(kind)}
    stopHint={f.market==='perp'&&f.kind!=='trailing'&&!f.lowerStop&&!f.upperStop&&!f.stopLossPrice&&!f.stopLossPct?'required':f.market==='perp'&&(row.sources?.stopLossPrice==='AI 建议'||row.sources?.stopLossPct==='AI 建议')?'suggested':undefined}
    requested={row.executionPlatform} source={f.source} spot={f.market==='spot'} client={trade} draft={row.id} rev={row.rev} key={row.id+row.rev}/>
    {(note||error)&&<p role="status">{error||note}</p>}</>:
   <Ticket symbol={f.symbol} title={title} detail={detail} badge="模拟盘" discard={inProgress?undefined:discard} edit={inProgress||changing?undefined:modify} busy={busy} disabled={blocked} cancelText={changing?'取消':'放弃'}
    cancelStart={inProgress&&stoppable?()=>awaiting.current?.abort():undefined} action={blocked?'不能启动':busy?delayed?'正在核对结果':'启动中…':row.state==='行情中断'?'刷新预估':kind==='alert'?'确认盯盘':row.replaces?'确认修改':p?.capital!=null?'确认启动':'确认记录'}
    accept={()=>void doAction(row.state==='行情中断'?'reprice':'confirm')}>
    {inProgress?<><ol className="pg7">
      <li className="ok"><i/>已收到确认<span>完成</span></li>
      <li className={stoppable?'go':'ok'}><i/>正在重新核对策略版本<span>{stoppable?'启动中':'完成'}</span></li>
      <li className={stoppable?'':'go'}><i/>核对行情、限额和余额</li>
      <li><i/>核对启动结果</li>
     </ol><p className="nt">{delayed?'正在核对结果，勿重复提交。':stoppable?'提交前可停止启动。':'确认已发出，超过 10 秒后进入结果核对，无需重复点击。'}</p></>:<>
    {changes&&<><p className="nt w">价格变动{diff>0&&Number.isFinite(diff)?' '+diff.toFixed(2)+'%':''}，已更新预估。请核对标黄的变化项。</p><dl>
     {mark!=null&&<div className="kv7 ch"><dt>现价</dt><dd><del>{previous?.mark}</del>　{mark}</dd></div>}
     {p?.buyCount!=null&&previous?.buyCount!=null&&<div className="kv7 ch"><dt>初始挂单</dt><dd><del>{previous.buyCount} 买 {previous.sellCount} 卖</del>　{p.buyCount} 买 {p.sellCount} 卖</dd></div>}
     {p?.worst!=null&&previous?.worst!=null&&<div className="kv7 ch"><dt>预计亏损</dt><dd><del>{displayMoney(previous.worst)}</del>　{displayMoney(p.worst)}</dd></div>}
    </dl></>}
    {blocked&&<div role="alert" className="nt r">不能启动 · {note||'请核对当前策略和行情。'}
       <button className="b7" disabled={busy} onClick={()=>void doAction('reprice')}>刷新预估</button></div>}

    {row.state==='行情中断'?<p className="nt r">不能启动 · {row.next} 请刷新预估，核对价格后再确认。</p>:changes||blocked?null:
     <Risk left={left} right={changing&&riskBefore!=null?'原为':right} loss={loss} a={a==null?null:loss?'−'+displayMoney(a):show(a)} b={changing&&riskBefore!=null?'−'+displayMoney(riskBefore):b==null?null:show(b)} levels={schedule?[]:alert?[['现价',mark],['触发',f.metric==='price'?f.value:null]]:[['止损',stop],['现价',mark],[f.upper?'上限':'止盈',f.upper??p?.takeProfit]]}>
       {schedule?<Schedule times={periods} start={kind==='twap'?'立即开始':f.time} end={kind==='twap'?f.durationMinutes+' 分钟后':show(f.every)}/>:
        kind==='grid'&&p?.buyCount!=null&&p?.sellCount!=null?<Ladder low={f.lowerStop??f.lower} high={f.upperStop??f.upper} buys={p.buyCount} sells={p.sellCount}/>:
        kind==='rule'&&f.conditions?.length?<div className="logic74">{f.conditions.map((c:unknown,i:number)=><p key={i}>{i===0?'当':f.join==='or'?'或':'且'}　{show(c)}</p>)}</div>:null}
     </Risk>}

    {(note||error)&&!changes&&!blocked&&<p role="status" className="nt w">{error||note}</p>}
    {crypto&&!row.replaces&&!changes?<div className="so7"><button className="sq7" aria-expanded={sourcePanel} disabled={busy} onClick={()=>panel(!sourcePanel)}>
      <Mark id={src==='binance'?'binance':'hyperliquid'}/><span className="co"><span className="su f12">行情来源</span><b>{label(src,f.market)}</b></span><span className="t7" style={{marginLeft:'auto'}}>{row.sources?.source==='用户原话'?'你设定':'默认'}</span>⌄</button>
     {sourcePanel&&<div className="sm7 c7" ref={picker}><div className="sourceScroll74">{['perp','spot'].map(m=><React.Fragment key={m}><b className="f12 su">{show(m)}</b>
       {['hyperliquid','binance'].map(e=><button key={e} className={m===f.market&&e===src?'on':''} disabled={busy||e==='binance'&&!available} onClick={()=>switchMarket(e,m)}>
        <Mark id={e==='binance'?'binance':'hyperliquid'} small/><span className="co"><b>{label(e,m)}</b><span className="su f12">{alert?'盯盘提醒':'模拟成交'}{e==='binance'&&!available?' · 暂不可用':''}</span></span>
        {m===f.market&&e===src&&mark&&<span className="rt f13" style={{marginLeft:'auto'}}>{show(mark)}{Number.isFinite(age)&&age>=0&&<small className="su f12">{age} 秒前</small>}</span>}
       </button>)}</React.Fragment>)}</div>
       <p className="su f12">启动后不能更换来源，需停止后重新创建。</p></div>}
    </div>:changing?null:<Field label="行情来源">{show(src)}</Field>}
   {f.source==='binance'&&p?.kind==='stock'&&f.market==='perp'&&<p>合约价，不是股价</p>}
   {f.source==='binance'&&<div className="ma-param ma-market-alert">
    <strong>{'币安 · '+(!p?.kind?'品种待核对':f.market==='spot'?(p?.kind==='stock'?'股票代币':'现货'):p?.kind==='stock'?({us:'美股',hk:'港股',cn:'A 股',tw:'台股',kr:'韩股'} as Row)[p.region]?.concat('合约')??'股票合约':p?.kind==='fx'?'外汇合约':p?.kind==='commodity'?'商品合约':'永续合约')}</strong>
    {['stock','fx','commodity'].includes(p?.kind)&&<>
      {p.session&&!error&&<small>{p.session==='regular'?'正常开盘':'当前非正常交易时段'}</small>}
      <label><input type="checkbox" disabled={!waiting||busy} checked={!!f.regularHoursOnly} onChange={()=>void doAction('toggleHours')}/><span>只在开盘时提醒</span></label>
    </>}
   </div>}
   {f.source==='binance'&&<MarketNotice key={JSON.stringify([row.id,f.symbol,f.market])} row={row} busy={busy} error={error}/>}

     {f.market==='spot'&&!alert&&<p className="nt r">{stop!=null?'现货止损依赖本机运行。关闭软件、断网或 Mac 睡眠期间无法执行。':'没有止损，最多损失全部本金。'}</p>}
    <dl>{visibleKeys.filter(k=>!['conditions','join'].includes(k)||kind!=='rule').map(k=><Field key={k} label={badge(k)} origin={row.sources?.[k]}>{prior?.fields?.[k]!=null&&prior.fields[k]!==f[k]&&<del>{valueText(k,prior.fields[k])}</del>}{f[k]==='market'?'市价':valueText(k,f[k])}</Field>)}
     {p?.netPct&&<Field label="每格净收益">{p.netPct.join(' – ')}%</Field>}
     {([['最大仓位',p?.notional],['在线时止损',p?.onlineLoss],['预估强平价',p?.liquidation],['止损参考价',p?.stopPrice],['止损基准',p?.stopBasis],['预计单数',p?.slices],['每单 '+quoteUnit(f),p?.sliceAmount],['间隔（秒）',p?.intervalSeconds],['月资金费 '+quoteUnit(f),p?.monthlyFunding],['每小时资金费',p?.ratePct!=null?p.ratePct+'%':null]]).map(([k,v])=>v!=null&&<Field key={k} label={k}>{show(v)}</Field>)}
    </dl>
    {changing&&<>
     {delta!=null&&delta>0&&<p className="nt w">修改后，预计最坏亏损增加 {displayMoney(delta)} {quoteUnit(f)}。</p>}
     <p className="nt">修改运行中的策略。确认前原策略继续运行，请核对调整后的参数。</p>
    </>}
    {notes.map((w:string)=><p className="nt w" key={w}>{w}</p>)}
    {notes.some((w:string)=>w.includes('条件已经满足'))&&<button className="b7 o" disabled={busy} onClick={()=>doAction('notifyNow')}>现在就提醒</button>}
    <p className="nt">{alert?'只提醒，不下单。需保持 MoneyAgent 运行。':'仅模拟 · '+quoteUnit(f)+' 计价。含手续费，滑点按 0.5% 估算，实际损失可能更高。'}</p>
   </>}
   </Ticket>}
 </aside>;
}

function useInbox(call:StrategyControl){
 const [info,set]=useState<Row>({items:[],events:[]});
 useEffect(()=>{
  let busy=false,closed=false;
  const update=async()=>{
   if(closed||busy)return;
   busy=true;
   try{const data=await call({op:'events'});if(!closed)set(data)}
   catch{if(!closed)set({...info,offline:true})}finally{busy=false}
  };
  void update();
  const t=setInterval(update,2200);return()=>{closed=true;clearInterval(t)};
 },[call]);
 return info;
}
export function Notify({call,go,open,toggle,settings}:{settings?:boolean;call:StrategyControl,go:(id:string)=>void,open:boolean,toggle:(v:boolean)=>void}){
 const {events,items,offline}=useInbox(call);
 const [sources,select]=useState(false);
 const warnings=items.filter((v:Row)=>v.paper?.lost||v.autoPause);
 const unread=events.filter((e:Row)=>!e.seen).length;
 const grouped=new Map<string,Row>();
 for(const e of events){
   const key=e.id+'|'+(e.msg.includes('条件已满足')?'hit':e.msg);
   const x=grouped.get(key);
   if(!x)grouped.set(key,{...e});else x.count+=e.count;
 }
 const list=Array.from(grouped.values());
 const choose=(s:boolean)=>{select(s);toggle(!open||s!==sources)}
 useEffect(()=>{if(!open)return;const escape=(e:KeyboardEvent)=>{if(e.key==='Escape')toggle(false)};
 document.addEventListener('keydown',escape);return()=>document.removeEventListener('keydown',escape)},[open,toggle]);
 return <div className="v73-actions">
 {!settings&&<button className="fd7" onClick={()=>choose(true)}><i className={'dot '+(offline||warnings.length===items.length&&items.length?'bad':warnings.length?'warn':items.length?'':'off')}/>{offline||warnings.length===items.length&&items.length?'行情中断':warnings.length?'行情 '+(items.length-warnings.length)+' / '+items.length+' 正常':items.length?'行情正常':'暂无订阅'}</button>}
 <button className="bl7 v73-bell" aria-label={'通知，未读 '+unread} aria-expanded={open&&!sources} onClick={()=>choose(false)}>
 <svg width="21" height="21" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M11 4a4.500 4.500 0 0 0-4.500 4.500c0 4-1.700 5.200-1.700 5.200h12.400s-1.700-1.200-1.700-5.200A4.500 4.500 0 0 0 11 4zM9.400 16.500a1.700 1.700 0 0 0 3.200 0"></path></svg>
 {!!unread&&<i>{unread>99?'99+':unread}</i>}</button>
 {open&&<><button aria-label="关闭面板" className="v73-mask" onClick={()=>toggle(false)}/><aside className="v73-notes" aria-label={sources?'行情状态':'通知'}>
 <header><h2>{sources?'行情状态':'通知'}</h2>{!sources&&<button disabled={!unread} onClick={()=>void call({op:'seen'})}>全部标为已读</button>}</header>
 {sources?(items.filter((x:Row)=>x.state==='运行中').length?items.filter((x:Row)=>x.state==='运行中').map((v:Row)=>{
 const at=v.observation?.last??v.paper?.last;
 return <p key={v.id}>{show(v.fields.source??v.preview?.source)} · {v.fields.symbol}<br/>{at&&!v.paper?.lost?new Date(at).toLocaleTimeString('zh-CN')+' · 距更新 '+Math.max(0,Math.round((Date.now()-at)/1000))+' 秒':'暂无新鲜报价'}</p>}):<p>创建策略或提醒后，在这里查看各来源的更新。</p>):
 list.length?list.map(e=><button key={e.n} onClick={()=>{toggle(false);go(e.id)}}><strong>{items.find((r:Row)=>r.id===e.id)?.fields.symbol??'盯盘'} · {e.seen?'提醒':'新提醒'}</strong><span>{e.msg}</span><small>{e.count>1?'已触发 '+e.count+' 次，最近 ':''}{new Date(e.stamp).toLocaleString('zh-CN')} · {e.msg.includes('下单')?'':'仅通知，未下单'}</small></button>):<p>暂无通知。提醒触发和行情异常会显示在这里。</p>}
 </aside></>}
 </div>
}
function StopReview({title,cancel,children}:{title:string,cancel:()=>void,children:React.ReactNode}){
 const dialog=useRef<HTMLDialogElement>(null);
 useEffect(()=>{const node=dialog.current!;node.showModal();return ()=>node.close()},[]);
 return <dialog ref={dialog} aria-label={title} className="ma-stop" onCancel={e=>{e.preventDefault();cancel()}}>
  <h2>{title}</h2>{children}
 </dialog>
}
export function Scale15({row:r}:{row:Row}){
 const f=r.fields,p=r.paper,price=p?p.lost?null:p.mark:r.observation?.price
 if(!p&&r.state==='已结束')return <span className="v7-row-price">
  {r.lastTrigger?<><small>触发于 {new Date(r.lastTrigger).toLocaleString('zh-CN')}</small>
   {r.lastTriggerPrice&&<strong>触发时价格 {r.lastTriggerPrice}</strong>}</>:<small>已结束 · 无触发记录</small>}</span>
 const target=(!p&&f.metric==='price')?f.value:null
 const levels:[string,unknown][]=[['当前',price],['触发',target],['止损',p?.stop??f.lowerStop],['止盈',p?.takeProfit],['下限',f.lower],['上限',f.upper]]
 for(const v of p?.levels??[])levels.push(['委托',v.price])
 const marks=positions(levels)
 const gap=Number(price)>0&&target!=null&&Number.isFinite(+target)?Math.abs(100*(target/price-1)):null
 return <><span className="v7-row-price"><small>{show(f.source??r.preview?.source)} · {show(f.market)}</small><strong>{price!=null?displayNumber(price,'price',r.preview?.tick??r.preview?.tickSize):'暂无报价'}</strong></span>
 <span className="scale15" role="img" aria-label={marks.map(m=>m.label+show(m.n)).join('，')||'暂无价格刻度'}>{marks.map((m,i)=><i key={i} data-role={m.label} style={{left:m.left+'%'}}/>)}</span>
 <span className="v7-row-price">{p?<><small>盈亏 · {quoteUnit(f)}</small><strong className={Number(p.net)>=0?'v74-gain':'v74-loss'}>{pnlText(p.net)}</strong></>:gap!=null?'还差 '+Number(gap.toPrecision(3))+'%':f.metric==='price'?'待报价':show(f.metric)}</span></>
}
export function WatchPanel({page,call,go,summary,focusId}:{focusId?:string,page:string,call:StrategyControl,go:()=>void,summary?:React.ReactNode}){
 const {items,events,offline}=useInbox(call);
 const [action,decide]=useState<Decision>()
 const [eventId,selectEvent]=useState<number>();
 const event=events.find((e:Row)=>e.n===eventId)??events[0]
 const [details,expand]=useState('');
 const [market,marketPick]=useState('全部');
 const [filter,set]=useState('交易策略'),[error,report]=useState(''),[id,pick]=useState(''),[ask,setReview]=useState('');
 const act=async(op:string,d?:Row)=>{
  try{await call(d?{op,id:d.id,rev:d.rev}:{op});report('');setReview('')}catch{report('无法完成，请检查当前状态后重试')}
 };
 const target=items.find((v:Row)=>v.id===focusId)
 useEffect(()=>{if(target){set(target.state==='已结束'?'已结束':target.paper?'交易策略':'盯盘提醒');marketPick('全部');pick(target.id)}},[target?.id,focusId])
 const rows=items.filter((v:Row)=>{
   const sec=v.fields.market.endsWith('_stock')||v.fields.source==='binance'&&v.preview?.kind!=='crypto';
   return (market==='全部'||market===(sec?'证券':'加密')) && (filter==='已结束'?v.state==='已结束':v.state!=='已结束'&&(filter==='交易策略')===!!v.paper)
 }).sort((a:Row,b:Row)=>Number(b.state==='运行中')-Number(a.state==='运行中')),d=rows.find((v:Row)=>v.id===id)??rows[0];
 const closed=rows.filter((r:Row)=>r.paper&&!r.testData)
 const days=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'long',day:'numeric'})
 const current=items.find((r:Row)=>r.id===event?.id)
 const date=(at:number)=>new Date(at).toLocaleString('zh-CN',{hour12:false});
 if(offline)return <p role="alert">服务暂时不可用，正在尝试重新连接。</p>;
 return <section className="ma-watch">
  {page==='strategies'&&filter==='交易策略'&&details!==d?.id&&summary}
  {error&&<p role="alert">{error}</p>}
  {page==='events'?<>
   <header><h2>事件</h2><button onClick={()=>act('seen')}>全部标为已读</button></header>
   {!events.length&&<div className="tc-empty"><strong>还没有事件</strong><p>盯盘触发和数据中断时，记录会出现在这里。</p><button onClick={go}>去聊天设置提醒</button></div>}
   {event&&<div className="ma-list events15"><div><Hours data={events}/>
   {events.map((e:Row,i:number)=><React.Fragment key={e.n}>
   {(!i||days.format(events[i-1].stamp)!==days.format(e.stamp))&&<h4>{days.format(e.stamp)}</h4>}
   <button className="entry15" aria-pressed={event===e} onClick={()=>selectEvent(e.n)}><time>{new Date(e.stamp).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false})}</time><span>{!e.seen&&'● '}{e.msg}{e.count>1&&' · '+e.count+' 次'}</span></button>
   </React.Fragment>)}</div>
   <section><h3>{current?.fields.symbol??'本机记录'} · 事件说明</h3><time>{date(event.stamp)}</time>
    <h4>发生了什么</h4><p>{event.msg}</p>
    <h4>系统怎么处理</h4><p>已记入通知{event.count>1?'，合并 '+event.count+' 次':''}。{current&&'当前状态为'+current.state+'。'}</p>
    <h4>是否需要处理</h4><p>{current?.autoPause||current?.paper?.lost||/失败|异常|中断|暂停|过期/.test(event.msg)?'请核对行情和策略状态，再决定是否恢复。':'请查看本条记录。单纯的盯盘通知不会下单。'}</p>
   </section></div>}
  </>:<>
   <header><div className="tc-segments">{['交易策略','盯盘提醒','已结束'].map(x=><button key={x} aria-label={x} aria-pressed={x===filter} onClick={()=>{set(x);setReview('');expand('');pick('')}}>{x} <small>{items.filter((r:Row)=>x==='已结束'?r.state==='已结束':r.state!=='已结束'&&(x==='交易策略')===!!r.paper).length}</small></button>)}</div>
   <select aria-label="按市场筛选" value={market} onChange={e=>marketPick(e.target.value)}><option value="全部">全部市场</option><option>加密</option><option>证券</option></select>
   <button className="tc-primary" onClick={go}>{filter==='交易策略'?'新建策略':'新建提醒'}</button></header>
   {!d?<div className="tc-empty"><strong>没有符合条件的策略</strong><p>在聊天里说出想盯的标的和触发条件，再到卡片上确认。</p><button onClick={go}>前往 Agent</button></div>:
   <div className={details===d.id?'ma-list ma-expanded':'ma-list'}><div>{rows.map((r:Row)=><button key={r.id} className="entry15" aria-pressed={r.id===d.id} onClick={()=>{pick(r.id);setReview('')}}><span className="cb7" aria-hidden="true">{r.fields.symbol}</span>
    <span className="v7-name"><strong>{r.fields.symbol} · {show(r.kind)}</strong><small>{r.testData?'测试数据':r.state}{!r.paper&&' · '+show(r.fields.compare)+' '+show(r.fields.value)}</small></span>
    <Scale15 row={r}/></button>)}</div>
    <section className="v7-detail">{filter==='已结束'&&<div className="k7 closed15">已结束策略合计 · USDC<strong>{pnlText(closed.reduce((n:number,r:Row)=>n+Number(r.paper.net??0),0))}</strong><small>盈利 {closed.filter((r:Row)=>Number(r.paper.net)>0).length} · 亏损 {closed.filter((r:Row)=>Number(r.paper.net)<0).length} · 不含测试数据</small></div>}<header><h2>{d.fields.symbol} · {show(d.kind)}</h2>
     <button onClick={()=>expand(details===d.id?'':d.id)}>{details===d.id?'返回策略':'查看详情'}</button></header>
     <div className="v74-price"><Mark small id={d.fields.source==='binance'?'binance':d.fields.source==='futu'?'futu':d.fields.source==='ths'?'ths':'hyperliquid'}/><div><b>{show(d.fields.source??d.preview?.source)}</b><small>{d.testData?'测试数据':d.state}</small></div>{d.paper&&<strong>{displayNumber(d.paper.mark,'price',d.preview?.tick??d.preview?.tickSize)} {quoteUnit(d.fields)}</strong>}</div><p>{d.fields.metric==='price'&&!d.paper?show(d.fields.metric)+show(d.fields.compare)+Number(d.fields.value).toLocaleString('zh-CN',{maximumFractionDigits:16})+' 时通知，'+(d.fields.repeat?'再次满足时提醒':'仅提醒一次')+'，不下单':d.next}</p>
     {d.paper&&<><Sketch row={d}/><Breakdown paper={d.paper} unit={quoteUnit(d.fields)}/></>}
     {d.kind==='recurring'&&d.fields.times&&<><p>计划进度（含跳过） {d.paper?.index??0} / {d.fields.times}</p><Meter value={percent(d.paper?.index??0,d.fields.times)} label="定投计划进度"/></>}
     {!d.paper&&d.fields.metric==='price'&&(d.observation?<Lines tick={d.preview?.tick??d.preview?.tickSize} data={[['现价',d.observation.price],['触发价',d.fields.value]]}/>:<p>当前无新鲜行情，暂不计算距离。</p>)}
     {details===d.id&&(d.paper||d.fields.metric!=='price')&&<dl>{Object.entries(d.fields).map(([k,v])=><div key={k}><dt>{names[k]??k}</dt><dd>{show(v)}</dd></div>)}</dl>}
     {d.fields.market==='cn_stock'&&<p>非实时 · 快照为查询时间，未核实成交延迟</p>}
     {details===d.id&&<p>启动时间 {date(d.created)} · 有效至 {d.until?date(d.until):'长期'}</p>}
     {details===d.id&&d.paper&&<><strong>模拟盘 · {d.id.slice(0,8)}</strong>
     <dl>{[['持仓',d.paper.qty],['均价',d.paper.avg],['最近标记价',d.paper.mark],['模拟挂单',d.paper.orderCount],['已实现',d.paper.realized],['浮动盈亏',d.paper.floating],['手续费',d.paper.fees],['资金费',d.paper.funding],['合计',d.paper.net],['保护止损',d.paper.stop??'无']].map(([k,v])=>{
       const signed=['已实现','浮动盈亏','资金费','合计'].includes(k)
       const price=['均价','最近标记价','保护止损'].includes(k)
       return <div key={k}><dt>{k}</dt><dd className={signed&&v!=null?(Number(v)>=0?'v74-gain':'v74-loss'):undefined}>
        {signed?pnlText(v):price&&v!=='无'?displayNumber(v,'price',d.preview?.tick??d.preview?.tickSize):show(v)}
       </dd></div>
     })}</dl>
     {!d.testData&&Number(d.paper.qty)!==0&&<button onClick={()=>setReview('flatten-'+d.id)}>停止并模拟平仓</button>}
     </>}
     {d.lastTrigger&&<p>上次触发 {date(d.lastTrigger)}</p>}
     {action&&<DecisionDialog choice={action} onClose={()=>decide(undefined)}/>}
     {(ask==='flatten-'+d.id||d.pending||ask===d.id)&&<DecisionDialog choice={{
        title:(d.pending==='pause'?'暂停 ':'停止 ')+d.fields.symbol+' '+show(d.kind),
        message:d.paper?'当前持有 '+d.paper.qty+' '+d.fields.symbol+'，预计盈亏 '+pnlText(d.paper.floating)+' '+quoteUnit(d.fields)+'。':'确认后不再检查提醒条件。',
        stop:d.paper&&Number(d.paper.qty)!==0&&d.pending!=='pause'?(ask.startsWith('flatten-')||d.pending==='flatten'?'close':'stop'):undefined,
        spotPaper:d.fields.market==='spot',danger:true,confirmText:d.pending==='pause'?'暂停':'停止策略',
        accept:value=>void act(value==='close'?'flatten':d.pending==='pause'?'pause':'stop',d)
      }} onClose={()=>d.pending?void act('cancelPending',d):setReview('')}/>}
     {d.state!=='已结束'&&!d.pending&&<div className="fx">
      <button className="b7" onClick={()=>{const resume=['已暂停','需要你处理'].includes(d.state);decide({title:(resume?'恢复 ':'暂停 ')+d.fields.symbol+' '+show(d.kind),message:resume?'按最新行情重新核对，恢复后可能立即触发策略。':'暂停新开仓，已有持仓保留。',confirmText:resume?'恢复':'暂停',accept:()=>void act(resume?'resume':'pause',d)})}}>{['已暂停','需要你处理'].includes(d.state)?'恢复':'暂停'}</button>
      <button className="b7 d" onClick={()=>setReview(d.id)}>停止</button></div>}
    </section></div>}
  </>}
 </section>;
}
