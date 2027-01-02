import React,{useEffect,useRef,useState} from 'react'
import type {StrategyControl} from './strategy.js'
import type {View} from '../../core/src/types.js'
type Item=Record<string,any>
const groups=['核心持仓','稳健资产','策略仓位']
const today=()=>new Date(Date.now()+28800000).toISOString().slice(0,10)
const date=(t:number)=>new Date(t).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'})
function assets(view:View,other:Item,tradeHistory:Item){
 const items:Item[]=[]
 for(const c of view.connections){
  if(c.environment!=='live')continue
  const snap=view.snapshots.find(s=>s.connectionId===c.id)
  const base={environment:'live',kind:'spot'}
  if(!snap||snap.partial||Date.now()-snap.fetchedAt>90000||c.state!=='connected'){
   items.push({...base,id:c.id,incomplete:true,symbol:c.venue})
   continue
  }
  for(const b of snap.balances){
   if(!Number(b.net))continue
   const amount=['USDT','USDC'].includes(b.asset)?b.net:snap.planValues?.[b.asset]
   items.push({...base,platform:c.venue,account:c.kind,units:b.net,id:c.id+':'+encodeURIComponent(b.asset).replaceAll('%','.'),symbol:b.asset,
    currency:b.asset==='USDC'?'USDC':'USDT',amount:amount??'0',incomplete:!amount||Number(amount)<0})
  }
 }
 for(const [n,account] of (other.opend?.items??[]).entries()){
  if(account.env!=='live')continue
  const fx=['','HKD','USD','CNY']
  const base={environment:'live',incomplete:!!other.opend.stale||!!other.error}
  const prefix='stock:'+account.suffix+':'+n
  if(account.balance||account.debt){
   const cash=Number(account.balance)-Number(account.debt??0)
   items.push({...base,kind:'cash',symbol:'富途现金 '+account.suffix,id:prefix+':cash',amount:String(Math.max(cash,0)),currency:fx[account.currency],incomplete:base.incomplete||!(cash>=0)})
  }
  for(const position of account.positions??[]){
   const currency=fx[position.currency||account.currency]
   const raw=String(position.symbol).toUpperCase()
   const symbol=/^(US|HK)[.]/.test(raw)?raw:account.market==='HK'?'HK.'+raw.padStart(5,'0'):account.market==='US'?'US.'+raw:raw
   items.push({...base,id:prefix+':'+position.symbol,kind:'equity',symbol,currency,amount:String(position.value),...(other.opend?.rates?.[currency]?{rate:String(other.opend.rates[currency])}:{})})
  }
 }
 for(const [n,f] of (other.fund?.items??[]).entries()){
  const kind=/货币/.test(f.type??f.name)?'fund-money':/混合/.test(f.type??f.name)?'fund-mixed':/股票|ETF/.test(f.type??f.name)?'fund-stock':'fund'
  items.push({environment:'live',kind,id:'fund:'+(f.code??n),symbol:f.name,amount:String(f.value),currency:'CNY',incomplete:!!other.fund.stale||!!other.error})
 }
 for(const venue of ['opend','fund'])if((other[venue]?.stale||other.error&&other[venue]?.configured)&&!other[venue]?.items?.length)
  items.push({id:venue,symbol:venue==='opend'?'富途':'同花顺基金',environment:'live',kind:'cash',incomplete:true})
 if(tradeHistory.unverified)items.push({id:'trading',symbol:'策略本金',kind:'strategy',environment:'live',incomplete:true})
 for(const h of tradeHistory.strategies??[]){
  if(h.environment!=='live'||h.state==='已结束'||!(Number(h.quantity)>0))continue
  const spot=h.market==='spot',symbol=spot?h.symbol:h.platform==='hyperliquid'?'USDC':'USDT'
  const options=items.filter(x=>x.platform===h.platform&&x.symbol===symbol&&(h.platform!=='binance'||x.account===(spot?'spot':'usdm')))
  const row=options[0]
  if(options.length!==1||!row?.amount||!(Number(h.planMargin)>0)){
   items.push({environment:'live',id:'strategy:'+h.id,symbol:h.symbol+' 策略本金',kind:'strategy',incomplete:true});continue
  }
  const cost=spot?Number(h.quantity)*Number(row.amount)/Number(row.units):Number(h.planMargin)*Number(row.amount)/Number(row.units)
  const used=Number(row.strategy??0)+cost
  if(!Number.isFinite(used)||used>Number(row.amount)+0.00000001)row.incomplete=true
  else row.strategy=Math.min(used,Number(row.amount)).toFixed(8)
 }
 return items.map(({platform,account,units,...row})=>row)
}
type DataProps={view:View;other?:Item;call:StrategyControl;trade?:import('./trade.js').TradeClient;ready:boolean}
async function readAssets({view,other,trade}:DataProps){
 const tradeHistory=trade?await trade('history').catch(()=>({unverified:true})):{}
 return assets(view,other??{},tradeHistory)
}
export function PlanMonitor(props:DataProps){
 const busy=useRef(false),last=useRef(0)
 useEffect(()=>{
  const poll=async()=>{
   if(!props.ready||busy.current||Date.now()-last.current<30000)return
   last.current=Date.now();busy.current=true
   try{
    const state=await props.call({op:'planView'})
    if(state?.current&&(date(state.current.checked||0)!==date(Date.now())||Date.now()>=state.current.nextReview)){
     const items=await readAssets(props)
     await props.call({op:'planReview',items,ignored:[]})
    }
   }catch{/* A failed snapshot is never a complete review. */}finally{busy.current=false}
  }
  void poll();const id=setInterval(poll,60000);return()=>clearInterval(id)
 },[props])
 return null
}
function Scale({values}:{values:number[]}){
 return <div className="ma-scale" role="img" aria-label={values.join('% / ')+'%'}>{Array.from({length:100},(_,i)=><i key={i} style={{background:i<Number(values[0])?'#4082ff':i<Number(values[0])+Number(values[1])?'#69d6ae':'#ffbb63'}}/>)}</div>
}
const pretty=(s:any)=>Number(s).toLocaleString('zh-CN',{maximumFractionDigits:2,minimumFractionDigits:2})
export function PlanPane({view,call,go,agent,ready,trade,other}:DataProps&{go:()=>void;agent:boolean}){
 const [state,set]=useState<Item>({}),[panel,mode]=useState(''),[error,note]=useState(''),[pending,lock]=useState(false)
 const [form,edit]=useState(''),[name,title]=useState(''),[currency,denom]=useState('USDT'),[amount,number]=useState(''),[at,stamp]=useState(today)
 const [category,choose]=useState(0),[omit,ignore]=useState<string[]>([])
 const [manual,fill]=useState(['','','','',''])
 const seq=useRef(0)
 const draft=state.draft,p=state.current,r=state.evaluation
 async function read(except=omit){
  const id=++seq.current
  try{
   const data=await call({op:'planView'})
   if(!data||id!==seq.current)return
   if((data.draft||!agent&&data.current)&&ready){
    try{const v=await call({op:'planReview',items:await readAssets({view,other,call,trade,ready}),ignored:except})
     if((v?.evaluation||v?.draft)&&id===seq.current){set(v);return}
    }catch{/* An expired licence may still display a saved plan. */}
   }
   if(id===seq.current)set(data)
  }catch{if(!agent&&id===seq.current)note('无法加载方案，请核对授权和服务状态')}
 }
 useEffect(()=>{
  if(pending)return
  void read()
  const t=setInterval(()=>void read(),agent?3000:30000)
  return()=>{seq.current++;clearInterval(t)}
 },[view,agent,ready,omit,pending,other])

 async function send(input:Item){
  if(pending)return
  lock(true);note('')
  try{const fresh=await call(input);if(!fresh||fresh.error)throw Error()
   set(fresh);mode('');edit('');number('');title('');ignore([])
  }catch{note('未能保存，请核对授权、草稿有效期和输入信息。')}finally{lock(false)}
 }
 const action=(label:string,onClick:()=>void,on=false)=><button type="button" className={'b7 '+(on?'p':'o')} disabled={pending} onClick={onClick}>{label}</button>
 const pick=(xs:string[],n:number,choose:(i:number)=>void)=><div className="s7">{xs.map((s,i)=><button key={s} type="button" aria-pressed={i===n} className={i===n?'on':''} onClick={()=>choose(i)}>{s}</button>)}</div>
 const card=draft&&<section className="c7 block34"><h3>资产规划草稿</h3>
 <p>期限 {draft.months} 个月 · 回撤上限 {draft.drawdown}% · 用户设定</p>
 {groups.map((g,i)=><p key={g}>{g}　<b>{draft.targets[i]}%</b>　{draft.origins[i]}</p>)}
 <p>{draft.frequency}复核（{draft.frequencySource}） · 偏离 {draft.threshold}%（{draft.thresholdSource}）</p>
 <p className="nt w">{draft.estimated!=null?'估算最大回撤 '+draft.estimated+'%'+(Number(draft.estimated)>draft.drawdown?'，超过上限':''):'数据不够，不能估算'}。假设策略亏损一半。AI 建议不构成投资建议。</p>
 <p>只做提醒，不交易。草稿有效期 24 小时，重新确认将替换原方案。</p>
 <div className="fx" style={{gap:8,flexWrap:'wrap'}}>{action('确认方案',()=>void send({op:'planAccept',id:draft.id,approved:true}),true)}
 {action('修改',()=>{go()})}{action('放弃',()=>void send({op:'planDiscard',id:draft.id,approved:true}))}</div>{error&&<p role="alert">{error}</p>}</section>
 if(agent)return draft?<aside style={{order:2,maxWidth:'36%',width:338,overflowY:'auto'}}>{card}</aside>:null
 const open=()=>mode('classes')
 const fmt=(v:number)=>Math.round(v*100)/100
 const log=state.reviews??[]
 const change=(i:number)=>String([(draft??p)?.months,(draft??p)?.drawdown,...(draft??p)?.targets??[]][i]??'')
 const start=()=>{fill(manual.map((_,i)=>change(i)));mode('manual')}
 const row=(a:string,b:React.ReactNode)=><div className="pair17"><span>{a}</span><b>{b}</b></div>
 const buttons=(...children:React.ReactNode[])=> <div className="planActions">{children.map((c,i)=><React.Fragment key={i}>{c}</React.Fragment>)}</div>
 const fig=(v:Item)=>v.estimated==null?'数据不够，不能估算':v.estimated+'% · 近 3 年日线'
 const nameLine=(a:string,b?:React.ReactNode)=><div className="pair17"><h2>{a}</h2>{b}</div>
 const rows:Item[]=r?.rows??[]
 const hidden=(a:Item)=>action(omit.includes(a.id)?'重新计入':panel==='classes'?'不纳入':'本次不计入',()=>ignore(omit.includes(a.id)?omit.filter(v=>v!==a.id):[...omit,a.id]))
 return <div className="plan17">
 {error&&<div role="alert" className="nt w">{error}</div>}
 {panel==='manual'?<section className="c7 editor17">{nameLine('填写配置方案')}
 {['期限（月）','回撤上限（%）','核心持仓（%）','稳健资产（%）','策略仓位（%）'].map((k,i)=><label key={k}>{k}<input inputMode="decimal" value={manual[i]} onChange={e=>fill(manual.map((a,j)=>i===j?e.target.value:a))}/></label>)}
 <p>三类比例合计应为 100%。生成草稿后需要再次确认。</p>
 {buttons(action('取消',()=>mode('')),action('生成草稿',()=>{if(manual.some(v=>!/^\d+(\.\d+)?$/.test(v)))return note('请填写全部数值');void send({op:'planManual',values:manual.map(Number)})},true))}</section>:
 panel==='classes'?<section className="c7 editor17">{nameLine('归类设置',<small>每项资产只属于一类</small>)}
 {rows.map(x=><div key={x.id} className="pair17"><div><b>{x.name}</b><small>{x.value?pretty(x.value)+' USDT':x.ignored?'不纳入':'待补充'}</small></div>
 {pick(groups,x.category,i=>void call({op:'planClass',id:x.id,category:i}).then(()=>read()).catch(()=>note('未能保存，请重新核对')))}
 {hidden(x)}</div>)}
 {buttons(action('添加手工资产',()=>edit('planAsset')),action('补充汇率',()=>{denom('USD');edit('planRate')}),action('保存',()=>{mode('');edit('');void read()},true))}
  {form&&<div className="g7"><h3>{form==='planAsset'?'添加手工资产':'每单位兑换 USDT'}</h3>
 {form==='planAsset'&&<><input aria-label="资产名称" placeholder="资产名称" value={name} maxLength={40} onChange={e=>title(e.target.value)}/>{pick(groups,category,choose)}</>}
 {['USD','HKD','CNY',...(form==='planAsset'?['USDT']:[])].map(c=><button key={c} className={'b7 '+(c===currency?'p':'o')} onClick={()=>denom(c)}>{c}</button>)}
 <input aria-label="金额或汇率" placeholder="金额或汇率" inputMode="decimal" value={amount} onChange={e=>number(e.target.value)}/>
 <input aria-label="日期" type="date" value={at} max={today()} onChange={e=>stamp(e.target.value)}/>
 {action('保存',()=>void send({op:form,amount,date:at,currency,...(form==='planAsset'?{category,name}:{})}),true)}{action('取消',()=>edit(''))}</div>}
 </section>:draft?<section className="c7 editor17">
 {nameLine('配置方案',<b className="t7">待确认</b>)}<p>确认后生效 · 24 小时内有效</p>
 <div className="k7 band17"><Scale values={draft.targets}/><div className="legend17">{groups.map((g,i)=><span key={g}>{g} {draft.targets[i]}% · {draft.origins[i]}</span>)}</div></div>
 {row('期限',draft.months+' 个月 · 你设定')}{row('回撤上限',draft.drawdown+'% · 你设定')}
 {row('各类比例',draft.targets.join(' / ')+'%')}{row('按历史估算',fig(draft))}
 {row('复核',draft.frequency+' · '+draft.frequencySource)}{row('偏离提醒',draft.threshold+'% · '+draft.thresholdSource)}
 {Number(draft.estimated)>draft.drawdown&&<p className="nt w">估算回撤超过你设定的上限。</p>}
 <p>假设策略仓位亏损一半。仅提醒，不交易。建议不构成投资建议，历史数据不代表以后结果。确认将替换原方案。</p>
 {buttons(action('放弃',()=>void send({op:'planDiscard',id:draft.id,approved:true})),action('修改',draft.session==='manual'?start:go),action('确认方案',()=>void send({op:'planAccept',id:draft.id,approved:true}),true))}
 </section>:!p?<section className="c7 editor17">{nameLine('还没有方案',<small>首次使用</small>)}<p>告诉 Agent 期限和能接受的最大回撤。你可以逐项修改方案。</p>
 {buttons(action('在对话中开始',go,true),action('自己填写',start))}<small>例如，这笔钱三年不用，最大回撤控制在 15% 以内，每月看一次。</small></section>:
 !r?.available?<section className="c7 editor17">{nameLine('暂时不能核对',<b className="t7">数据不全</b>)}<p className="nt w">资料不全时不计算偏离，也不发提醒。</p>
 {row('已取到',rows.filter(x=>x.value).map(x=>x.name).join('、')||'暂无')}{row('缺少',r?.missing?.join('、')||'等待资产数据')}{row('上次完整核对',log.length?date(log[0].at):'暂无')}
 {rows.filter(x=>!x.value).map(x=><div key={x.id} className="pair17">{x.name}{hidden(x)}</div>)}
 {buttons(action('归类设置',open),action('添加手工资产',()=>{open();edit('planAsset')}),action('重新核对',()=>void read(),true))}</section>:
 <div className="board17">
 <div className="k7 top17"><div className="pair17">纳入规划的资产<small>实盘 · {r.at&&new Date(r.at).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})} 更新</small></div>
 <strong>{pretty(r.total)}</strong> USDT 估算
 <div className="meter17">目标<Scale values={p.targets}/></div><div className="meter17">现在<Scale values={r.actual}/></div></div>
 <section className="c7 check17">{nameLine('复核结果',<small>{r.over.length?'需要调整':'在范围内'}</small>)}
 <p className={'nt '+(r.over.length?'w':'')}>{r.over.length?r.over.map((i:number)=>groups[i]).join('、')+'的偏离超过 '+p.threshold+'%。':'各类资产均在目标范围内。'}只提醒，不会自动买卖。</p>
 {buttons(r.over.length>0&&action('标记为已处理',()=>void send({op:'planHandled',id:p.id}),true),action('重新核对',()=>void read()))}</section>
 <section className="c7 compare17">{nameLine('目标与现在',action('归类设置',open))}
 <div className="trow17"><span>类别</span><span>目标</span><span>现在</span><span>偏离</span><span>到目标的差额</span></div>
 {groups.map((g,i)=>{const d=fmt(Number(r.actual[i])-p.targets[i]);return <div className="trow17" key={g}><div><b>{g}</b><small>{rows.filter(x=>x.category===i&&x.value).map(x=>x.name).join('、')||'暂无'}</small></div>
 <span>{p.targets[i]}%</span><b>{r.actual[i]}%</b><b className={r.over.includes(i)?'off17':''}>{d>0?'+':''}{d}%</b><span>{r.diff[i]>0?'多 ':r.diff[i]<0?'少 ':''}{pretty(Math.abs(r.diff[i]))}</span></div>})}
 {buttons(action('添加手工资产',()=>{open();edit('planAsset')}),action('补充汇率',()=>{open();denom('USD');edit('planRate')}))}
 {r.notes?.map((s:string)=><p key={s}>{s}</p>)}</section>
 <section className="c7 about17">{nameLine('方案',action('修改',start))}
 {row('期限',p.months+' 个月')}{row('回撤上限',p.drawdown+'%')}{row('按历史估算',fig(p))}{row('复核',p.frequency)}{row('偏离提醒',p.threshold+'% · '+p.thresholdSource)}
 </section>
 <section className="c7 history17">{nameLine('复核记录',<small>下次 {date(p.nextReview)}</small>)}<div className="legend17">
 {log.length?log.slice(0,3).map((x:Item)=><div key={x.at}><b>{date(x.at)} · {x.due?'到期复核':'每日核对'}</b><small>{pretty(x.total)} USDT · {x.actual.join('% / ')}%</small></div>):<p>尚无复核记录</p>}</div></section>
 </div>}
 </div>
}
