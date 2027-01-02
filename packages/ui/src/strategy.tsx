import {sources,type SourceId} from '../../core/src/registry.js';
import {Mark} from './connections.js';
import {netEquity,displayMoney,displayNumber,pnlText,quoteUnit} from './format.js';
import {positions,Lines,Breakdown,Hours,Meter,percent} from './charts.js';
import React,{useEffect,useRef,useState} from 'react';
type Row=Record<string,any>;
export type StrategyControl=(input:Row)=>Promise<Row>;
const names:Record<string,string>={alert:'盯盘提醒',order:'单笔买卖',trailing:'移动止损',protect:'止盈止损',twap:'分批买卖',recurring:'定投',grid:'网格',dca:'补仓',rule:'自定义规则',
source:'来源',regularHoursOnly:'仅开盘时提醒',binance:'币安',okx:'欧易',hyperliquid:'Hyperliquid',kind:'类型',symbol:'标的',market:'市场',lower:'区间下限',upper:'区间上限',lowerStop:'下方止损',upperStop:'上方止损',spacing:'间距',grids:'格数',direction:'方向',amount:'金额',amountType:'金额单位',firstAmount:'首单金额',addAmount:'每次金额',leverage:'杠杆',stopLossPrice:'止损价',stopLossPct:'止损 %',takeProfitPct:'止盈 %',takeProfitAmount:'目标收益',action:'动作',compare:'比较方向',metric:'条件',value:'阈值',window:'周期',expiresAt:'到期',repeat:'重复',reason:'依据',orderType:'委托',limitPrice:'限价',durationMinutes:'时长（分钟）',trailPct:'回撤 %',trailDiff:'回撤价差',maxAdds:'加仓上限',stepPct:'间距 %',times:'次数',every:'周期',time:'时间',until:'截止',rounds:'轮次',conditions:'条件',join:'组合',weekday:'星期',monthDay:'每月几号',hours:'间隔小时',maxPrice:'价格上限',closePct:'平仓 %',reducePct:'减仓 %',activationPrice:'开始跟踪价',neutral:'中性',long:'做多',short:'做空',open_long:'开多',open_short:'开空',buy:'买入',sell:'卖出',close:'平仓',price:'标记价',above:'高于',below:'低于',arithmetic:'等差',geometric:'等比',limit:'限价',single:'单笔',week:'每周',day:'每天',month:'每月',spot:'现货',perp:'永续'};
Object.assign(names,{change_24h:'24 小时涨跌',change_window:'区间涨跌',funding_hourly:'每小时资金费率',open_interest_1h:'未平仓量变化',rsi14:'RSI14',ema20_cross:'穿越均线 EMA20',ema50_cross:'穿越均线 EMA50',volume_ratio:'成交量倍数',position_pnl:'持仓盈亏',liquidation_distance:'距强平',cn_stock:'A 股',hk_stock:'港股',us_stock:'美股',open:'开仓',reduce:'减仓',notify:'提醒',once:'一次',any:'任一',all:'全部','1h':'1 小时','4h':'4 小时','5m':'5 分钟','15m':'15 分钟','1d':'1 天'})
function condition(c:Row,f:Row){
 if(c.metric==='time')return '时间到 '+c.time
 return [c.symbol??f.symbol,c.window&&show(c.window),show(c.metric),c.compare==='above'?'上穿':c.compare==='below'?'下穿':c.compare,show(c.value)+(/change|funding|distance|open_interest/.test(c.metric)?'%':'')].filter(Boolean).join(' ')
}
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

 return <section className="c7 block34"><h3>默认行情来源</h3>
 <div className="kv7"><span>加密货币</span><Pick value={current} label="加密货币" disabled={!current} items={ready?[['okx','OKX'],['hyperliquid','Hyperliquid'],['binance','币安']]:[['okx','OKX'],['hyperliquid','Hyperliquid']]} choose={id=>void call({op:id==='okx'?'chooseOKX':id==='binance'?'chooseBinance':'chooseHL'}).then(v=>{update(v.source);error('')},()=>error('无法更新，已保留原设置'))}/></div>
 {['美股','港股','A 股','基金'].map((k,i)=><div className="kv7" key={k}><span>{k}</span><span>{i<2?'富途':'同花顺'}　<button className="b7 o" onClick={()=>window.dispatchEvent(new Event('ma:connections'))}>去连接</button></span></div>)}
 <small>已有策略沿用确认时的来源。</small>{issue&&<p role="alert">{issue}</p>}</section>

}
import {Code,Field,Ticket,Risk,PriceStrip,Pick,elapsed} from './ticket.js'
import {Ladder,Schedule} from './ticket.js'
import {FundDesk} from './fund-trading.js'
import {PnlTrend,PlatformOrder,DecisionDialog,type Decision,type TradeClient} from './trade.js'
type ReadFund=(action:Row)=>Promise<Row>
function FundFields({code,buy,read}:{code:string,buy:boolean,read?:ReadFund}){
 const [data,set]=useState<Row>({}), [loading,load]=useState(false)
 const check=async()=>{
  if(!read||loading)return
  load(true);set({})
  try{set(await read({op:'fundCard',code,buy})??{})}catch{set({reason:'请在客户端核对基金连接'})}finally{load(false)}
 }
 const na='未取得'
 return <><dl><Field label="基金" origin="你设定">{code}</Field>
 {buy?<Field label="起购金额">{data.minimum?data.minimum+' 元':na}</Field>:<>
 <Field label="可赎回份额">{data.available??na}</Field><Field label="持有期限制">{data.canRedeem??na}</Field></>}
 <Field label="费率">{data.fees?.join('，')||na}</Field><Field label="风险等级">{data.risk??na}</Field>
 <Field label="预计确认日">{data.expected??na}</Field>
 {buy&&['基金合同','产品资料概要','风险揭示书'].map(label=>{
   const a=data.agreements?.find((x:Row)=>x.title.includes(label.replace('基金','')))
   return <Field key={label} label={label}>{a?<a target="_blank" rel="noreferrer" href={a.url}>阅读</a>:na}</Field>
 })}</dl>
 <div><button type="button" className="b7 o" disabled={!read||loading} onClick={()=>void check()}>{loading?'正在查询':'核对基金资料'}</button></div>
 <p className="nt w" role="status">{data.reason} 基金没有模拟账户。请先核对全部协议，再逐笔确认。</p></>
}
async function askResume(call:StrategyControl,r:Row,show:(d:Decision)=>void,accept:()=>void){
 try{
  const p=await call({op:'resumePreview',id:r.id,rev:r.rev})
  show({title:'恢复 '+r.fields.symbol,message:p.alert?'恢复盯盘，不产生交易。':'按现价 '+p.mark+' 核对，预计立即模拟成交 '+p.count+' 笔，共 '+p.qty+' '+r.fields.symbol+'。'+(p.conditional?'条件单将重新检查信号。':'')+'实际以恢复时的盘口为准。',cancelText:'暂不恢复',confirmText:'恢复',accept:()=>{
    if(!p.alert&&(Date.now()-p.at>10000||Date.now()<p.at)){void askResume(call,r,show,accept);return}
    accept()
  }})
 }catch{show({title:'暂不能恢复',message:'未核对到最新行情、持仓或成交记录，请检查后重试。',confirmText:'知道了',accept:()=>{}})}
}
function StockDraft({row,client,done}:{row:Row;client:TradeClient;done:()=>void}){
 const [offer,setOffer]=useState<Row>(),[error,fail]=useState(''),[sent,result]=useState('')
 const locked=useRef(false),[working,work]=useState(false)
 const f=row.fields,market=f.market==='hk_stock'?'HK':'US',sell=f.action==='sell'
 const trail=f.kind==='trailing',cycle=row.kind==='recurring'
 async function check(){
  if(locked.current)return
  locked.current=true;work(true);fail('');setOffer(undefined)
  try{
   if(!f.symbol.startsWith(market+'.'))throw Error('请先核对股票代码和市场')
   if(sell&&(!f.closePct||f.limitPrice))throw Error('卖出请注明比例，暂不支持指定卖出限价')
   if(f.takeProfitPrice||f.takeProfitPct||f.expiresAt)throw Error('本卡不支持该止盈或有效期，请修改草稿')
   const binding=await client('stock',{step:'state',market})
   if(!binding.connected)throw Error('请到设置，交易，开通富途'+(market==='HK'?'港股':'美股'))
   const q=await client('stock',{step:'preview',market,code:f.symbol.slice(3),draft:row.id+'/'+row.rev,
     ...(sell?{closePct:f.closePct}:{}),...(f.amount?{amount:String(f.amount)}:{}),
     ...(f.stopLossPrice?{stop:String(f.stopLossPrice)}:{}),...(f.stopLossPct?{stopPct:f.stopLossPct}:{}),
     ...(f.limitPrice?{price:String(f.limitPrice)}:{}),
     ...(cycle||trail?{schedule:{...f,kind:cycle?'recurring':'trailing'}}:{})})
   if(!q.nonce||q.environment!==binding.environment||q.symbol!==f.symbol)throw Error('股票账户或报价变化，请重新核对')
   setOffer(q)
  }catch(e){fail(e instanceof Error?e.message:String(e))}finally{locked.current=false;work(false)}
 }
 useEffect(()=>{void check()},[])
 async function approve(){
  if(!offer||locked.current)return
  locked.current=true;work(true);setOffer(undefined)
  try{
   const r=await client('stock',{step:'buy',market,nonce:offer.nonce,approved:true})
   const state=r.result?.state
   result(state==='scheduled'?'已绑定策略':state==='filled'?'已成交':state==='rejected'?'平台拒绝了本次委托，请核对账户和交易权限':'请在平台核对订单状态，不要重复提交')
   if(state==='scheduled'||state==='filled')done()
  }catch(e){fail(String(e))}finally{locked.current=false;work(false)}
 }
 return <div aria-live="polite">
 {offer&&<><b className={offer.environment==='live'?'band15 live':'band15'}>{offer.environment==='live'?'实盘 · 将使用真实资金':'富途平台模拟'}</b>
 <div className="kv7"><span>{offer.symbol}</span><b>{offer.label??'限价买入 '+offer.qty+' 股'}</b></div>
 {offer.target&&<p>关联策略 {offer.target}</p>}
 <p>核对价 {offer.price} · {offer.qty} 股 · 估算 {offer.cost} {market==='US'?'USD':'HKD'} · 原定止损 {offer.stop??'无'}</p>
 <button type="button" className="b7 p" disabled={working} onClick={()=>void approve()}>确认{trail?'跟踪止损':cycle?'定投':sell?'卖出':'买入'}</button></>}
 {error&&<p role="alert">{error}</p>}
 {sent?<p>{sent}</p>:<button className="b7 o" disabled={working} onClick={()=>void check()}>{working?'正在核对':'刷新核对价'}</button>}
 </div>
}

