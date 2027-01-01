import React,{useEffect,useState,useRef} from 'react'
import {LIVE_REVIEWED,venues,defaults,ceilings,type Platform,type Environment,type Group} from '../../core/src/trade/limits.js'
import {Mark} from './connections.js'
import {sources} from '../../core/src/registry.js'

type State={platform:Platform;ready:Environment[];environments:Environment[];used?:string;day?:string;phase?:'verified'|'deleting'}
type Budget={used:string;pnl:string;byVenue:Partial<Record<Platform,string>>}
type Review={platform:Platform;environment:Environment;symbol:string;summary:string;cost:string;loss:string;stop:string;hash:string;isDefault?:boolean;agreements?:string[]}
type Report={state:string;symbol:string;quantity:string;price:string;stop?:string}
export type TradeClient=(op:'status'|'diagnostics'|'authorize'|'limits'|'check'|'test'|'confirm'|'disable'|'orders'|'history'|'halt'|'resume'|'submit'|'preview'|'manage',params?:unknown)=>Promise<any>
const detail={hyperliquid:'永续与现货，API 钱包',binance:'现货与 U 本位合约，本机密钥',okx:'现货与 USDT 永续',futu:'港股与美股，登录 OpenD 后使用',fund:'场外基金申购与赎回'}
const tips={hyperliquid:'到官方 API 页面创建专用钱包。不要使用主钱包私钥。现货由本机监控止损，Mac 必须保持运行。',binance:'先开通模拟合约账户，再创建专用模拟凭证。仅支持单向持仓、单币种保证金。不得填写实盘凭证。',okx:'在全球站创建读取和交易权限，使用买卖模式。未绑定 IP 的密钥可能因闲置失效。',futu:'在 OpenD 选择本机密钥并重启。交易密码只在 OpenD 输入，用完请锁定。模拟止损由本机执行。',fund:'请在同花顺 App 扫码。每一笔申购、赎回都需单独确认。'}
const tradeLimitLabels=['单笔金额','总投入','单日亏损','杠杆倍数','同时运行策略数']
const units={crypto:'USDC / USDT',US:'美元',HK:'港元',fund:'人民币'}
const blank=()=>venues.map(platform=>({platform,ready:[],environments:[]} as State))
const mode=(e:Environment)=>e==='live'?'实盘，使用真实资金':'平台模拟'
function Limits({groups,save,busy}:{groups:Group[],save:(v:unknown)=>void,busy:boolean}){
 const [vals,set]=useState(()=>groups.map(k=>defaults[k].map(String)))
 const valid=vals.every((row,i)=>row.every((x,j)=>/^\d+(\.\d+)?$/.test(x)&&+x<=ceilings[groups[i]][j]&&(+x>0||!ceilings[groups[i]][j])&&(j<3||Number.isInteger(+x))))
 return <>{groups.map((k,i)=><fieldset key={k}><legend>{units[k]}</legend>
 {k==='crypto'&&<p>USDC 和 USDT 按 1 比 1 计入同一个限额。</p>}
 {tradeLimitLabels.map((label,j)=>ceilings[k][j]&&(j!==3||k==='crypto')?<label key={j}>{label}<input inputMode="decimal" value={vals[i][j]} onChange={ev=>set(vals.map((row,n)=>n===i?row.map((v,m)=>j===m?ev.target.value:v):row))}/><small>这一版最高 {ceilings[k][j]}</small></label>:null)}</fieldset>)}
 <button className="tc-primary" disabled={busy||!valid} onClick={()=>save(groups.map((group,i)=>({group,limits:vals[i].map(Number)})))}>保存限额</button></>
}
type Decision={title:string;message:string;confirmText:string;details?:string[];danger?:boolean;initial?:string;stop?:'stop'|'close';accept:(value:string)=>void}
function DecisionDialog({choice,onClose}:{choice:Decision;onClose:()=>void}){
 const ref=useRef<HTMLDialogElement>(null)
 const [value,setValue]=useState(choice.stop??choice.initial??'')
 const sent=useRef(false)
 useEffect(()=>{const d=ref.current!;d.showModal();return ()=>d.close()},[])
 const valid=choice.initial==null||(/^\d+(?:\.\d+)?$/.test(value)&&Number(value)>0&&value!==choice.initial)
 return <dialog ref={ref} className="c7 cf dg decision33" aria-label={choice.title} onCancel={onClose}>
  <div style={{padding:'22px 22px 0',flex:1}}>
   <h2 className="f18 b6">{choice.title}</h2>
   <div className="su" style={{marginTop:8,display:'grid',gap:14}}>
    <p>{choice.message}</p>
    {choice.details?.map((s,i)=><p key={i}>{s}</p>)}
    {choice.initial!=null&&<label>{choice.initial===''?'反向仓位的新止损价':'新止损价，只能收紧'}<input autoFocus inputMode="decimal" aria-label="新止损价" value={value} onChange={e=>setValue(e.target.value)}/></label>}
    {choice.stop&&(['stop','close'] as const).map(op=><button type="button" key={op} className={'op'+(op===value?' on':'')} aria-pressed={op===value} onClick={()=>setValue(op)}>
     <i/><span className="co"><b className="b6">{op==='stop'?'停止并保留持仓':'停止并平仓'}</b>
     <span className="f13">{op==='stop'?'撤销开仓挂单，保留已有止损':'撤销开仓挂单，按市价平掉本策略的持仓'}</span></span></button>)}
   </div>
  </div>
  <div className="cff" style={{justifyContent:'flex-end',border:0,marginTop:4}}>
   <button type="button" className="b7 g" onClick={onClose}>取消</button>
   <button type="button" className={'b7 '+(choice.danger?'d':'p')} disabled={!valid} data-decision="accept" onClick={()=>{
    if(sent.current||!valid)return
    sent.current=true;onClose();choice.accept(value)
   }}>{choice.confirmText}</button>
  </div>
 </dialog>
}
export function DiagnosticExport({client,copy=false}:{client:TradeClient;copy?:boolean}){
 const [notice,set]=useState('')
 const run=async()=>{
  try{
   let before:number|undefined
   const rows:string[]=[]
   do{
    const page=await client('diagnostics',{before})
    if(!Array.isArray(page.lines)||page.lines.some((s:unknown)=>typeof s!=='string')||page.next&&!(page.next>0&&page.next<(before??Infinity)))throw Error()
    rows.push(...page.lines)
    before=page.next
   }while(before)
   if(!rows.length){set('最近七天暂无交易诊断记录');return}
   const log=rows.join('\n')
   if(copy){await navigator.clipboard.writeText(log);set('已复制诊断记录')}
   else{
    const link=document.createElement('a')
    link.href=URL.createObjectURL(new Blob([log],{type:'text/plain;charset=UTF-8'}))
    link.download='MoneyAgent-交易诊断.txt';link.click()
    setTimeout(()=>URL.revokeObjectURL(link.href),3000)
    set('如未出现下载，请使用复制诊断记录')
   }
  }catch{set('未能导出诊断记录，请检查系统权限')}
 }
 return <><button type="button" className="b7 g" onClick={()=>void run()}>{copy?'复制':'导出'}诊断记录</button><small role="status">{notice}</small></>
}
export function TradeSettings({client}:{client:TradeClient}){
 const [rows,setRows]=useState<State[]>(blank),[platform,select]=useState<Platform>(),[env,environment]=useState<Environment>('demo')
 const [step,go]=useState(0),[busy,working]=useState(false),[error,setTradeMessage]=useState(''),[review,preview]=useState<Review>()
 const guard=useRef(false)
 const [budget,setBudget]=useState<Budget>()
 const sequence=useRef(0)
 const readBudget=()=>{
  const request=++sequence.current
  client('history').then(result=>{if(request===sequence.current)setBudget(result.budget??undefined)})
   .catch(()=>{if(request===sequence.current)setBudget(undefined)})
 }
 const refresh=()=>client('status').then(x=>{setRows(x as State[]);readBudget();setTradeMessage('')}).catch(()=>{sequence.current++;setBudget(undefined);setTradeMessage('交易状态未能核对，开通已暂停。')})
 useEffect(()=>{void refresh();const t=setTimeout(refresh,2200);return ()=>clearTimeout(t)},[client])
 const selected=rows.find(x=>x.platform===platform)
 async function run(op:Parameters<TradeClient>[0],body?:unknown){
  if(guard.current)return
  guard.current=true;working(true);setTradeMessage('')
  try{
   const result=await client(op,{platform,environment:env,body})
   if(!result?.ok){setTradeMessage(result?.message??'没有完成，请核对平台状态。');return}
   if(op==='disable'||result.done){select(undefined);await refresh()}
   else if(result.review)preview(result.review)
   else{if(op==='authorize')await refresh();go(step+1)}
  }catch(e){setTradeMessage(typeof e==='string'?e:'操作未确认，请先核对，避免重复操作。')}
  finally{working(false);guard.current=false}
 }
 const [choice,ask]=useState<Decision>()
 const [results,report]=useState<string[]>([])
 async function disable(targets:State[],title:string){
  if(guard.current||!targets.length)return
  working(true);guard.current=true;report([])
  try{
   const h=await client('history')
   const details=targets.map(row=>{
    const positions=h.strategies.filter((s:any)=>s.platform===row.platform&&s.state!=='已结束')
    return sources[row.platform].name+' · '+(positions.map((s:any)=>s.quantity+' '+s.symbol+'，止损 '+s.protections+' 张'+(s.local?'（本机保护将失效）':'')).join('、')||'未记录持仓，止损 0 张')
   })
   ask({title,details,confirmText:'确认停用',danger:true,message:'以下为本机记录。请先到平台核对持仓和试单。停用将撤销开仓挂单，保留平台止损，删除本机交易凭证后无法再撤单。',accept:async()=>{
    if(guard.current)return
    guard.current=true;working(true);select(undefined)
    const messages:string[]=[]
    try{
     for(const row of targets){
      let ok=false
      try{ok=(await client('disable',{platform:row.platform,environment:'demo',body:'demo'}))?.ok===true}catch{}
      messages.push(sources[row.platform].name+(ok?' · 已停用':' · 未确认，请到平台核对'))
      report([...messages])
     }
     await refresh()
    }finally{working(false);guard.current=false}
   }})
  }catch{setTradeMessage('无法核对持仓，未停用，请重试。')}
  finally{working(false);guard.current=false}
 }
 const count=rows.filter(x=>x.environments.length).length
 return <section id="pref-交易" tabIndex={-1} className="trade15">
 {choice&&<DecisionDialog choice={choice} onClose={()=>ask(undefined)}/>}
 <header><h2>交易</h2><span>已开通 {count} / 5 个平台</span>{!!count&&<button disabled={busy} onClick={()=>void disable(rows.filter(r=>r.environments.length),'停用全部交易')}>停用全部交易</button>}
 <div className="budget15">
  <span>总投入占用<strong>{budget?.used??'待核对'}</strong></span>
  <span>今日账本盈亏<strong>{budget?.pnl??'待核对'}</strong></span>
  <span>平台模拟 · 进入页面时的本机账本<br/>含挂单占用和最近浮盈亏，USDT 与 USDC 按 1 比 1 合计</span>
 </div></header>
 <article>{rows.map(row=><main data-trade-platform={row.platform} key={row.platform}><Mark id={row.platform}/><span><b>{sources[row.platform].name}</b><small>{detail[row.platform]}</small></span>
 <span><i className={'dot15'+(row.environments.length?' on':'')} aria-hidden="true"/>{row.environments.length?row.environments.map(mode).join('、'):'未开通'}
 {row.environments.includes('demo')&&['binance','okx','hyperliquid'].includes(row.platform)&&<small>占用 {budget?(budget.byVenue[row.platform]??'0')+(row.platform==='hyperliquid'?' USDC':' USDT'):'待核对'}</small>}</span>
 {row.ready.length||row.environments.length?<button onClick={()=>{select(row.platform);go(0);environment(row.ready[0]??row.environments[0]);setTradeMessage('')}}> {row.phase==='verified'?'继续开通':row.phase==='deleting'?'继续停用':row.environments.length?'管理':'开通'} </button>:<small>后续版本提供</small>}</main>)}
 <main><Mark id="ths"/><span><b>同花顺 A 股</b><small>没有面向个人的下单接口，仅提供行情与提醒</small></span><span>仅行情</span></main></article>
 <p>停用后停止新订单，撤销会增加持仓的挂单，保留已挂的止损。删除凭证后本机不能再撤单。</p>
 {results.map(s=><p role="status" key={s}>{s}</p>)}
 {error&&<p role="alert">{error}<DiagnosticExport client={client} copy/></p>}
 {platform&&selected&&<dialog open aria-label="开通交易">
 <div className="steps15"><b>开通交易</b>{['选择环境','授权','自动检查','设置限额','试一单'].map((v,i)=><span aria-current={step===i?'step':undefined} key={v}>{i+1}　{v}</span>)}<small>仅开通平台模拟。<br/>凭证保留在本机。</small></div><div className="onboard15">
 <h2>{sources[platform].name} · {['选择环境','授权','自动检查','设置限额','试一单'][step]}</h2>
 <p>{tips[platform]}</p>
 {step===0?<>{!LIVE_REVIEWED&&<button disabled>实盘 · 完成代码复查后开放</button>}{selected.phase&&<button disabled={busy} onClick={()=>void disable([selected],'删除平台模拟凭证')}>删除平台模拟凭证</button>}
 {selected.ready.filter(()=>selected.phase!=='deleting').filter(v=>v!=='live'||LIVE_REVIEWED).map(v=><button key={v} onClick={()=>{if(v==='demo'){environment(v);go(selected.phase==='verified'?2:1)}}}>{mode(v)}</button>)}
 {selected.environments.map(v=><button key={v} disabled={busy} onClick={()=>void disable([selected],'停用'+sources[selected.platform].name)}>停用{mode(v)}</button>)}</>:
 step===1?<button disabled={busy} onClick={()=>run('authorize')}>打开系统安全窗口</button>:
 step===2?<button disabled={busy} onClick={()=>run('check')}>检查权限和账户模式</button>:
 step===3?<Limits groups={platform==='fund'?['fund']:platform==='futu'?['HK','US']:['crypto']} save={data=>run('limits',data)} busy={busy}/>:
 platform==='fund'?<p>首笔申购需要你确认</p>:review?<OrderReview client={client} review={review} onDone={()=>{void refresh();preview(undefined);select(undefined)}}/>:<button disabled={busy} onClick={()=>run('test')}>试挂最小限价单并撤销</button>}
 {results.map(s=><p role="status" key={s}>{s}</p>)}
 {error&&<p role="alert">{error}<DiagnosticExport client={client} copy/></p>}
 {(step===1||step===3)&&<button disabled={busy} onClick={()=>{go(step-1);setTradeMessage('')}}>上一步</button>}
 <button disabled={busy} onClick={()=>{select(undefined);preview(undefined)}}>关闭</button></div></dialog>}
 </section>
}
export function OrderReview({client,review,onDone}:{client:TradeClient;review:Review;onDone?:()=>void}){
 const locked=useRef(false)
 const [progress,set]=useState(''),[status,update]=useState<Report>()
 async function confirmOrder(){
  if(locked.current)return
  locked.current=true;set('正在提交')
  const timer=setTimeout(()=>set('正在核对结果'),10000)
  try{const r=await client('confirm',{hash:review.hash,platform:review.platform,environment:review.environment});if(r?.done)onDone?.();if(r?.state)update(r);else set('正在核对结果')}
  catch{set('正在核对结果，请到平台核实，不要重复提交')}finally{clearTimeout(timer)}
 }
 const fund=review.platform==='fund',complete=!fund||(review.agreements?.length===3&&review.agreements.every(s=>/^https:\/\/trade\.5ifund\.com\//.test(s)))
 return status?<OrderStatus report={status}/>:<article className="trade15-card">
 <strong className={'band15 '+review.environment}>{mode(review.environment)}</strong>
 <h2>{review.symbol} · {review.summary}</h2><p>{sources[review.platform].name}{review.isDefault?'（默认）':''}</p>
 <div className="k7 risk15"><span>止损时预计亏损<strong>{review.loss}</strong></span><span>预计花费<strong>{review.cost}</strong></span></div>
 <dl><dt>下单平台</dt><dd>{sources[review.platform].name}</dd><dt>保护方式</dt><dd>{review.stop}</dd></dl>
 {fund&&complete&&review.agreements?.map((url,i)=><a key={i} href={url} target="_blank" rel="noopener noreferrer">{['基金合同','产品资料概要','风险揭示书'][i]}</a>)}
 <button className="tc-primary" disabled={!complete||!!progress||review.environment==='live'&&!LIVE_REVIEWED} onClick={confirmOrder}>{progress||(fund?'同意协议并申购':'确认下单')}</button></article>
}
const labels:Record<string,string>={recorded:'已记录',sent:'正在核对结果',unknown:'正在核对结果',pending:'等待成交',partial:'部分成交',filled:'已成交',rejected:'被拒绝',cancelled:'已撤销',expired:'已过期',mismatch:'持仓不一致，请处理'}
const receiptHelp:Record<string,string>={
 pending:'订单尚未成交。可在策略页核对挂单。',partial:'余量仍可能成交，请同时核对挂单和已成交部分的止损。',
 filled:'成交已确认，请在策略页核对保护单是否生效。',rejected:'请先核对拒绝原因，修正后重新生成草稿。',
 cancelled:'撤销仅针对未成交部分。请核对已成交数量。',expired:'委托已过期，请核对最终成交量和持仓。',
 unknown:'平台未确认结果，请核对订单记录，不要重复下单。',mismatch:'请先核对平台持仓和保护单，不要重复下单。'
}
export function OrderStatus({report:r}:{report:Report}){
 return <article role="status" className="trade15-card"><strong className={'receipt15 '+r.state}>{labels[r.state]??'等待核实'}</strong><h2>{r.symbol}</h2>
 <dl><dt>成交数量</dt><dd>{r.quantity}</dd><dt>成交均价</dt><dd>{r.price}</dd></dl>
 <p>{r.stop??receiptHelp[r.state]??(['unknown','sent','mismatch'].includes(r.state)?'请核对平台记录，不要重复下单。':'请到策略页核对委托及保护状态。')}</p></article>
}

function PriceLevels({price,stop,take}:{price:string;stop:string;take?:string}){
 const levels=[['止损',stop],['参考价',price],...(take?[['止盈',take]]:[])]
 levels.sort((a,b)=>Number(a[1])-Number(b[1]))
 return <div className="levels15">{levels.map(([label,value])=><span key={label}>{label}<strong>{value}</strong></span>)}</div>
}
export function PlatformOrder({client,draft,rev,spot,requested,source,stopHint}:{stopHint?:'required'|'suggested';client:TradeClient;requested?:string;source?:string;spot?:boolean;draft:string;rev:number}){
 const [card,review]=useState<any>(),[tradeNotice,note]=useState(''),[busy,lock]=useState(false)
 const [channels,setChannels]=useState<Platform[]>([])
 const [choice,choose]=useState<Platform>()
 useEffect(()=>{
  let active=true
  client('status').then((rows:State[])=>{if(active)setChannels(rows.filter(s=>s.environments.includes('demo')&&(!requested||requested===s.platform)).map(s=>s.platform))}).catch(()=>{if(active)note('无法核对开通状态')})
  return ()=>{active=false}
 },[client,requested])
 const platform=choice??channels.find(p=>p===source)??channels[0]
 const name=platform?sources[platform].name:''
 const pending=useRef(false)
 const [amend,enter]=useState(''),[drift,flag]=useState(false)
 const base=useRef<number>(0)
 const value=amend.trim()?Number(amend):undefined
 const invalid=value===undefined?stopHint==='required':!(value>0&&value<100)
 useEffect(()=>{
  if(!card)return
  const id=setInterval(()=>void run('preview',true),3000)
  return ()=>clearInterval(id)
 },[card,platform,amend])
 async function run(op:'preview'|'submit',refresh=false){
  if(invalid||pending.current)return
  pending.current=true;lock(true);if(!refresh)note('正在核对'+name+(spot?'现货':'合约'))
  try{
   let timer:ReturnType<typeof setTimeout>|undefined
   if(op==='submit')timer=setTimeout(()=>note('正在核对结果，请勿重复提交'),10000)
   const data=await client(op,{platform,environment:'demo',draft,rev,stopPct:value,hash:card?.hash}).finally(()=>clearTimeout(timer))
   if(op==='preview'){
    const price=Number(data.reference??data.price)
    if(!refresh)base.current=price
    flag(base.current>0&&Math.abs(price/base.current-1)>0.005)
    review(data);note('报价每 3 秒刷新，确认时按最近报价核对。')
   }
   else{review(undefined);note(data.state==='scheduled'?'策略已登记，请在策略页查看运行记录':labels[data.state]??'请核对平台订单')}
  }catch(e){review(undefined);note(typeof e==='string'?e:'请检查开通状态和最新草稿，勿重复提交')}
  finally{pending.current=false;lock(false)}
 }
 if(!platform)return <p>{tradeNotice||'请先在设置的交易中开通'+(requested?sources[requested as Platform]?.name??'指定平台':'平台模拟')}</p>
 return <div className="trade15-card">
  <b>{name}{!requested&&!choice?'（默认）':''} · {spot?'现货':'U 本位合约'}</b> <strong className="demo">平台模拟</strong>
  {stopHint&&<label>{stopHint==='suggested'?'AI 建议 · 可改为止损比例':'合约须先确定止损，可请 Agent 根据行情建议'}<input aria-label="修改止损比例" disabled={busy} value={amend} inputMode="decimal" onChange={e=>{enter(e.target.value);review(undefined);note('请重新核对')}}/>%</label>}
  {card&&<p>{drift&&<strong role="alert">价格变动超过 0.5% · </strong>}{card.reference&&<>当前价 {card.reference} · {card.tolerance===10?'仅按指定限价或更优价格，限价偏离上限 10%':'市价按 0.5% 保护价取整，委托价偏离最新行情超过 1% 不提交'}</>}</p>}
  {channels.length>1&&<select aria-label="下单平台" disabled={busy} value={platform} onChange={e=>{choose(e.target.value as Platform);review(undefined);note('请重新核对')}}>{channels.map(p=><option key={p} value={p}>{sources[p].name}</option>)}</select>}
  {card&&<><h3>{card.symbol} · {card.summary}</h3><div className="k7 risk15"><span>止损时预计亏损<strong>{card.loss}</strong></span><span>名义金额<strong>{card.cost}</strong></span></div>
   {card.stopLevel?<PriceLevels price={card.price} stop={card.stopLevel} take={card.takeProfit}/>:<p>价格 {card.price}</p>}
   <dl><dt>数量</dt><dd>{card.quantity}</dd>
   {card.remaining!==undefined&&<><dt>预估剩余额度</dt><dd>{card.remaining==null?'待核对':card.remaining+' USDT / USDC'}</dd></>}</dl>
   {card.remaining!==undefined&&<small>按本笔估算总投入剩余额度。负数表示超限，此处不代表账户余额。</small>}
   {card.quoteUntil&&<p>报价有效至 {new Date(card.quoteUntil).toLocaleTimeString('zh-CN',{hour12:false})}（本机时间）</p>}
   {card.note&&<p>{card.note}</p>}
   <p>{spot&&!card.stopLevel?<strong className="tc-danger" style={{color:'#ae2424'}}>没有止损，最多损失全部本金</strong>:<>{spot&&platform==='hyperliquid'?'止损在本机':'止损在'+name}，{card.stop}</>}。预计损失 {card.loss}。</p><p>{card.maximum}</p>
   {card.takeProfit&&<p>止盈 {card.takeProfit}</p>}{card.warning&&<p>{card.warning}</p>}</>}
  <p role="status">{tradeNotice}</p>
  <button className="tc-primary" disabled={busy||invalid} onClick={()=>void run(card?'submit':'preview')}>{card?'确认在'+name+'模拟下单':'核对平台模拟单'}</button>
  {!LIVE_REVIEWED&&<button disabled>实盘 · 完成代码复查后开放</button>}
 </div>
}
export function PlatformRecords({client,events}:{client:TradeClient;events:boolean}){
 const [data,save]=useState<any>(),[warning,warn]=useState(''),[busy,working]=useState(false)
 const update=()=>client('history').then(save).catch(()=>warn('平台委托暂时无法核对'))
 useEffect(()=>{void update();const t=setInterval(update,3000);return ()=>clearInterval(t)},[client])
 const [decision,ask]=useState<Decision>()
 const guard=useRef(false)
 function control(op:'halt'|'resume'|'manage',body:{strategy?:string;op?:string;value?:string},label:string){
  if(busy||guard.current)return
  const s=data.strategies.find((x:any)=>x.id===body.strategy)
  const stop=body.op==='stop'||body.op==='close'?body.op:undefined
  const title=stop?'停止 '+s.symbol:body.op==='changeStop'?'修改止损':label.split(/[，？]/)[0]
  const details=s?['持仓 '+s.quantity+' '+s.symbol+(s.floating!=null?'，浮动盈亏 '+s.floating:''),
    '当前止损 '+(s.stop||'未设置')+(s.mark?'，上次核对价 '+s.mark:'')]:[]
  const reversal=body.op==='adopt'&&s.mismatch?.held?.startsWith('-')
  ask({title,stop,details,message:reversal?'原方向的策略将停止，只为反向持仓设置止损。请确认方向和数量。保护无法挂出时可能紧急平仓。':stop?'请选择持仓的处理方式。':label,danger:!!stop||op==='halt'||body.op==='cancel',
   initial:reversal?'':body.op==='changeStop'?s.stop:undefined,confirmText:stop?'停止策略':'确认',accept:async value=>{
    if(guard.current)return
    guard.current=true;working(true);warn('')
    try{
     const payload=reversal?{...body,value:body.value+'|'+value}:stop?{...body,op:value}:body.op==='changeStop'?{...body,value}:body
     await client(op,payload)
     await update()
    }catch(e){warn(typeof e==='string'?e:'请核对平台状态')}
    finally{guard.current=false;working(false)}
   }})
 }
 if(!data?.strategies?.length&&!data?.halt)return <p className="tc-empty">{warning||(data?'暂无平台模拟记录':'正在读取平台委托…')}</p>
 return <section className="trade15" id="platform-orders">
  {decision&&<DecisionDialog choice={decision} onClose={()=>ask(undefined)}/>}
  <header><b>平台模拟 · {events?'订单记录':'交易策略'}</b>
   {!events&&<button disabled={busy} onClick={()=>void control(data.halt?'resume':'halt',{},data.halt?'允许新策略开仓？不会自动重启已停止的策略。':'暂停所有新开仓、撤开仓挂单并保留保护？')}>{data.halt?'允许新开仓':'暂停全部'}</button>}</header>
  {data.unverified&&<p role="alert">需要你处理 · 账户验证失败，已暂停开仓。下方是上次核对时的成交与挂单，止损状态可能已变化。请在平台核对持仓、挂单和保护单，并检查凭证、权限及 IP 限制。</p>}
  {warning&&<p role="alert">{warning}</p>}
  {data.strategies.map((s:any)=><details key={s.id} id={'order-'+s.id} open>
   <summary>{s.symbol} · {sources[s.platform as Platform].name}{s.market==='spot'?'现货':'合约'} · {s.state} · 止损 {s.stop}</summary>
   {s.exit&&<p>{s.exit.reason} · {s.exit.avg?'成交均价 '+s.exit.avg+'，手续费 '+s.exit.fee:'成交明细待核对'}</p>}
   {s.program&&<p>{s.program} · 已处理 {s.steps} 次</p>}
   {s.local&&<p role="alert">本机监控止损，退出软件、休眠或断网时没有保护。</p>}
   {s.remainder&&<p>未卖出的零头 {s.remainder} {s.symbol} 低于交易步长，仍在平台账户。</p>}
   {s.orders.map((r:any)=><p key={r.id}>{({open:'开仓',cancel:'撤单',protect:'止损',reduce:'减仓'} as Record<string,string>)[r.purpose]} · {labels[r.state]}　{r.filled} @ {r.average}　手续费 {r.fee} {s.platform==="hyperliquid"?"USDC":"USDT"}{r.baseFee&&'（已折算，实际扣 '+r.baseFee+' '+s.symbol+'）'}
    {r.purpose==='open'&&['pending','partial'].includes(r.state)&&!events&&<button disabled={busy} onClick={()=>void control('manage',{strategy:s.id,op:'cancel',value:r.id},'撤销这笔挂单？')}>撤单</button>}</p>)}
   {!events&&s.state!=='已结束'&&<>
    {s.program&&['运行中','已暂停'].includes(s.state)&&<button disabled={busy} onClick={()=>void control('manage',{strategy:s.id,op:s.state==='运行中'?'pause':'continue'},s.state==='运行中'?'暂停策略并保留止损？':'核对持仓后继续？')}>{s.state==='运行中'?'暂停策略':'继续策略'}</button>}
    {s.blocked&&<><b>需要你处理</b><button disabled={busy} onClick={()=>control('manage',{strategy:s.id,op:'retry'},'重试上次未确认的操作？')}>重试</button></>}
    {(s.mismatch||s.blocked)&&<><p>持仓不一致 · 本机 {s.quantity} · 平台 {s.mismatch?.held??'待核对'}</p>
     <button disabled={busy} onClick={()=>control('manage',{strategy:s.id,op:'adopt',value:s.mismatch?.held},'以平台为准，核对数量并按剩余持仓更新止损？')}>以平台为准</button></>}
    {s.stop&&<button disabled={busy} onClick={()=>control('manage',{strategy:s.id,op:'changeStop'},'新止损价须在现价和旧止损价之间。')}>改止损</button>}
    <button disabled={busy} onClick={()=>void control('manage',{strategy:s.id,op:'stop'},'停止开仓，保留现有止损？')}>停止</button>
    <button disabled={busy} onClick={()=>void control('manage',{strategy:s.id,op:'close'},'撤销开仓挂单，平掉本策略的模拟持仓？')}>停止并平仓</button>
   </>}
  </details>)}
 </section>
}
