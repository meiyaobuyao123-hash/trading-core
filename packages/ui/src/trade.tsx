import {displayMoney,pnlText,amount} from './format.js'
import React,{useEffect,useState,useRef} from 'react'
import {venues,defaults,ceilings,type Platform,type Environment,type Group} from '../../core/src/trade/limits.js'
import {Ticket,Field,Risk,Code,PriceStrip,Pick,elapsed} from './ticket.js'
import {Mark} from './connections.js'
import {sources} from '../../core/src/registry.js'

type State={platform:Platform;ready:Environment[];environments:Environment[];used?:string;day?:string;livePhase?:'verified'|'deleting';phase?:'verified'|'deleting'}
type Budget={used:string;remaining?:string;limit?:number;pnl:string;byVenue:Partial<Record<Platform,string>>}
type Review={platform:Platform;environment:Environment;symbol:string;summary:string;cost:string;loss:string;stop:string;hash:string;isDefault?:boolean;agreements?:string[]}
type Report={state:string;symbol:string;quantity:string;price:string;stop?:string}
import {FundDesk} from './fund-trading.js'
export type TradeClient=(op:'fund'|'stock'|'readCaps'|'setCaps'|'status'|'diagnostics'|'authorize'|'renew'|'limits'|'check'|'test'|'confirm'|'disable'|'orders'|'history'|'halt'|'resume'|'submit'|'preview'|'manage',params?:unknown)=>Promise<any>
const detail={hyperliquid:'永续与现货，API 钱包',binance:'现货与 U 本位合约，本机密钥',okx:'现货与 USDT 永续',futu:'港股与美股，登录 OpenD 后使用',fund:'场外基金申购与赎回'}
const tips={hyperliquid:'到官方 API 页面创建专用钱包。不要使用主钱包私钥。现货由本机监控止损，Mac 必须保持运行。',binance:'先开通模拟合约账户，再创建专用模拟凭证。仅支持单向持仓、单币种保证金。这里只填写模拟凭证。',okx:'在全球站创建读取和交易权限，使用买卖模式。未绑定 IP 的密钥可能因闲置失效。',futu:'只连接 127.0.0.1 的 OpenD。平台模拟由本机保护，实盘解锁由你在 OpenD 中操作。',fund:'请在同花顺 App 扫码。每一笔申购、赎回都需单独确认。'}
const tradeLimitLabels=['单笔金额','总投入','单日亏损','杠杆倍数','同时运行策略数']
const units={crypto:'USDC / USDT',US:'美元',HK:'港元',fund:'人民币'}
const blank=()=>venues.map(platform=>({platform,ready:[],environments:[]} as State))
export async function switchToLive(client:TradeClient,ask:(v:Decision)=>void,apply:()=>void){
 const {values}=await client('readCaps')
 if(!Array.isArray(values)||values.length!==5||!values.every(n=>Number.isFinite(n)&&n>0))throw Error('限额未核对')
 ask({title:'切换至实盘',message:'实盘，使用真实资金。切换后仍须在确认卡上确认，行情波动可能造成损失。',details:values.slice(0,3).map((v,i)=>tradeLimitLabels[i]+' '+v+' USDC / USDT'),confirmText:'切换至实盘',danger:true,accept:apply})
}
const mode=(e:Environment)=>e==='live'?'实盘，使用真实资金':'平台模拟'
function Limits({client,groups,save,busy}:{client:TradeClient;groups:Group[],save:(v:unknown)=>void,busy:boolean}){
 const [vals,set]=useState(()=>groups.map(k=>defaults[k].map(String)))
 const [ready,enable]=useState(groups[0]!=='crypto')
 useEffect(()=>{
  let active=true
  if(!ready)void client('readCaps',{}).then(x=>{if(active&&x?.values){set([x.values.map(String)]);enable(true)}}).catch(()=>{})
  return ()=>{active=false}
 },[client,ready])
 const valid=ready&&vals.every((row,i)=>row.every((x,j)=>/^\d+(\.\d+)?$/.test(x)&&+x<=ceilings[groups[i]][j]&&(+x>0||!ceilings[groups[i]][j])&&(j<3||Number.isInteger(+x))))
 return <>{groups.map((k,i)=><fieldset key={k}><legend>{units[k]}</legend>
 {k==='crypto'&&<p>USDC 和 USDT 按 1 比 1 计入同一个限额。</p>}
 {tradeLimitLabels.map((label,j)=>ceilings[k][j]&&(j!==3||k==='crypto')?<label key={j}>{label}<input inputMode="decimal" value={vals[i][j]} onChange={ev=>set(vals.map((row,n)=>n===i?row.map((v,m)=>j===m?ev.target.value:v):row))}/><small>这一版最高 {ceilings[k][j]}</small></label>:null)}</fieldset>)}
 <button className="b7 p tc-primary" disabled={busy||!valid} onClick={()=>save(groups.map((group,i)=>({group,limits:vals[i].map(Number)})))}>保存限额</button></>
}
export type Decision={partial?:{qty:string;symbol:string;pnl?:string};title:string;message:string;cancelText?:string;confirmText:string;details?:string[];alternate?:string;other?:()=>void;danger?:boolean;initial?:string;stop?:'stop'|'close';simulation?:boolean;spotPaper?:boolean;levels?:[string,unknown][];accept:(value:string)=>void}
export function DecisionDialog({choice,onClose}:{choice:Decision;onClose:()=>void}){
 const ref=useRef<HTMLDialogElement>(null)
 const [value,setValue]=useState(choice.stop??choice.initial??'')
 const sent=useRef(false)
 useEffect(()=>{const d=ref.current!;d.showModal();return ()=>d.close()},[])
 const valid=choice.partial?(/^\d+(?:\.\d+)?$/.test(value)&&Number(value)>0&&Number(value)<100):choice.initial==null||(/^\d+(?:\.\d+)?$/.test(value)&&Number(value)>0&&value!==choice.initial)
 return <dialog ref={ref} className="c7 cf dg decision33" aria-label={choice.title} onCancel={onClose}>
  <div style={{padding:'22px 22px 0',flex:1}}>
   <h2 className="f18 b6">{choice.title}</h2>
   <div className="su" style={{marginTop:8,display:'grid',gap:14}}>
    <p>{choice.message}</p>
    {choice.details?.map((s,i)=><p key={i} className={s.startsWith('实盘，使用真实资金')?'band15 live':undefined}>{s}</p>)}
    {choice.levels&&<PriceStrip levels={choice.levels}/>}
     {choice.partial&&<>
     <div style={{display:'flex',gap:6}}>{[25,50,75].map(n=><button key={n} type="button" className={'b7 '+(Number(value)===n?'p':'')} onClick={()=>setValue(String(n))}>{n}%</button>)}</div>
     <label>自定义比例（%）<input aria-label="减仓比例" value={value} inputMode="decimal" onChange={e=>setValue(e.target.value)}/></label>
     {valid&&<p>预计卖出 {+(Number(choice.partial.qty)*Number(value)/100).toPrecision(8)}，剩余 {+(Number(choice.partial.qty)*(100-Number(value))/100).toPrecision(8)} {choice.partial.symbol}。{choice.partial.pnl!=null?'预计盈亏 '+(Number(choice.partial.pnl)*Number(value)/100).toFixed(2)+'。':''}以平台步长和成交为准。</p>}
    </>}
    {choice.initial!=null&&!choice.partial&&<label>{choice.initial===''?'反向仓位的新止损价':'新止损价，只能收紧'}<input autoFocus inputMode="decimal" aria-label="新止损价" value={value} onChange={e=>setValue(e.target.value)}/></label>}
    {choice.stop&&(['stop','close'] as const).map(op=><button type="button" key={op} className={'op'+(op===value?' on':'')} aria-pressed={op===value} onClick={()=>setValue(op)}>
     <i/><span className="co"><b className="b6">{op==='stop'?'停止并保留持仓':choice.simulation?'停止并平仓（模拟）':'停止并平仓'}</b>
     <span className="f13">{op==='stop'?(choice.spotPaper?'撤销剩余模拟委托，停止本机止损保护':'撤销开仓挂单，保留已有止损'):'撤销开仓挂单，按市价平掉本策略的持仓'}</span></span></button>)}
   </div>
  </div>
  <div className="cff" style={{justifyContent:'flex-end',border:0,marginTop:4}}>
   <button type="button" className="b7 g" onClick={onClose}>{choice.cancelText??'取消'}</button>
   {choice.alternate&&<button className="b7" onClick={()=>{onClose();choice.other?.()}}>{choice.alternate}</button>}
   <button type="button" className={'b7 '+(choice.danger?'d':'p')} disabled={!valid} data-decision="accept" onClick={()=>{
    if(sent.current||!valid)return
    sent.current=true;onClose();choice.accept(value)
   }}>{choice.simulation&&value==='close'?'确认模拟平仓':choice.confirmText}</button>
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
 const [ages,setAges]=useState<{platform:Platform,environment:Environment,days:number}[]>([])
 const readBudget=()=>{
  const request=++sequence.current
  client('history').then(result=>{if(request===sequence.current){setAges(result.age??[]);setBudget(result.budget??undefined)}})
   .catch(()=>{if(request===sequence.current){setAges([]);setBudget(undefined)}})
 }
 const refresh=()=>client('status').then(async x=>{
  const [stock,fund]=await Promise.all([client('stock',{step:'state'}).catch(()=>undefined),client('fund',{step:'state'}).catch(()=>undefined)])
  setRows((x as State[]).map(r=>r.platform==='futu'&&stock?.connected?{...r,environments:[stock.environment]}:r.platform==='fund'&&fund?.caps?{...r,environments:['live']}:r));readBudget();setTradeMessage('')}).catch(()=>{sequence.current++;setBudget(undefined);setTradeMessage('交易状态未能核对，开通已暂停。')})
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
 async function disable(rows:State[],title:string,only?:Environment){
  const targets=rows.flatMap(r=>(only?[only]:r.environments).map(e=>({...r,env:e})))
  if(guard.current||!targets.length)return
  working(true);guard.current=true;report([])
  try{
   const h=await client('history')
   const details=targets.map(row=>{
    const positions=h.strategies.filter((s:any)=>s.platform===row.platform&&s.environment===row.env&&s.state!=='已结束')
    return mode(row.env)+' · '+sources[row.platform].name+' · '+(positions.map((s:any)=>(s.quantity??'数量待核对')+' '+s.symbol+'，'+(s.protections==null?'保护状态待核对':'止损 '+s.protections+' 张')+'，挂单 '+(s.orders?.filter((o:any)=>['pending','partial','sent','unknown'].includes(o.state)).length??'待核对')+' 张'+(s.local?'（本机保护将失效）':'')).join('、')||'未记录持仓，止损 0 张')
   })
   ask({title,details,confirmText:'确认停用',danger:true,message:'以下为本机记录。请先到平台核对持仓和试单。停用将撤销开仓挂单，保留平台止损，删除本机交易凭证后无法再撤单。',accept:async()=>{
    if(guard.current)return
    guard.current=true;working(true);select(undefined)
    const messages:string[]=[]
    try{
     for(const row of targets){
      let ok=false
      try{if(row.platform==='fund')ok=!(await client('fund',{step:'disable'})).caps
      else if(row.platform==='futu')ok=(await client('stock',{step:'disable'})).connected===false
      else ok=(await client('disable',{platform:row.platform,environment:row.env,body:row.env}))?.ok===true}catch{}
      messages.push(mode(row.env)+' · '+sources[row.platform].name+(ok?' · 已停用':' · 未确认，请到平台核对'))
      report([...messages])
     }
     await refresh()
    }finally{working(false);guard.current=false}
   }})
  }catch{setTradeMessage('无法核对持仓，未停用，请重试。')}
  finally{working(false);guard.current=false}
 }
 const count=rows.filter(x=>x.environments.length).length
 const wizard=useRef<HTMLDialogElement>(null)
 const steps=['选择平台','授权','自动检查','设置限额','试一单']
 useEffect(()=>{
   if(!platform||!wizard.current)return
   const modal=wizard.current
   if(!modal.open)modal.showModal()
   return ()=>modal.close()
 },[platform])
 const cancel=()=>{if(!guard.current){select(undefined);preview(undefined);setTradeMessage('')}}
 const [funds,showFunds]=useState(false)
 const [stocks,showStocks]=useState(false)
 const enter=(p:Platform)=>{if(p==='fund'||p==='futu')select(undefined);if(p==='fund'){showFunds(true);return}if(p==='futu'){showStocks(true);return}select(p);go(0);environment('demo');preview(undefined);setTradeMessage('')}
 const next=(e:Environment='demo')=>{
  const phase=e==='live'?selected?.livePhase:selected?.phase
  if(!selected?.ready.includes(e)||phase==='deleting')return
  environment(e);go(phase==='verified'?2:1)
 }
 return <section id="pref-交易" tabIndex={-1} className="trade15 g7">
  {funds&&<FundDesk client={client} close={()=>{showFunds(false);void refresh()}}/>}
  {stocks&&<StockDialog client={client} close={()=>{showStocks(false);void refresh()}}/>}
  {choice&&<DecisionDialog choice={choice} onClose={()=>ask(undefined)}/>}
  <header className="k7 sb budget15" title="平台模拟 · 本机账本含挂单和最近浮盈亏，USDT 和 USDC 按 1:1 合计">
   <div className="fx">
    <div className="co"><span className="f13">已开通</span><b className="b6">{count} / 5 个平台</b></div>
    <div className="co"><span className="f13">占用本金</span><b className="b6">{budget?displayMoney(budget.used)+(budget.limit!=null?' / ' +displayMoney(budget.limit):'')+' USDC':'待核对'}</b></div>
    <div className="co"><span className="f13">今日盈亏</span><b className="b6">{budget?displayMoney(budget.pnl)+' USDC':'待核对'}</b></div>
   </div>
   <button className="b7 w" disabled={busy||!count} onClick={()=>void disable(rows.filter(r=>r.environments.length),'停用全部交易')}>停用全部交易</button>
  </header>
  <article className="c7 venue-list74">{rows.map(row=>{
    const enabled=!!row.environments.length
    return <main className="ro12 c13" data-trade-platform={row.platform} key={row.platform}>
     <Mark id={row.platform}/><div className="co"><b className="b6">{sources[row.platform].name}</b>
     {['binance','okx','hyperliquid'].includes(row.platform)&&row.environments.map(e=><button className="b7 o" disabled={busy} key={'rotate-'+e} onClick={()=>ask({
      title:'更换 '+sources[row.platform].name+' · '+mode(e)+' Key',message:'在系统窗口填写同一账户的新凭证。核对通过前保留原凭证。切换后请在平台撤销旧凭证。',confirmText:'更换 Key',cancelText:'稍后处理',accept:async()=>{
       working(true)
       try{await client('renew',{platform:row.platform,environment:e});await refresh();setTradeMessage('已核对同一账户并更换凭证。请在平台撤销旧凭证。')}
       catch{setTradeMessage('未能完成更换。请保留原凭证，核对账户和授权后再试。')}finally{working(false)}
      }
     })}>{mode(e)} · 更换 Key</button>)}
     {ages.filter(a=>a.platform===row.platform).map(a=><span key={'age-'+a.environment} className="f12 su">{mode(a.environment)} · {a.platform==='hyperliquid'?'API 钱包剩余 '+a.days+' 天':'距上次使用 '+a.days+' 天'}</span>)}
     {(row.ready.includes('live')||row.environments.includes('live'))&&(['demo','live'] as const).map(e=><span className={'band15 '+e} key={e}>{mode(e)} · {row.environments.includes(e)?'已开通':(e==='live'?row.livePhase:row.phase)==='verified'?'待试单':'未开通'}</span>)}<span className="f13 su">{detail[row.platform]}</span></div>
     <span className="fx f13 nw" title={budget?.byVenue[row.platform]?'平台模拟占用 '+budget.byVenue[row.platform]:undefined}>
      <i className={'dot dot15 '+(enabled?'on':row.phase==='verified'?'warn':'off')} aria-hidden="true"/>
      {enabled?row.environments.map(mode).join('、'):row.phase==='verified'?'待试单':row.phase==='deleting'?'停用中':'未开通'}</span>
     <button className={'b7'+(enabled?'':' o')} disabled={busy} onClick={()=>enter(row.platform)}>{(row.phase??row.livePhase)==='verified'?'继续开通':(row.phase??row.livePhase)==='deleting'?'继续停用':enabled?'管理':'开通'}</button>
    </main>
  })}</article>
  <section className="c7 sb fund74"><div className="fx"><Mark id="ths"/><div className="co"><b className="b6">同花顺 A 股</b><span className="f13 su">没有面向个人的下单接口，仅提供行情与提醒</span></div></div><span className="t7">仅行情</span></section>
  <p className="f13 su">停用后立即停止发单，撤销会增加持仓的挂单，保留已挂的止损。</p>
  {results.map(s=><p role="status" key={s}>{s}</p>)}
  {error&&!platform&&<p role="alert">{error}<DiagnosticExport client={client} copy/></p>}
  {platform&&selected&&<dialog ref={wizard} className="ov7 onboard15" aria-label="开通交易" onCancel={e=>{e.preventDefault();cancel()}}>
   <div className="c7 mo">
    <div className="mst"><p className="b6 f18">开通交易</p>{step>0&&<strong className={'band15 '+env}>{mode(env)}</strong>}
     <ol>{steps.map((v,i)=><li key={v} className={step===i?'on':step>i?'ok':''}>
      <button disabled={busy||i>=step||!!review} aria-current={step===i?'step':undefined} onClick={()=>go(i)}><i>{i+1}</i>{v}</button>
     </li>)}</ol>
     <p className="f13" style={{marginTop:'auto'}}>{env==='live'?'实盘会动用真实资金。':'默认平台模拟。'}<br/>凭证保留在本机。</p>
    </div>
    <div className="mbd"><h2 className="mh">{step? sources[platform].name+' · '+steps[step]:'选择平台'}</h2>
     <div className="scroll74">
     {step===0?<><div className="xs">{rows.map(r=><button key={r.platform} className={'xo'+(r.platform===platform?' on':'')} aria-pressed={r.platform===platform} onClick={()=>enter(r.platform)}>
       <Mark id={r.platform}/><b className="b6">{sources[r.platform].name}</b><span className="f12 su">{{hyperliquid:'API 钱包',binance:'本机密钥',okx:'Key、Secret、口令',futu:'本机 OpenD',fund:'App 扫码'}[r.platform]}</span>
      </button>)}</div>
      <div className="nt11 fx"><button className="b7 o" disabled={!selected.ready.includes('demo')||selected.phase==='deleting'} onClick={()=>next()}>平台模拟</button>
      {selected.ready.includes('live')?<button className="b7 d" disabled={busy||selected.livePhase==='deleting'} onClick={()=>next('live')}>实盘，使用真实资金</button>:!selected.environments.includes('live')&&<button className="b7" disabled>实盘 · 请先核对授权</button>}</div>
      {!selected.ready.length&&!selected.environments.length&&<p className="f13 su">{platform==='fund'?'请先在连接页扫码。':platform==='futu'?'请先打开 OpenD，选择账户。':'请先在连接页核对该平台。'}</p>}
      {selected.livePhase&&<button className="b7 d" disabled={busy} onClick={()=>void disable([selected],'删除实盘凭证','live')}>删除实盘凭证</button>}
      {selected.phase&&<button className="b7 d" disabled={busy} onClick={()=>void disable([selected],'删除平台模拟凭证','demo')}>删除平台模拟凭证</button>}
      {selected.environments.map(v=><button className="b7 d" key={v} disabled={busy} onClick={()=>void disable([selected],'停用'+sources[selected.platform].name,v)}>停用{mode(v)}</button>)}</>:
      step===1?<><p>{env==='live'&&platform==='binance'?'仅使用专用 Ed25519 凭据，勾选读取和所需交易权限，关闭提现，设置 IP 白名单。':tips[platform]}</p><p className="nt11">只输入{sources[platform].name}的{env==='live'?'实盘':'模拟'}凭证。请在系统安全窗口中填写，切勿粘贴到聊天中。</p></>:
      step===2?<ol className="pg7">{['核对'+mode(env)+'权限','验证账户和持仓模式','核对是否允许挂止损'].map(t=><li key={t}><i/>{t}</li>)}</ol>:
      step===3?<Limits client={client} groups={platform==='fund'?['fund']:platform==='futu'?['HK','US']:['crypto']} save={data=>run('limits',data)} busy={busy}/>:
      platform==='fund'?<p>首笔申购需要你确认</p>:review?<OrderReview client={client} review={review} recover={()=>{preview(undefined);void run('test')}} onDone={()=>{void refresh();preview(undefined);select(undefined)}}/>:<p>{env==='live'?'确认后将用真实资金买入最小数量，挂止损并平仓，可能有手续费和滑点。':'先获取一张最小限价试单。核对并确认后，使用模拟账户试挂并撤销。'}</p>}
      {error&&<p role="alert">{error}<DiagnosticExport client={client} copy/></p>}
     </div>
     <div className="action74">
      <button className="b7 g" disabled={busy} onClick={cancel}>取消</button>
      <button className="b7" disabled={!step||busy||!!review} onClick={()=>{go(step-1);setTradeMessage('')}}>上一步</button>
      {step===0?<button className="b7 p" disabled={!selected.ready.includes('demo')||selected.phase==='deleting'||busy} onClick={()=>next()}>下一步</button>:
       step===1?<button className="b7 p" disabled={busy} onClick={()=>run('authorize')}>打开系统安全窗口</button>:
       step===2?<button className="b7 p" disabled={busy} onClick={()=>run('check')}>检查权限和账户模式</button>:
       step===4&&!review&&platform!=='fund'&&<button className="b7 p" disabled={busy} onClick={()=>run('test')}>{error.startsWith('紧急：')?'再次处理':env==='live'?'查看实盘试单':'试挂最小限价单并撤销'}</button>}
     </div>
    </div>
   </div>
  </dialog>}
 </section>
}
export function OrderReview({client,review,onDone,recover}:{recover?:()=>void;client:TradeClient;review:Review;onDone?:()=>void}){
 const locked=useRef(false)
 const [progress,set]=useState(''),[status,update]=useState<Report>()
 async function confirmOrder(){
  if(locked.current)return
  locked.current=true;set('正在提交')
  const timer=setTimeout(()=>set('正在核对结果'),10000)
  try{const r=await client('confirm',{hash:review.hash,platform:review.platform,environment:review.environment});if(r?.done)onDone?.();if(r?.state)update(r);else set('正在核对结果')}
  catch(err){set(typeof err==='string'&&/^(紧急：|试单未通过)/.test(err)?err:'正在核对结果，请到平台核实，不要重复提交')}finally{clearTimeout(timer)}
 }
 const fund=review.platform==='fund',complete=!fund||(review.agreements?.length===3&&review.agreements.every(s=>/^https:\/\/trade\.5ifund\.com\//.test(s)))
 return status?<OrderStatus report={status}/>:<article className="trade15-card">
 <strong className={'band15 '+review.environment}>{mode(review.environment)}</strong>
 <h2>{review.symbol} · {review.summary}</h2><p>{sources[review.platform].name}{review.isDefault?'（默认）':''}</p>
 <div className="k7 risk15"><span>止损时预计亏损<strong>{review.loss}</strong></span><span>预计花费<strong>{review.cost}</strong></span></div>
 <dl><dt>下单平台</dt><dd>{sources[review.platform].name}</dd><dt>保护方式</dt><dd>{review.stop}</dd></dl>
 {fund&&complete&&review.agreements?.map((url,i)=><a key={i} href={url} target="_blank" rel="noopener noreferrer">{['基金合同','产品资料概要','风险揭示书'][i]}</a>)}
 {recover&&progress.startsWith('紧急：')&&<button type="button" className="b7 d" onClick={recover}>再次处理</button>}
 <button className="tc-primary" disabled={!complete||!!progress} onClick={confirmOrder}>{progress||(fund?'同意协议并申购':'确认下单')}</button></article>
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

export function PlatformOrder({client,draft,rev,spot,requested,source,onSending,leverage,stopHint,discard,edit,symbol='',detail='',limit=false,working=false}:{
 onSending?:(value:boolean)=>void;leverage?:number;stopHint?:'required'|'suggested';client:TradeClient;requested?:string;source?:string;spot?:boolean;draft:string;rev:number
 discard?:()=>void;edit?:()=>void;symbol?:string;detail?:string;limit?:boolean;working?:boolean
}){
 const [card,review]=useState<any>(),[tradeNotice,note]=useState(''),[busy,lock]=useState(false)
 const [available,setAvailable]=useState<State[]>([])
 const [env,setEnv]=useState<Environment>('demo'),[decision,ask]=useState<Decision>()
 const channels=available.filter(s=>s.environments.includes(env)).map(s=>s.platform)
 const [choice,choose]=useState<Platform>()
 useEffect(()=>{
  let active=true
  client('status').then((rows:State[])=>{if(active)setAvailable(rows.filter(s=>!requested||requested===s.platform))}).catch(()=>{if(active)note('无法核对开通状态')})
  return ()=>{active=false}
 },[client,requested])
 const platform=choice&&channels.includes(choice)?choice:channels.find(p=>p===source)??channels[0]
 const name=platform?sources[platform].name:''
 const pending=useRef(false)
 const [amend,enter]=useState(''),[drift,flag]=useState(false)
 const base=useRef<number>(0)
 const value=amend.trim()?Number(amend):undefined
 const invalid=value===undefined?stopHint==='required':!(value>0&&value<100)
 const [sent,finish]=useState(false)
 const [selection,selectTarget]=useState<string>()
 const [retry,retryQuote]=useState(0)
 const request=useRef(0)
 useEffect(()=>{
  const sequence=++request.current
  if(!platform||invalid||sent||working)return
  const tick=()=>{if(!pending.current&&request.current===sequence)void run('preview',base.current>0)}
  const start=setTimeout(tick,120)
  const id=setInterval(tick,3000)
  return ()=>{++request.current;clearInterval(id);clearTimeout(start)}
 },[platform,env,invalid,sent,working,amend,rev,draft,retry,selection])
 async function run(op:'preview'|'submit',refresh=false){
  if(!platform||invalid||sent||pending.current||working)return
  if(op==='submit'&&(!card?.hash||card.quoteUntil!=null&&Date.now()>=Number(card.quoteUntil))){
   review(undefined);note('报价已过期，请重新核对后确认。');retryQuote(n=>n+1);return
  }
  const sequence=request.current
  if(op==='submit')onSending?.(true)
  pending.current=true;lock(true);if(!refresh)note('正在核对'+name+(spot?'现货':'合约'))
  try{
   let timer:ReturnType<typeof setTimeout>|undefined
   if(op==='submit')timer=setTimeout(()=>note('正在核对结果，请勿重复提交'),10000)
   const data=await client(op,{platform,environment:env,draft,rev,selection,stopPct:value,hash:card?.hash}).finally(()=>clearTimeout(timer))
   if(sequence!==request.current)return
   if(op==='preview'){
    const price=Number(data.reference??data.price)
    if(!refresh)base.current=price
    flag(base.current>0&&Math.abs(price/base.current-1)>0.005)
    review(data);note('报价每 3 秒刷新，确认时按最近报价核对。')
   }
   else{finish(true);review(undefined);note(data.state==='scheduled'?'策略已登记，请在策略页查看运行记录':labels[data.state]??'请核对平台订单')}
  }catch(e){
   if(sequence===request.current){
    review(undefined)
    if(op==='submit')finish(true)
    note(typeof e==='string'?e:'请检查开通状态和最新草稿，勿重复提交')
   }
  }
  finally{pending.current=false;lock(false);if(op==='submit')onSending?.(false)}
 }
 const unit=platform==='hyperliquid'?'USDC':'USDT'
 const main=card?.symbol??symbol
 const failure=sent||!card&&!busy&&!invalid&&!!tradeNotice
 return <Ticket demo symbol={main} title={[main,detail||card?.summary].filter(Boolean).join(' ')}
  detail={name+' · '+(spot?'现货':platform==='binance'?'U 本位合约':'永续合约')+(!spot&&leverage?' · '+leverage+' 倍':'')} badge={mode(env)} discard={sent?undefined:discard} edit={sent?undefined:edit}
  disabled={!card?.hash||!platform||invalid||sent} busy={busy||working} action={sent?'请核对订单记录':'确认下单'} accept={()=>void run('submit')}>
   {decision&&<DecisionDialog choice={decision} onClose={()=>ask(undefined)}/>}
   {!sent&&available.some(s=>s.environments.includes('live'))&&<div className="fx">
    <button className="b7" disabled={busy||working||env==='demo'} onClick={()=>{setEnv('demo');choose(undefined);selectTarget(undefined);review(undefined);base.current=0}}>平台模拟</button>
    <button className="b7 d" disabled={busy||working||env==='live'} onClick={()=>void switchToLive(client,ask,()=>{setEnv('live');choose(undefined);selectTarget(undefined);review(undefined);base.current=0}).catch(()=>note('无法核对限额，保持平台模拟'))}>切换至实盘</button>
   </div>}
   {env==='live'&&<strong className="band15 live">实盘，使用真实资金{spot&&platform==='hyperliquid'?' · 止损由本机监控，Mac 关机、睡眠或断网时不生效':''}</strong>}
   {env==='live'&&card?.localTrigger&&<p>开仓由本机按价格触发。Mac 睡眠或软件退出时不开新仓，平台上的止损继续有效。</p>}
   {card?.options?.length>1&&<Pick label="目标策略" disabled={busy||sent} value={selection??''} items={card.options.map((v:any)=>[v.id,v.summary])} choose={id=>{review(undefined);selectTarget(id);base.current=0}}/>}
   {card?.target&&<><h3>{card.summary} · 策略 {card.target}</h3>
   <dl><Field label="现有数量">{card.held}</Field><Field label="减仓数量">{card.quantity}</Field><Field label="剩余数量">{card.left}</Field><Field label="预计盈亏">{card.pnl} {unit}</Field></dl><p>{card.note}</p></>}
   {card&&!card.options&&<Risk left="最坏亏损（估算）" right={(card.capital!=null?'本金':'名义金额')+' · '+unit} a={card.loss?'−'+(String(card.loss).match(/[0-9]+(?:[.][0-9]+)?/)?.[0]??card.loss):null} b={card.capital!=null?displayMoney(card.capital):String(card.cost).replace(/\s*(USDT|USDC)$/, '')} loss
    levels={[['止损',card.stopLevel],['委托',card.price],['止盈',card.takeProfit]]}/>}
   {drift&&<strong role="alert">价格变动超过 0.5% · 请重新核对</strong>}
   {!platform&&<p className="nt w">请先在设置的交易中开通{requested?sources[requested as Platform]?.name:'平台模拟'}</p>}
   {stopHint&&<label className="nt w">{stopHint==='suggested'?'AI 建议 · 可改为止损比例':'合约须先确定止损，可请 Agent 根据行情建议'}
    <input aria-label="修改止损比例" disabled={busy||sent} value={amend} inputMode="decimal" onChange={e=>{enter(e.target.value);review(undefined);note('请重新核对')}}/>%</label>}
   <dl>
   <Field label="下单平台">{channels.length>1?<Pick disabled={busy||sent} label="下单平台" value={platform} items={channels.map(p=>[p,sources[p].name])} choose={p=>{choose(p as Platform);selectTarget(undefined);base.current=0;review(undefined);note('请重新核对')}}/>:name}</Field>
   {card&&!card.options&&<>
    <Field label="数量">{card.quantity} {main}</Field>
    <Field label="止损">{card.stopLevel?(spot&&platform==='hyperliquid'?'本机监控，':'挂在'+name+'，')+card.stop:'未设置'}</Field>
    <Field label="止盈">{card.takeProfit}</Field>
    <Field label="有效期">{limit?'撤单前有效':'即时成交或取消'}</Field>
    {card.remaining!==undefined&&<Field label="确认后剩余额度">{card.remaining==null?'待核对':card.remaining+' '+unit}</Field>}
   </>}
   </dl>
   {card&&!card.options&&<>
    <p className="nt">{spot&&platform==='hyperliquid'?'Hyperliquid 现货由本机监控止损，睡眠期间无法执行。':'Mac 睡眠期间不补新单，已挂在平台上的止损继续有效。'}</p>
    {spot&&!card.stopLevel&&<p className="nt r">没有止损，最多损失全部本金</p>}
    <p className="nt">{card.summary}。止损时估算 {card.loss}。{card.maximum} {card.warning} {card.note}</p>
    {card.reference&&<p className="nt">当前价 {card.reference} · {card.tolerance===10?'仅按指定限价或更优价格，限价偏离上限 10%':'市价按 0.5% 保护价取整，委托价偏离最新行情超过 1% 不提交'}</p>}
    {card.quoteUntil&&<span className="f12 su">本次报价有效至 {new Date(card.quoteUntil).toLocaleTimeString('zh-CN',{hour12:false})}</span>}
   </>}
   <p className={failure?'nt w':'nt'} role="status">{tradeNotice}</p>
 </Ticket>
}
export function PnlTrend({series,days}:{series?:string[];days?:string[]}){
 const id=React.useId()
 if(!series||series.length<2)return null
 const numbers=series.map(Number)
 if(!numbers.every(Number.isFinite))return null
 const lo=Math.min(0,...numbers),hi=Math.max(0,...numbers)
 const y=(v:number)=>hi===lo?49:84.3-70.4*(v-lo)/(hi-lo)
 const base=y(0),last=y(numbers[numbers.length-1])
 const path=numbers.map((n,i)=>(i?'L':'M')+294*i/(numbers.length-1)+' '+y(n)).join('')
 return <svg viewBox="0 0 300 112" role="img" aria-label="每日累计盈亏">
  <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
   <stop offset="0" stopColor="#5B8CFF" stopOpacity=".42"/><stop offset="1" stopColor="#5B8CFF" stopOpacity="0"/>
  </linearGradient></defs>
  <path d={'M0 '+base+'H300'} stroke="white" strokeOpacity=".14"/>
  <path d={path+'L294 '+base+'L0 '+base+'Z'} fill={'url(#'+id+')'}/>
  <path d={path} fill="none" stroke="#7FA6FF" strokeWidth="2.2" strokeLinejoin="round"/>
  <circle cx="294" cy={last} r="4" fill="white"/>
  {days?.length===series.length&&<g fill="#98A3B8" fontSize={12}>
   <text x="0" y="108">{days[0].slice(5)}</text><text x="300" y="108" textAnchor="end">{days[days.length-1].slice(5)}</text>
  </g>}
 </svg>
}
export function PlatformRecords({restricted,client,events,go,env='demo'}:{env?:Environment;restricted?:boolean;go?:()=>void;client:TradeClient;events:boolean}){
 const [selected,pick]=useState(''),[ended,archive]=useState(false),[filter,choose]=useState('全部市场')
 const [data,save]=useState<any>(),[warning,warn]=useState(''),[busy,working]=useState(false)
 const update=()=>client('history').then(h=>{save({...h,strategies:h.strategies.filter((s:any)=>(s.environment??'demo')===env),budget:env==='live'?h.liveBudget:h.budget});warn('')}).catch(()=>warn('平台委托暂时无法核对'))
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
  const partial=body.op==='reduce'
  if(partial)details.unshift(s.platform+' · '+s.id)
  const reversal=body.op==='adopt'&&s.mismatch?.held?.startsWith('-')
  ask({title:env==='live'?mode(env)+' · '+title:title,stop,details,message:reversal?'原方向的策略将停止，只为反向持仓设置止损。请确认方向和数量。保护无法挂出时可能紧急平仓。':stop?'请选择持仓的处理方式。':label,danger:!!stop||op==='halt'||body.op==='cancel',
   ...(partial?{partial:{qty:s.quantity,symbol:s.symbol,pnl:s.floating}}:{}),levels:body.op==='changeStop'?[['旧止损',s.stop],['最近价',s.mark]]:undefined,initial:partial?'50':reversal?'':body.op==='changeStop'?s.stop:undefined,confirmText:stop?'停止策略':'确认',accept:async value=>{
    if(guard.current)return
    guard.current=true;working(true);warn('')
    try{
     const payload=partial?{...body,value:value+'|'+s.quantity+'|'+s.version}:reversal?{...body,value:body.value+'|'+value}:stop?{...body,op:value}:body.op==='changeStop'?{...body,value}:body
     await client(op,payload)
     await update()
    }catch(e){warn(typeof e==='string'?e:'请核对平台状态')}
    finally{guard.current=false;working(false)}
   }})
 }
 if(!data)return <p role="status">{warning||'正在读取平台委托…'}</p>
 const ledgerRows:any[]=data.strategies??[]
 const archived=(r:any)=>r.state==='已结束'
 const closed=ended||(!ledgerRows.some(s=>!archived(s))&&ledgerRows.length>0)
 const rows=ledgerRows.filter(s=>(events||archived(s)===closed)&&(filter==='全部市场'||sources[s.platform as Platform].name===filter))
 const current=rows.find(s=>s.id===selected)??rows[0]
 const budget=data.budget
 const title=(s:any)=>s.symbol+' '+(({single:'单笔',grid:'网格',twap:'分批',recurring:'定投',dca:'补仓',trailing:'移动止损',rule:'规则'} as Record<string,string>)[s.kind]??'委托')
 const controls=(s:any)=><>
    {s.funding!==undefined&&<p>已核对资金费　{s.funding} {s.platform==='hyperliquid'?'USDC':'USDT'}</p>}
   {s.fundingPending&&<p>资金费待核对</p>}
   {s.exit&&<p>{s.exit.reason} · {s.exit.avg?'成交均价 '+s.exit.avg+'，手续费 '+s.exit.fee:'成交明细待核对'}</p>}
   {s.program&&<p>{s.program} · 已处理 {s.steps} 次</p>}
   {s.local&&<p role="alert">本机监控止损，退出软件、休眠或断网时没有保护。</p>}
   {s.remainder&&<p>未卖出的零头 {s.remainder} {s.symbol} 低于交易步长，仍在平台账户。</p>}

   <div className="controls74">
   {!events&&s.state!=='已结束'&&<>
    {!(restricted&&s.state==='已暂停')&&s.program&&['运行中','已暂停'].includes(s.state)&&<button className="b7" disabled={busy} onClick={()=>void control('manage',{strategy:s.id,op:s.state==='运行中'?'pause':'continue'},s.state==='运行中'?'暂停策略并保留止损？':'核对持仓后继续？')}>{s.state==='运行中'?'暂停策略':'继续策略'}</button>}
    {s.blocked&&<><b>需要你处理</b><button className="b7" disabled={busy} onClick={()=>control('manage',{strategy:s.id,op:'retry'},'重试上次未确认的操作？')}>重试</button></>}
    {(s.mismatch||s.blocked)&&<><p className="nt w">持仓不一致 · 本机 {s.quantity} · 平台 {s.mismatch?.held??'待核对'}</p>
     <button className="b7" disabled={busy} onClick={()=>control('manage',{strategy:s.id,op:'adopt',value:s.mismatch?.held},'以平台为准，核对数量并按剩余持仓更新止损？')}>以平台为准</button></>}
    {s.stop&&Number(s.quantity)>0&&!(s.market==='spot'&&s.orders.some((order:any)=>order.purpose==='open'&&order.state==='filled'))&&<button className="b7" disabled={busy} onClick={()=>control('manage',{strategy:s.id,op:'changeStop'},'新止损价须在现价和旧止损价之间。')}>改止损</button>}
    {['perp','spot'].includes(s.market)&&Number(s.quantity)>0&&!s.mismatch&&<button className="b7" disabled={busy} onClick={()=>void control('manage',{strategy:s.id,op:'reduce'},'减仓，暂停新增仓位并撤销开仓挂单，剩余持仓继续按原设置保护。')}>减仓</button>}
    <button className="b7" disabled={busy} onClick={()=>void control('manage',{strategy:s.id,op:'stop'},'停止开仓，保留现有止损？')}>停止</button>
    <button className="b7" disabled={busy} onClick={()=>void control('manage',{strategy:s.id,op:'close'},'撤销开仓挂单，平掉本策略的持仓？')}>停止并平仓</button>
   </>}
   </div>
 </>
 const order=(s:any,r:any)=>{
  const live=!events&&!archived(s)
  const canCancel=live&&r.purpose==='open'&&['pending','partial'].includes(r.state)
  const cancelled=()=>control('manage',{strategy:s.id,op:'cancel',value:r.id},'撤销这笔挂单？已成交的部分仍在持仓中。')
  const unknown=['sent','unknown','recorded'].includes(r.state)
  const failed=['expired','rejected'].includes(r.state)
  const progress=Number(r.qty)>0?Math.min(1,Math.max(0,Number(r.filled)/Number(r.qty))):null
  const confirmed=s.protections>0&&!archived(s)&&s.stop&&Number(s.quantity)>0
  const category=({open:'开仓',cancel:'撤单',protect:'止损',reduce:'减仓'} as Record<string,string>)[r.purpose]
  return <article className="c7 cf order74" key={r.id}>
   <div className="cfh"><Mark id={s.platform}/><div className="co"><b className="b6">{s.symbol} {r.purpose==='open'&&r.side?(r.side==='sell'?'卖出':'买入'):category}</b><span className="f12 su">{sources[s.platform as Platform].name} {s.market==='spot'?'现货':'永续'}{r.qty?'，'+r.qty+' '+s.symbol:''}</span></div>
    <span className={'t7 '+(failed?'r':unknown?'a':r.state==='filled'?'g':'u')}>{labels[r.state]??'待核对'}</span></div>
   <div className="cfb">
    {unknown?<ol className="pg7"><li className="ok"><i/>已记录委托</li><li className="go"><i/>正在核对结果</li></ol>:
     <dl>{r.state==='partial'&&progress!=null&&Number.isFinite(progress)&&<>
       <div className="sb f13"><b>已成交 {r.filled}</b><span className="su">共 {r.qty}</span></div>
       <div className="fill74" role="progressbar" aria-label="成交进度" aria-valuenow={Math.floor(progress*100)}>
        {Array.from({length:40},(_,i)=><i className={i+1<=progress*40?'on':''} key={i}/>)}
       </div></>}
      {['pending','cancelled','expired'].includes(r.state)&&<Field label="委托价">{r.price}</Field>}
       {canCancel&&<Field label="现价">{s.mark}</Field>}
      {canCancel&&r.state==='pending'&&Number(s.mark)>0&&Number(r.price)>0&&<Field label="还差">{(100*Math.abs(Number(r.price)/Number(s.mark)-1)).toFixed(2)}%</Field>}
      {r.state==='partial'&&<><Field label="止损">{confirmed?s.stop+'，保护 '+s.quantity:'待核对'}</Field>
       {Number(r.qty)>Number(r.filled)&&<Field label="剩余">{String(Number((Number(r.qty)-Number(r.filled)).toPrecision(12)))}</Field>}</>}{r.state!=='partial'&&Number(r.filled)>0&&<Field label="已成交">{r.filled}{r.qty?' / '+r.qty:''}</Field>}
      {Number(r.filled)>0&&<Field label="成交均价">{r.average}</Field>}
      {Number(r.filled)>0&&r.fee!=null&&<Field label="手续费">{r.fee} {s.platform==='hyperliquid'?'USDC':'USDT'}{r.baseFee&&'（已折算，实际扣 '+r.baseFee+' '+s.symbol+'）'}</Field>}
      {failed&&<Field label="处理">不自动重试</Field>}
      {r.state==='filled'&&r.purpose==='open'&&confirmed&&<Field label="止损">{s.stop}，已在 {sources[s.platform as Platform].name} 挂出</Field>}
     </dl>}
     {failed&&<p className="nt r">{r.purpose==='protect'?'止损没有挂出。'+(archived(s)&&Number(s.quantity)===0?'本策略已结束，请核对成交记录。':'请立即核对持仓和保护状态。'):receiptHelp[r.state]}</p>}

    {unknown&&<p className="nt w">先向平台核实结果，不能重复提交。</p>}
    {(canCancel||live&&r.state==='filled'&&r.purpose==='open'&&s.market==='spot'||failed&&go&&r.purpose==='open')&&<footer className="fx actions74">
    {canCancel&&r.state==='pending'&&r.price&&go&&<button className="b7" disabled={busy} onClick={()=>control('manage',{strategy:s.id,op:'cancel',value:r.id},'改价须先撤单。请等待平台确认撤销，核对成交后，在对话中按新价格重新起草。')}>改价</button>}
    {live&&r.state==='filled'&&r.purpose==='open'&&s.market==='spot'&&Number(s.quantity)>0&&s.stop&&<button className="b7" disabled={busy} onClick={()=>control('manage',{strategy:s.id,op:'changeStop'},'新止损价须在现价和旧止损价之间。')}>改止损</button>}
    {live&&r.state==='filled'&&r.purpose==='open'&&s.market==='spot'&&Number(s.quantity)>0&&<button className="b7 d" disabled={busy} onClick={()=>control('manage',{strategy:s.id,op:'close'},'卖出本策略剩余现货持仓并停止策略？')}>卖出</button>}
    {canCancel&&<button className="b7 d" disabled={busy} onClick={cancelled}>{r.state==='partial'?'撤销剩余':'撤单'}</button>}
    {failed&&go&&r.purpose==='open'&&<button className="b7 o" onClick={go}>修改数量，重新起草</button>}
    </footer>}
    <details><summary>查看过程</summary><span className="f12 su">{new Date(r.at).toLocaleString('zh-CN')} · {labels[r.state]}</span></details>
   </div>
  </article>
 }
 return <section className="trade15 g7 two orders74" id="platform-orders">{env==="live"&&<strong className="band15 live">实盘，使用真实资金</strong>}
  {decision&&<DecisionDialog choice={decision} onClose={()=>ask(undefined)}/>}
  <div className="g7">
  {data.unverified&&<p role="alert">需要你处理 · 账户验证失败，已暂停开仓。下方是上次核对时的成交与挂单，止损状态可能已变化。请在平台核对持仓、挂单和保护单，并检查凭证、权限及 IP 限制。</p>}
  {warning&&<p role="alert">{warning}</p>}

  {!events&&<section className="k7 ov11">
   <div className="co"><span>总盈亏</span><b className="big">{budget?.total!=null?<>{pnlText(budget.total).split('.')[0]}{pnlText(budget.total).includes('.')&&<small>.{pnlText(budget.total).split('.')[1]}</small>}<em>USDC</em></>:'待核对'}</b><span className="f13" style={{color:budget?.pnl>=0?'#7FE0B0':'#FF9A94'}}>今日 {budget?.pnl!=null?pnlText(budget.pnl):'待核对'}</span></div>
   <div style={{minWidth:0}}><PnlTrend series={budget?.curve} days={budget?.curveDays}/></div>
   <div className="co capital74">
    <div className="sb"><span className="f14">已用本金</span>{budget?.limit>0&&<span className="f13">{Math.round(100*budget.used/budget.limit)}%</span>}</div>
    <b title={mode(env)+"资金折合 USDC"}>{budget?.used!=null?displayMoney(budget.used):'待核对'}{budget?.limit!=null&&<span className="f13"> / {budget.limit.toLocaleString('zh-CN')}</span>}</b>
    {budget?.limit>0&&<div className="meter74" aria-label="已用额度">{Array.from({length:26},(_,i)=>{
     const at=Math.min(25,Math.round(25*budget.used/budget.limit))
     return <i key={i} className={i===at?'now':i<at?'past':''}/>
    })}</div>}
   </div>
  </section>}
  <section className="c7">
   <header className="sb">
    {events&&<a className="b7" download="平台订单.csv" href={'data:text/csv;charset=utf-8,'+encodeURIComponent('\\uFEFF时间,标的,方向,数量,成交量,均价,费用,状态\\n'+rows.flatMap(s=>s.orders.map((r:any)=>[new Date(r.at).toISOString(),s.symbol,r.side,r.qty,r.filled,r.average,r.fee,labels[r.state]].map(x=>'"'+String(x??'').replace(/^[=+@-]/,"'$&").replaceAll('"','""')+'"').join(','))).join('\\n'))}>导出 CSV</a>}
    {events?<b>订单记录</b>:<nav className="tab7">
     <button className={closed?'':'on'} onClick={()=>archive(false)}>交易策略<i>{ledgerRows.filter(s=>!archived(s)).length}</i></button>
     <button className={closed?'on':''} onClick={()=>archive(true)}>已结束<i>{ledgerRows.filter(archived).length}</i></button>
    </nav>}
    <div className="fx">
    <Pick label="筛选平台" value={filter} items={['全部市场',...venues.map(v=>sources[v].name)].map(v=>[v,v])} choose={choose}/>
    {!events&&<button className="b7 d" disabled={busy||!!(restricted&&data.halt)} onClick={()=>void control(data.halt?'resume':'halt',{},data.halt?'允许新策略开仓？不会自动重启已停止的策略。':'暂停所有新开仓、撤开仓挂单并保留保护？')}>{data.halt?'允许新开仓':'全部暂停'}</button>}
    </div>
   </header>
   {!current&&<p className="tile">暂无{mode(env)}记录</p>}
   {rows.map(s=><button id={'order-'+s.id} data-strategy={s.id} key={s.id} aria-pressed={s===current} className={'s11'+(s===current?' on':'')} onClick={()=>pick(s.id)}>
    <Code symbol={s.symbol}/><span className="co"><b>{title(s)}</b><span className="f13 su"><i className={'dot15 '+(s.state==='运行中'?'on':'')}/>{s.state}{s.state==='运行中'&&s.orders?.[0]?.at?' · 运行 '+elapsed(s.orders[0].at):''}{s.program?' · 已处理 '+s.steps+' 次':''}</span></span>
    <span className="co"><span className="fx su f13"><Mark small id={s.platform}/>{sources[s.platform as Platform].name} {s.market==='spot'?'现货':'永续'}</span>{amount(s.mark==null?null:String(s.mark))}</span>
    <span className="f13">{s.mismatch?'持仓不一致':s.exit?.reason??(s.stop||s.mark?<PriceStrip levels={[['止损',s.stop],['现价',s.mark],['止盈',s.takeProfit]]}/>:null)}</span>
    <span className={'rt '+(Number(s.floating)>0?'up':Number(s.floating)<0?'dn':'')}>{s.floating!=null?displayMoney(s.floating):labels[s.orders.at(-1)?.state]}</span>
   </button>)}
  </section></div>
  {current&&<aside className="g7" key={current.id}>
   <section className="c7 tile" data-current={current.id}><div className="sb"><h2 className="f18">{title(current)}</h2><span className="t7">{current.state}</span></div>
    <span className="f13 su">{sources[current.platform as Platform].name} · {current.market==='spot'?'现货':'永续'} {current.quantity}</span>
    <PriceStrip levels={[['止损',current.stop],['现价',current.mark],['止盈',current.takeProfit]]}/>
    {controls(current)}
   </section>
   <PageRows key={current.id} rows={current.orders.slice().reverse()} draw={(r:any)=>order(current,r)}/>
  </aside>}
 </section>
}
import {PageRows} from './pages.js'

export function StockDialog({client,close}:{client:TradeClient;close:()=>void}){
 const modal=useRef<HTMLDialogElement>(null),busyRef=useRef(false)
 const [error,fail]=useState(''),[busy,setBusy]=useState(false)
 const [accounts,list]=useState<any[]>([]),[selected,pick]=useState<any>(),[binding,bind]=useState<any>()
 const [market,marketOf]=useState<'US'|'HK'>('US')
 const [port,editPort]=useState('11111'),[code,editCode]=useState('AAPL'),[qty,setQty]=useState('1')
 const [stop,setStop]=useState(''),[price,setPrice]=useState('')
 const [cap,single]=useState('300'),[total,setTotal]=useState('1000')
 const [decision,card]=useState<any>(),[receipt,result]=useState('')
 const live=(binding?.environment??selected?.environment)==='live'
 const currency=(binding?.market??selected?.market)==='HK'?'港元':'美元'
 async function askOpenD(params:any){
  if(busyRef.current)return
  busyRef.current=true;setBusy(true);fail('');result('')
  try{
   const r=await client('stock',{market,...params})
   if(r.accounts){list(r.accounts.filter((a:any)=>a.market===market));pick(undefined)}
   if(r.connected!=null){bind(r);pick(undefined);list([]);card(undefined)}
   if(r.nonce)card(r)
   if(r.result){
    card(undefined)
    result(r.result.reason==='auth'?'平台已拒绝，请在 OpenD 中解锁交易，核对后重新确认。':r.result.state==='filled'?'已成交，请在策略页查看保护状态':r.result.state==='pending'?'已委托，请到策略页核对挂单':r.result.state==='rejected'?'委托未通过':'请先核对委托结果，不要重复提交')
   }
  }catch(e){fail(String(e));card(undefined)}finally{busyRef.current=false;setBusy(false)}
 }
 useEffect(()=>{const d=modal.current!;d.showModal();void askOpenD({step:'state'});return ()=>d.close()},[market])
 return <dialog ref={modal} className="c7 cf dg decision33" aria-label="富途交易" style={{height:'auto',maxHeight:'85vh',overflow:'auto'}} onCancel={e=>{e.preventDefault();if(!busy)close()}}>
  <section style={{padding:24,display:'grid',gap:14}}>
   <h2 className="f18 b6">富途 OpenD · {binding?.connected?'管理':'连接'}</h2>
   {!decision&&<div className="s7 channel">{(['US','HK'] as const).map(m=><button key={m} className={market===m?'on':''} disabled={busy} onClick={()=>{if(m!==market){marketOf(m);bind(undefined);pick(undefined);list([]);setStop('');setPrice('');editCode(m==='US'?'AAPL':'00700')}}}>{m==='US'?'美股':'港股'}</button>)}</div>}
   {live&&<b className="band15 live">实盘，使用真实资金</b>}
   {decision?<><p>{decision.trial?'试挂一手限价单，核对后撤销。实际成交仍可能造成损失。第一笔真实买入由你在确认卡上决定。':decision.disable?'停用该账户的交易连接。仍有持仓或挂单时不能停用。':decision.symbol+' · 买入 '+decision.qty+' 股 · 限价 '+decision.price+' · 止损 '+decision.stop}</p>
   {!decision.disable&&<b className="num">预计委托额 {decision.trial?.spend??decision.cost} {currency}</b>}
   <button className="b7 p" disabled={busy} onClick={()=>askOpenD({step:decision.trial?'trial':decision.disable?'disable':'buy',nonce:decision.nonce,approved:true})}>{decision.trial?'确认试挂并撤单':decision.disable?'确认停用':'确认下单'}</button>
   <button className="b7 o" disabled={busy} onClick={()=>card(undefined)}>返回修改</button></>:<>
   {!binding?.connected&&<><label>本机端口 <input value={port} inputMode="numeric" onChange={e=>{editPort(e.target.value);list([]);pick(undefined)}}/></label>
   <button className="b7 o" disabled={busy} onClick={()=>askOpenD({step:'list',port:Number(port)})}>重新检查</button>
   {accounts.map(a=><button key={a.ref} aria-pressed={a.ref===selected?.ref} className={'b7 '+(a.ref===selected?.ref?'p':'o')} onClick={()=>{pick(a);editCode(a.market==='HK'?'00700':'AAPL');single(a.market==='HK'?'10000':'300');setTotal(a.market==='HK'?'30000':'1000')}}>{a.environment==='demo'?'模拟':'实盘'} · {a.market} · 尾号 {a.suffix}</button>)}</>}
   {(selected||binding?.connected)&&<label>股票代码 <input value={code} onChange={e=>editCode(e.target.value.toUpperCase())}/></label>}
   {selected&&<><label>单笔上限（{currency}）<input inputMode="decimal" value={cap} onChange={e=>single(e.target.value)}/></label>
   <label>总投入（{currency}）<input inputMode="decimal" value={total} onChange={e=>setTotal(e.target.value)}/></label>
   <button className="b7 p" disabled={busy} onClick={()=>askOpenD({step:'select',port:Number(port),ref:selected.ref,market:selected.market,environment:selected.environment,code,limits:[Number(cap),Number(total),selected.market==='HK'?1000:50,1,3]})}>查看试单</button></>}
   {binding?.connected&&<>
   <p>{binding.market} · {live?'平台止损若为当日有效，请保持 Mac 运行，盘前自动尝试续挂并核对':'平台模拟 · 本机止损要求软件运行'}</p>
   <label>股数 <input value={qty} onChange={e=>setQty(e.target.value)}/></label>
   <label>限价 <input value={price} placeholder="默认用卖一价" onChange={e=>setPrice(e.target.value)}/></label>
   <label>止损 <input value={stop} onChange={e=>setStop(e.target.value)}/></label>
   <button className="b7 p" disabled={busy} onClick={()=>askOpenD({step:'preview',code,qty:Number(qty),price,stop})}>核对买入单</button>
   <button className="b7 o" disabled={busy} onClick={()=>card({disable:true})}>停用</button></>}</>}
   {receipt&&<p role="status">{receipt}</p>}{error&&<p role="alert">{error}</p>}
   <button className="b7 g" disabled={busy} onClick={close}>关闭</button>
  </section>
 </dialog>
}
