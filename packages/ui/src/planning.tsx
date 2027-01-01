import React,{useEffect,useRef,useState} from 'react'
import type {StrategyControl} from './strategy.js'
import type {View} from '../../core/src/types.js'
type Item=Record<string,any>
const groups=['核心持仓','稳健资产','策略仓位']
const today=()=>new Date(Date.now()+28800000).toISOString().slice(0,10)
const date=(t:number)=>new Date(t).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'})
function assets(view:View){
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
   const amount=b.asset==='USDT'?b.net:snap.planValues?.[b.asset]
   items.push({...base,id:c.id+':'+encodeURIComponent(b.asset).replaceAll('%','.'),symbol:b.asset,
    currency:'USDT',amount:amount??'0',incomplete:!amount||Number(amount)<0})
  }
 }
 return items
}
export function PlanPane({view,call,go,agent,ready}:{view:View;call:StrategyControl;go:()=>void;agent:boolean;ready:boolean}){
 const [state,set]=useState<Item>({}),[open,show]=useState(false),[error,note]=useState(''),[pending,lock]=useState(false)
 const [form,edit]=useState(''),[name,title]=useState(''),[currency,denom]=useState('USDT'),[amount,number]=useState(''),[at,stamp]=useState(today)
 const [category,choose]=useState(0),[omit,ignore]=useState<string[]>([])
 const dialog=useRef<HTMLDialogElement>(null)
 const seq=useRef(0)
 const draft=state.draft,p=state.current,r=state.evaluation
 async function read(except=omit){
  const id=++seq.current
  try{
   const data=await call({op:'planView'})
   if(!data||id!==seq.current)return
   if(data.current&&ready){
    try{const v=await call({op:'planReview',items:assets(view),ignored:except})
     if(v?.evaluation&&id===seq.current){set(v);return}
    }catch{/* An expired licence may still display a saved plan. */}
   }
   if(id===seq.current)set(data)
  }catch{if(open&&id===seq.current)note('无法加载方案，请核对授权和服务状态')}
 }
 useEffect(()=>{
  if(pending)return
  void read()
  const t=setInterval(()=>void read(),agent?3000:30000)
  return()=>{seq.current++;clearInterval(t)}
 },[view,agent,open,ready,omit,pending])
 useEffect(()=>{if(open)dialog.current?.showModal();else dialog.current?.close()},[open])
 async function send(input:Item){
  if(pending)return
  lock(true);note('')
  try{const fresh=await call(input);if(!fresh||fresh.error)throw Error()
   set(fresh);edit('');number('');title('');ignore([])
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
 {action('修改',()=>{show(false);go()})}{action('放弃',()=>void send({op:'planDiscard',id:draft.id,approved:true}))}</div>{error&&<p role="alert">{error}</p>}</section>
 if(agent)return draft?<aside style={{order:2,maxWidth:'36%',width:338,overflowY:'auto'}}>{card}</aside>:null
 const close=()=>{show(false);ignore([]);edit('');note('')}
 return <>{action('资产规划',()=>show(true))}
 {open&&<dialog ref={dialog} aria-label="资产规划" className="plan17" onCancel={close}>
 <div className="fx" style={{justifyContent:'space-between'}}><h2>资产规划</h2>{action('关闭',close)}</div>
 {card}
 {!p&&!draft&&<section className="c7 block34"><h3>还没有方案</h3><p>告诉 Agent 你的期限和最大回撤，例如“三年不用，回撤不超过 15%”。</p>{action('在对话中开始',()=>{close();go()},true)}</section>}
 {p&&<><section className="c7 block34"><h3>方案</h3><p>{p.months} 个月 · 回撤上限 {p.drawdown}% · {p.frequency}复核 · 下次 {date(p.nextReview)}</p>
 <h3>目标与现在</h3>{groups.map((g,i)=><div key={g} className="kv7"><b>{g}</b><span>{p.targets[i]}% → {r?.available?r.actual[i]+'%　差额 '+r.diff[i]+' USDT':'待核对'}</span></div>)}
 <h3>复核结果</h3>{r?.available?<><p>合计 {r.total} USDT　{r.over.length?'偏离目标 '+r.over.map((i:number)=>groups[i]).join('、'):'偏离未超出限值'}</p>
 {r.over.length>0&&action('标记为已处理',()=>void send({op:'planHandled',id:p.id}))}</>:<p className="nt w">{r?.missing?.join('、')??'本次无法复核'}，不计算偏离，不发提醒。</p>}
 {r?.notes?.map((s:string,i:number)=><p key={i}>{s}</p>)}</section>
 <section className="c7 block34"><h3>纳入规划的资产</h3><p>只读连接和手工资产，排除模拟账户。归类设置</p>
 {r?.rows?.map((x:Item)=><div key={x.id} style={{display:'flex',alignItems:'center',gap:8,flexWrap:'wrap',padding:'8px 0'}}>
 <b>{x.name}</b><span>{x.ignored?'已略过':x.value?x.value+' USDT':'待补充'}</span>{pick(groups,x.category,i=>void send({op:'planClass',id:x.id,category:i}))}
 {!x.value&&action(x.ignored?'重新计入':'本次不计入',()=>ignore(x.ignored?omit.filter(v=>v!==x.id):[...omit,x.id]))}</div>)}
 <div className="fx" style={{gap:10}}>{action('添加手工资产',()=>edit('planAsset'))}{action('补充汇率',()=>{denom('USD');edit('planRate')})}</div>
 {form&&<div className="g7"><h3>{form==='planAsset'?'添加手工资产':'每单位兑换 USDT'}</h3>
 {form==='planAsset'&&<><input aria-label="资产名称" placeholder="资产名称" value={name} maxLength={40} onChange={e=>title(e.target.value)}/>{pick(groups,category,choose)}</>}
 {['USD','HKD','CNY',...(form==='planAsset'?['USDT']:[])].map(c=><button key={c} className={'b7 '+(c===currency?'p':'o')} onClick={()=>denom(c)}>{c}</button>)}
 <input aria-label="金额或汇率" placeholder="金额或汇率" inputMode="decimal" value={amount} onChange={e=>number(e.target.value)}/>
 <input aria-label="日期" type="date" value={at} max={today()} onChange={e=>stamp(e.target.value)}/>
 {action('保存',()=>void send({op:form,amount,date:at,currency,...(form==='planAsset'?{category,name}:{})}),true)}{action('取消',()=>edit(''))}</div>}</section>
 <section className="c7 block34"><h3>复核记录</h3>{state.reviews?.map((x:Item)=><p key={x.at}>{date(x.at)}　{x.total} USDT　{x.due?'到期复核':'每日核对'}　{x.actual.join('% / ')}%</p>)}</section></>}
 {error&&!draft&&<p role="alert">{error}</p>}</dialog>}</>
}