export function Drafts({call,go,trade,visit,edit,readFund}:{readFund?:ReadFund;visit?:(id?:string)=>void;edit?:()=>void;call:StrategyControl,trade?:TradeClient,go?:(source:string)=>void}){
 const available=useBinance(call).perp
 const [cards,showCards]=useState<Row[]>([])
 const [desk,openDesk]=useState(false)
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
  return <div className="fx"><button className="b7" disabled={busy} onClick={()=>resume?void askResume(call,r,ask,()=>void act('resume')):ask({title:'暂停 '+ r.fields.symbol,message:'暂停新增操作，已有持仓保留。',confirmText:'暂停',accept:()=>void act('pause')})}>{resume?'恢复':'暂停'}</button>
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
  return <aside className="agr ma-cards" aria-label="待确认">
   <div className="s7 ma-tabs"><button aria-pressed="true">待确认 · {cards.length}</button><button aria-pressed="false" onClick={()=>switchTab('运行中')}>运行中 · {running.length}</button></div>
   <section className="c7 tile request34">
   <header className="fx"><Mark id={key}/><h3 className="f16">{card.connected?card.name+'已连接':'连接'+card.name}</h3><span className="t7 u">{key==='futu'?'OpenD':'行情 Key'}</span></header>
   {card.connected?<><p>回到原对话继续提问，新的数据工具已可用。</p>
   <button className="b7 g" onClick={()=>void navigator.clipboard.writeText(card.name+'已连接，请继续').then(()=>hint('已复制，请在原会话发送'),()=>hint('请手动复制'))}>复制继续提问的内容</button></>:<>
   <div className="k7 tile"><b>连接后，Agent 可以查询</b>{needs.map(v=><p key={v}>✓　{v}</p>)}</div>
   <dl><Field label="需要">{card.name} {item.fields.join('、')||'OpenD 已登录'}</Field><Field label="权限">只做查询，不能交易</Field><Field label="保存位置">{key==='futu'?'本机连接设置':'本机钥匙串'}</Field></dl>
   {item.guide&&<details><summary>还没有 Key 时，可先查看申请说明</summary><p>在 {card.name} 的开发者后台开通只读行情权限。只在 Mac 安全窗口输入。</p><a href={item.guide} target="_blank" rel="noreferrer">前往申请</a></details>}</>}
   <footer className="fx"><button className="b7 g" onClick={()=>void call({op:'dismissCard',id:card.id}).then(()=>showCards(cards.slice(1)),()=>hint('请重试'))}>{card.connected?'关闭':'暂不连接'}</button>
   <button className="b7 p" onClick={()=>card.connected?edit?.():go?.(card.source)}>{card.connected?'继续提问':item.mode}</button></footer>{note}</section></aside>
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
    {pending.length>1&&<Pick label="选择待确认草稿" disabled={busy} value={row.id} choose={v=>{choose(v);hint('')}} items={pending.map(r=>[r.id,r.fields.action+' '+r.fields.symbol])}/>}
    <p className="nt w">{fund?'基金为实盘，提交前请核对资料':'将按开通的市场与账户核对委托'}</p>
    <section className="cf c7">
     <div className="cfh"><Mark id={fund?'fund':'futu'}/><div className="co"><h3 className="f18 b6">{fund?f.action+' '+f.symbol:f.symbol+' '+show(f.action??row.kind)}</h3>
      <span className="f13 su">{fund?'同花顺基金，场外基金':f.market==='us_stock'?'富途，美股':'富途，港股'} · 未提交</span></div></div>
     <div className="cfb">
      {fund?<Risk left={buy?'申购金额':'赎回份额'} right={buy?'币种':'单位'} a={buy?displayMoney(f.amount):show(f.amount)} b={buy?'CNY':f.unit} levels={[]}/>:
       <Risk left="止损时估算" right={'本金 · '+(curr??'待核对')} a={estimate?'−'+estimate:null} b={p?.amount!=null?displayMoney(p.amount):null} loss levels={[['止损',stop],['限价',f.limitPrice],['现价',p?.mark]]}/>}
      {fund?<FundFields key={row.id+':'+row.rev} read={readFund} code={f.symbol} buy={buy}/>:
       <><dl><Field label="下单平台">富途</Field>{qty!=null&&<Field label="数量">{qty} 股</Field>}
        {f.limitPrice!=null&&<Field label="限价" origin={row.sources?.limitPrice}>{displayMoney(f.limitPrice)} {curr}</Field>}
        <Field label="止损" origin={row.sources?.stopLossPrice}>{stop}</Field>
        {f.stopLossPct!=null&&<Field label="止损比例" origin={row.sources?.stopLossPct}>{f.stopLossPct}%</Field>}</dl>
        <p className="nt w">请核对账户、股数、价格和止损。隔夜跳空可能使亏损超过估算，估算未计费用。</p></>}
      <p className="nt" role="status">{trade?'核对后仍需本人确认':'请在客户端核对'}</p>
      {trade&&desk&&(fund?<FundDesk key={row.id} client={trade} close={()=>openDesk(false)} draft={{ref:row.id,code:f.symbol,amount:String(f.amount),kind:buy?'subscribe':'redeem'}}/>:<StockDraft key={row.id+':'+row.rev} client={trade} row={row} done={()=>void doAction('discard')}/>)}
      {note&&<p role="status">{note}</p>}
     </div>
     <footer className="cff">
      <button className="b7 g" aria-label="放弃草稿" disabled={busy} onClick={()=>doAction('discard')}>放弃</button>
      <button className="b7" disabled={busy} onClick={()=>{edit?.();hint(fund?'请放弃原草稿后重新说明基金和金额。':'请在对话中说明要修改的数量或限价。')}}>修改</button>
      <button className="b7 p" disabled={!trade||busy||!waiting} onClick={()=>openDesk(true)}>{fund?'核对基金交易':'核对富途委托'}</button>
     </footer>
    </section>
   </aside>
 }
 const kind=f.kind&&f.kind!=='single'?f.kind:row.kind
 const alert=kind==='alert'||f.action==='alert'
 const crypto=['spot','perp'].includes(f.market)
 const allowPlatform=!!trade&&waiting&&crypto&&(row.kind==='order'&&['single','twap','trailing'].includes(f.kind)||['recurring','grid','dca'].includes(row.kind)||row.kind==='rule'&&['open','reduce','close','pause_strategy'].includes(f.action))&&(!row.executionPlatform||['binance','okx','hyperliquid'].includes(row.executionPlatform))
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
 const label=(exchange:string,market:string)=>(exchange==='okx'?'OKX ':exchange==='binance'?'币安':'Hyperliquid ')+show(market)
 const switchMarket=(exchange:string,market:string)=>{
  panel(false)
  if(src!==exchange)void doAction(exchange==='okx'?'selectOKX':exchange==='binance'?'selectBinance':'selectHL',market!==f.market?'switch':undefined)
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
{pending.length>1&&<Pick label="选择待确认草稿" disabled={busy||sending} value={row.id} choose={v=>{choose(v);panel(false);hint('')}} items={pending.map(v=>[v.id,v.fields.symbol+' · '+show(v.kind)])}/>}
  {allowPlatform&&!missing&&<div className="s7 channel"><button aria-pressed={!demo} className={!demo?'on':''} disabled={busy||sending} onClick={()=>setTicket({id:row.id,demo:false})}>模拟盘</button>
   <button aria-pressed={demo} className={demo?'on':''} disabled={busy||sending} onClick={()=>setTicket({id:row.id,demo:true})}>平台模拟</button>
   </div>}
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
    stopHint={['sell','reduce','close','pause_strategy'].includes(f.action)?undefined:f.market==='perp'&&f.kind!=='trailing'&&!f.lowerStop&&!f.upperStop&&!f.stopLossPrice&&!f.stopLossPct?'required':f.market==='perp'&&(row.sources?.stopLossPrice==='AI 建议'||row.sources?.stopLossPct==='AI 建议')?'suggested':undefined}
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
        kind==='rule'&&f.conditions?.length?<div className="logic74">{f.conditions.map((c:unknown,i:number)=><p key={i}>{i===0?'当':['any','or'].includes(f.join)?'或':'且'}　{condition(c as Row,f)}</p>)}<p>执行　{show(f.action)} {f.direction&&show(f.direction)} {f.amount&&show(f.amount)+' '+quoteUnit(f)}</p></div>:null}
     </Risk>}

    {(note||error)&&!changes&&!blocked&&<p role="status" className="nt w">{error||note}</p>}
    {crypto&&!row.replaces&&!changes?<div className="so7"><button className="sq7" aria-expanded={sourcePanel} disabled={busy} onClick={()=>panel(!sourcePanel)}>
      <Mark id={src==='okx'?'okx':src==='binance'?'binance':'hyperliquid'}/><span className="co"><span className="su f12">行情来源</span><b>{label(src,f.market)}</b></span><span className="t7" style={{marginLeft:'auto'}}>{row.sources?.source==='用户原话'?'你设定':'默认'}</span>⌄</button>
     {sourcePanel&&<div className="sm7 c7" ref={picker}><div className="sourceScroll74">{['perp','spot'].map(m=><React.Fragment key={m}><b className="f12 su">{show(m)}</b>
       {['hyperliquid','binance','okx'].map(e=><button key={e} className={m===f.market&&e===src?'on':''} disabled={busy||e==='binance'&&!available} onClick={()=>switchMarket(e,m)}>
        <Mark id={e==='okx'?'okx':e==='binance'?'binance':'hyperliquid'} small/><span className="co"><b>{label(e,m)}</b><span className="su f12">{alert?'盯盘提醒':'模拟成交'}{e==='binance'&&!available?' · 暂不可用':''}</span></span>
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

     {!alert&&<p className="nt">模拟盘由本机计算，Mac 睡眠期间不成交，唤醒后按当时价格处理。</p>}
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

export function useInbox(call:StrategyControl){
 const [info,set]=useState<Row>({items:[],events:[]});
 useEffect(()=>{
  let busy=false,closed=false;
  const update=async()=>{
   if(closed||busy)return;
   busy=true;
   try{const data=await call({op:'events'});if(!closed)set(data)}
   catch{if(!closed)set(data=>({...data,offline:true}))}finally{busy=false}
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
 {open&&<><button aria-label="关闭面板" className="v73-mask" onClick={()=>toggle(false)}/><aside className="c7 po7" aria-label={sources?'行情状态':'通知'}>
 <header className="sb hd7"><h2>{sources?'行情状态':'通知'}</h2>{!sources&&<button className="b7 g" disabled={!unread} onClick={()=>void call({op:'seen'})}>全部已读</button>}</header>
 {sources?(items.filter((x:Row)=>x.state==='运行中').length?items.filter((x:Row)=>x.state==='运行中').map((v:Row)=>{
 const at=v.observation?.last??v.paper?.last;
 return <p key={v.id}>{show(v.fields.source??v.preview?.source)} · {v.fields.symbol}<br/>{at&&!v.paper?.lost?new Date(at).toLocaleTimeString('zh-CN')+' · 距更新 '+Math.max(0,Math.round((Date.now()-at)/1000))+' 秒':'暂无新鲜报价'}</p>}):<p>创建策略或提醒后，在这里查看各来源的更新。</p>):

 list.length?list.map((e,i)=><React.Fragment key={e.n}>{(!i||dateLabel(list[i-1].stamp)!==dateLabel(e.stamp))&&<h4 className="hd7 su">{dateLabel(e.stamp)}</h4>}<button className="nr" onClick={()=>{toggle(false);go(e.id)}}><i className={'dot '+(e.seen?'off':'')}/><div className="co sp0"><div className="sb"><b>{items.find((x:Row)=>x.id===e.id)?.fields.symbol??'行情'} · {e.count>1?e.count+' 次提醒':'提醒'}</b><time>{new Date(e.stamp).toTimeString().slice(0,5)}</time></div><span>{e.msg}</span></div></button></React.Fragment>):<p>暂无通知</p>}
 {!sources&&<footer className="hd7"><button className="b7" onClick={()=>{toggle(false);window.dispatchEvent(new Event('ma:records'))}}>查看全部记录</button></footer>}
 </aside></>}
 </div>
}
import {dateLabel} from './paper.js'
import {createPortal} from 'react-dom'
export function TopActions({children}:{children:React.ReactNode}){
 const host=document.getElementById('page-actions')
 return host?createPortal(<div className="fx">{children}</div>,host):null
}
export const strategyName=(r:Row)=>r.fields.symbol+' '+show(r.kind)
const day=(stamp:number)=>new Date(stamp).toLocaleString('zh-CN',{hour12:false})
function PriceChart({call,d,rows}:{call:StrategyControl,d:Row,rows:Row[]}){
 const [bars,load]=useState<Row[]>([])
 useEffect(()=>{
   let alive=true
   const update=()=>void call({op:'chart',id:d.id,rev:d.rev}).then(v=>{if(alive)load(v.bars??[])},()=>{if(alive)load([])})
   update();const timer=setInterval(update,60000)
   return ()=>{alive=false;clearInterval(timer)}
 },[call,d.id])
 const fills=rows.filter(v=>v.strategy===d.id&&v.detail?.price)
 const levels=[...d.paper.levels??[],...d.paper.stop?[{price:d.paper.stop,stop:true}]:[]]
 const points=[...fills.map(v=>+v.detail.price),...bars.flatMap(v=>[+v.low,+v.high]),...levels.map(v=>+v.price)].filter(Number.isFinite)
 const low=Math.min(...points),high=Math.max(...points)
 const times=[...fills.map(v=>v.stamp),...bars.map(b=>b.end)],first=Math.min(...times),last=Math.max(...times)
 const x=(t:number)=>16+622*((t-first)/(last-first||1)),y=(n:number)=>310-284*(n-low)/(high-low||1)
 return <section className="c7 tile"><header className="sb"><h2 className="f16">价格与成交</h2><span className="su">{show(d.fields.source??d.preview?.source)} · {bars.length?'1 小时':'未取得 K 线，仅列本机记录'}</span></header>
 {points.length>0&&<svg viewBox="0 0 660 335" width="100%" role="img" aria-label="价格和实际成交">
 {levels.map((p,i)=><line key={i} x1={10} x2={650} y1={y(p.price)} y2={y(p.price)} stroke={p.stop?'#C8342B':p.side===1?'#709BFD':'#B3BCCD'} strokeDasharray="5 4"/>)}
 <polyline fill="none" stroke="#1c2533" strokeWidth={1.8} points={bars.map(b=>[x(b.end),y(b.close)].join(',')).join(' ')}/>
 {fills.map(f=><circle key={f.id} cx={x(f.stamp)} cy={y(f.detail.price)} r={5} fill={f.detail.side==='买入'?'#1956EF':'#149665'}><title>{day(f.stamp)+' '+f.detail.side+' '+f.detail.price}</title></circle>)}
 </svg>}
 <div className="sb su f13"><span>蓝色买入　绿色卖出　虚线为挂单价位</span>{times.length>0&&<span>{day(first)} 至 {day(last)}</span>}</div></section>
}
export function Scale15({row:r}:{row:Row}){
 const p=r.paper,f=r.fields,price=p?p.lost?null:p.mark:r.observation?.price
 if(!p&&r.state==='已结束')return <><span>{show(f.source)}</span><span>{r.lastTrigger?'触发于 '+day(r.lastTrigger):'已停止'}</span><b>{r.lastTrigger&&r.lastTriggerPrice!=null?'触发时价格 '+String(r.lastTriggerPrice):''}</b></>
 const target=!p&&f.metric==='price'?f.value:null
 const levels:[string,unknown][]=[['现价',price],['触发',target],['止损',p?.stop??f.lowerStop],['止盈',p?.takeProfit],['下限',f.lower],['上限',f.upper]]
 for(const v of p?.levels??[])levels.push([v.side===1?'买单':'卖单',v.price])
 const src=f.source??r.preview?.source
 const id=src==='同花顺'?'ths':src==='富途'?'futu':src
 return <><span className="co"><span className="fx f13 su">{id&&Object.hasOwn(sources,id)&&<Mark small id={id}/>}{show(src)}</span>
 <b>{price!=null?show(price):'暂无报价'}</b></span>
 <span>{r.kind==='recurring'&&f.times?<Schedule times={f.times} start={String(p?.index??0)} end={f.times+' 次'}/>:<PriceStrip levels={levels}/>}</span>
 <span className="rt co">{p?<><b className={+p.net>=0?'up':'dn'}>{pnlText(p.net)}</b>{p.today!=null&&<span className="f12 su">今日 {pnlText(p.today)}</span>}</>:target&&price>0?'还差 '+Math.abs((target/price-1)*100).toFixed(1)+'%':r.lastTrigger?'已触发':'监控中'}</span></>
}
export function WatchPanel({liveReady=false,restricted,call,go,focusId,tab:filter,change:set,heading}:{liveReady?:boolean;restricted?:boolean;call:StrategyControl,focusId?:string,go:()=>void,tab:string,change:(s:string)=>void,heading:(s:string)=>void}){
 const {items,offline}=useInbox(call)
 const [id,pick]=useState(''),[market,marketPick]=useState('全部'),[details,expand]=useState(''),[action,decide]=useState<Decision>(),[ask,setReview]=useState(''),[error,report]=useState('')
 const [paper,record]=useState<Row>({}),[full,all]=useState(false)
 useEffect(()=>{let alive=true;const poll=()=>void call({op:'paper'}).then(p=>{if(alive)record(p)},()=>{if(alive)report('模拟盘暂时不可用，正在重试')})
 poll();const timer=setInterval(poll,4500);return()=>{alive=false;clearInterval(timer)}},[call])
 const group=(r:Row)=>r.state==='已结束'?'已结束':r.paper?'交易策略':'盯盘提醒'
 const target=items.find((r:Row)=>r.id===focusId)
 useEffect(()=>{if(target){set(group(target));marketPick('全部');pick(target.id)}},[target?.id,focusId])
 const rows:Row[]=items.filter((v:Row)=>group(v)===filter&&(market==='全部'||market===(v.fields.market.endsWith('_stock')||v.fields.source==='binance'&&v.preview?.kind&&v.preview?.kind!=='crypto'?'证券':'加密')))
 const d=rows.find(v=>v.id===id)??rows[0],p=d?.paper,f=d?.fields
 const detail=!!d&&details===d.id&&!!p,ended=filter==='已结束',showAlerts34=filter==='盯盘提醒'
 const title=(r:Row)=>!r.paper&&r.fields.metric==='price'?r.fields.symbol+(r.fields.compare==='above'?' 涨至 ':' 跌至 ')+show(r.fields.value):r.paper?strategyName(r):condition(r.fields,r.fields)
 useEffect(()=>{heading(detail?title(d)+' · '+d.state+' '+elapsed(d.created):'');return()=>heading('')},[detail,d?.id,d?.state])
 const act=async(op:string,r?:Row)=>{try{
   await call(r?{op,id:r.id,rev:r.rev}:{op,approved:true})
   if(op==='copyDraft')go()
   report('');setReview('')
 }catch{report('未执行，请检查行情、可用持仓和最新状态后重试')}}
 const pending=d?.pending,paused=['已暂停','需要你处理'].includes(d?.state)
 const controls=d&&!ended&&!pending&&!d.testData&&<div className="fx controls55">
 <button disabled={restricted&&paused} className="b7 g" onClick={()=>paused?void askResume(call,d,decide,()=>void act('resume',d)):decide({title:'暂停 '+ d.fields.symbol,message:'暂停新增操作，已有持仓保留。',confirmText:'暂停',accept:()=>void act('pause',d)})}>{paused?'恢复':'暂停'}</button>
 <button className="b7 d" onClick={()=>setReview(d.id)}>{showAlerts34?'停用':'停止'}</button></div>
 const fills=paper.fills??[],equity=paper.balance
 const retained=items.filter((r:Row)=>r.paper&&r.state==='已结束'&&Number(r.paper.qty)!==0&&!r.testData)
 const logs=(paper.events??[]).filter((e:Row)=>e.id===d?.id)
 const endTotal=rows.filter(r=>r.paper&&!r.testData).reduce((n,r)=>n+Number(r.paper.net),0)
 const hint=()=>{go();window.dispatchEvent(new CustomEvent('ma:guide',{detail:'请在原对话说明要修改的标的和参数，核对新草稿后再确认。'}))}
 if(offline)return <section className="c7 blank34"><h2>本机服务已停止</h2><p>本机监控可能已中断，平台持仓请直接到平台核对。</p><button className="b7 p" onClick={()=>void call({op:'events'}).catch(()=>report('正在重试'))}>重新连接</button></section>
 return <section className={'orders74 g7 two watch34'+(detail?' detail34':'')}>
 <div className="g7">
 {error&&<p role="alert">{error}</p>}
 {action&&<DecisionDialog choice={action} onClose={()=>decide(undefined)}/>}
 {d&&<>     {(ask==='flatten-'+d.id||d.pending||ask===d.id)&&<DecisionDialog choice={{
        title:(d.pending==='pause'?'暂停 ':'停止 ')+d.fields.symbol+' '+show(d.kind),
        message:d.paper?'当前持有 '+d.paper.qty+' '+d.fields.symbol+'，预计盈亏 '+pnlText(d.paper.floating)+' '+quoteUnit(d.fields)+'。':'确认后不再检查提醒条件。',
        stop:d.paper&&Number(d.paper.qty)!==0&&d.pending!=='pause'?(ask.startsWith('flatten-')||d.pending==='flatten'?'close':'stop'):undefined,
        simulation:true,spotPaper:d.fields.market==='spot',danger:true,confirmText:d.pending==='pause'?'暂停':'停止策略',
        accept:value=>void act(value==='close'?'flatten':d.pending==='pause'?'pause':'stop',d)
      }} onClose={()=>d.pending?void act('cancelPending',d):setReview('')}/>}
</>}
 {detail?<><TopActions><button className="b7 g" onClick={()=>expand('')}>列表</button><button disabled={restricted} className="b7 g" onClick={hint}>修改</button>{controls}{ended&&+p.qty!==0&&!d.testData&&<button className="b7 d" onClick={()=>decide({title:'模拟平仓',message:'按最新模拟行情平掉此策略的剩余持仓。',confirmText:'确认模拟平仓',danger:true,accept:()=>void act('flatten',d)})}>模拟平仓</button>}</TopActions>
 <section className="c7 stats34">{[['总盈亏',pnlText(p.net)],['持仓',show(p.qty)],['均价',show(p.avg)],['现价',show(p.mark)],['模拟挂单',p.orderCount]].map(([l,v])=><div key={l} className="co"><span className="su">{l}</span><b>{v}</b></div>)}</section>
 <PriceChart key={d.id} d={d} call={call} rows={fills}/>
</>:<>
 {filter==='交易策略'&&equity&&<section className="k7 ov11">
 <div className="co"><span>总盈亏</span><b className="big">{pnlText(netEquity(equity))}<em>USDC</em></b>{equity.today!=null&&<span>今日 {pnlText(equity.today)}</span>}</div>
 <div><PnlTrend series={paper.curve?.map((v:Row)=>v.total)} days={paper.curve?.map((v:Row)=>day(v.stamp))}/></div>
 <div className="co capital74"><span>已用本金</span><b>{displayMoney(equity.locked)}</b><Meter value={percent(equity.locked,Number(equity.cash)+Number(equity.floating))} label="已用本金"/></div>
 </section>}
 <section className="c7">
 <header className="sb"><nav className="tab7">{['交易策略','盯盘提醒','已结束'].map(t=><button key={t} className={filter===t?'on':''} onClick={()=>{set(t);expand('');pick('')}}>{t}<i>{items.filter((r:Row)=>group(r)===t).length}</i></button>)}</nav>
 <div className="fx"><Pick label="按市场筛选" value={market} choose={marketPick} items={[['全部','全部市场'],['加密','加密'],['证券','证券']]}/>
 {filter==='交易策略'&&<button className="b7 d" onClick={()=>decide({title:'全部暂停',message:'暂停全部模拟交易策略，保留持仓。',confirmText:'确认暂停',accept:()=>void act('pauseAll')})}>全部暂停</button>}</div></header>
 {rows.map(r=><button key={r.id} className={'s11'+(r===d?' on':'')} onClick={()=>pick(r.id)}>
 <Code symbol={r.fields.symbol}/><span className="co"><b>{title(r)}</b><span className="su f12">
 {ended?<>{r.next} {r.ended&&day(r.ended)}</>:showAlerts34?<>{r.fields.repeat?'重复':'一次'} {r.until&&day(r.until)}</>:<><i className={'dot15 '+(r.state==='运行中'?'on':'')}/>{r.state==='运行中'?'运行 '+elapsed(r.created):r.state}</>}</span></span>
 {ended&&r.paper?<><span>{show(r.fields.source)}</span><span>{r.paper&&show(r.paper.qty)+' 持仓'}</span><b className="rt">{r.paper?pnlText(r.paper.net):r.lastTrigger?'已触发':'已停止'}</b></>:<Scale15 row={r}/>}</button>)}
 {!rows.length&&<div className="blank34"><h2>{showAlerts34?'暂无提醒':ended?'暂无已结束记录':'暂无策略'}</h2><p>在对话中描述你的想法。确认草稿之前不会执行。</p><button className="b7 p" onClick={go}>开始对话</button></div>}
 </section>
 {!!retained.length&&<section className="c7 tile"><h2>未托管的持仓</h2>{retained.map((r:Row)=><div key={r.id} className="sb">{r.fields.symbol} {r.paper.qty}<span className={'t7 '+(!r.paper.stop?'r':'')}>{r.paper.stop?'本机监控 '+r.paper.stop:'无止损'}</span><button className="b7 g" onClick={hint}>设置止损</button></div>)}</section>}
 </>}
 </div>
 {d&&<aside className="g7">
 {ended&&!detail&&<section className="k7 tile"><span>已结束策略合计</span><b className="big">{pnlText(endTotal)}</b></section>}
 <section className="c7 tile">
 {!detail&&<div className="sb"><h2 className="f16">{title(d)}</h2>{p&&<button className="b7 g" onClick={()=>expand(d.id)}>详情</button>}</div>}
 {p?<><Breakdown paper={p} unit={quoteUnit(f)}/>{!ended&&<dl><Field label="止损单">{p.stop?'本机监控 · '+show(p.stop):'未设置'}</Field><Field label="模拟挂单">{p.orderCount}</Field><Field label="持仓">{show(p.qty)}</Field></dl>}</>:<dl>
 <Field label={f.metric==='price'?'触发价':show(f.metric)}>{show(f.value)}</Field>
 <Field label="现价">{show(d.observation?.price)}</Field>
 {f.metric==='price'&&d.observation?.price>0&&<Field label="还差">{Math.abs(f.value/d.observation.price*100-100).toFixed(2)}%</Field>}
 <Field label="到期">{d.until?day(d.until):'未设置'}</Field><Field label="已触发">{d.lastTrigger?day(d.lastTrigger):'尚未触发'}</Field></dl>}
 <p className="su f13">{d.next}</p>{!detail&&controls}
 {!restricted&&ended&&!d.testData&&<button className="b7 a" onClick={()=>void act('copyDraft',d)}>以相同参数新建</button>}
 {!restricted&&liveReady&&ended&&!d.testData&&p&&Number(p.qty)===0&&['spot','perp'].includes(f.market)&&<button className="b7 d" onClick={()=>decide({title:'转为实盘',message:'仅按原参数生成新草稿。请在卡片中切换到实盘，核对平台、价格和限额后再确认。',confirmText:'新建草稿',accept:()=>act('copyDraft',d)})}>转为实盘</button>}
 </section>
 {detail&&<><section className="c7 tile"><header className="sb"><h2>参数</h2><span>第 {d.parameterVersion??1} 版</span></header>
 <details><summary>{show(f.source)} · {f.symbol} · 查看全部参数</summary><dl>{Object.keys(f).map(k=><Field key={k} label={show(k)}>{show(f[k])}</Field>)}</dl></details></section>
 <section className="c7 tile"><h2>经过</h2>{logs.slice(0,full?logs.length:4).map((e:Row)=><p key={e.seq}>{day(e.stamp)} {e.kind}</p>)}<button className="b7 g" onClick={()=>all(!full)}>{full?'收起':'全部记录'}</button></section></>}
 </aside>}
 </section>
}
