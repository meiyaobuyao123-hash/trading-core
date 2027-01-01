import {useBinance} from './availability.js'
import {createPortal} from 'react-dom'
import React,{useEffect,useState} from 'react'
import {sources,platformIds,type SourceId} from '../../core/src/registry.js'
import type {Connection,Venue} from '../../core/src/types.js'
import type {ShellOptions} from './index.js'
import {displayMoney} from './format.js'
declare const MA_PLATFORM_ICONS:Partial<Record<SourceId,string>>
const icons=typeof MA_PLATFORM_ICONS==='undefined'?{}:MA_PLATFORM_ICONS
export function Mark({id,small=false}:{id:SourceId,small?:boolean}){
 return <span className={small?'v73-mini':'v73-mark'} role="img" aria-label={sources[id].name}>{icons[id]?<img src={icons[id]} alt=""/>:sources[id].name}</span>
}
type Row=Record<string,any>
export function Connections({category="全部",options,portfolio,active,start,manage,other,assets=false,choose,chosen,picker=false,selectedId,disconnect,replace,tools,trade }:{selectedId?:string;disconnect:(b:HTMLElement,c:Connection)=>void;replace:(b:HTMLElement,c:Connection)=>void;tools?:React.ReactNode;trade:()=>void;picker?:boolean,category?:string,options:ShellOptions,portfolio:Row,active:Connection[],start:(b:HTMLElement,v:Venue)=>void,manage:(v:string)=>void,other:(k:'FT'|'TF')=>void,assets?:boolean,choose:(v:SourceId|null)=>void,chosen:SourceId|null}){
 const portal=options.portal, browser=!!portal?.handoff;
 const binance=useBinance(portal?.strategy)
 const [prices,setPrices]=useState<Row>({})
 const [clock,setClock]=useState(Date.now())
 useEffect(()=>{
  const call=portal?.strategy
  if(!call||assets||category==='证券与基金')return
  let quotePollingEnded=false,pending=false
  async function reload(){
   if(pending||quotePollingEnded||document.hidden)return
   pending=true
   try{const result=await call!({op:'builtInPrices'})
    if(!quotePollingEnded)setPrices(Object.fromEntries((result?.values??[]).map((x:Row)=>[x.source,x])))
   }catch{if(!quotePollingEnded)setPrices({})}finally{pending=false}
  }
  void reload()
  const refresh=setInterval(reload,15000),tick=setInterval(()=>setClock(Date.now()),1000)
  return ()=>{quotePollingEnded=true;clearInterval(refresh);clearInterval(tick)}
 },[portal?.strategy,assets,category])
 const latest=(id:SourceId)=>{
  const r=prices[id],age=Math.floor((clock-r?.at)/1000)
  if(!r?.price||age>45)return id==='binance'?binance.label:'行情待更新'
  return 'BTC '+Number(r.price).toLocaleString('en-US',{maximumFractionDigits:3})+' '+(id==='hyperliquid'?'USDC':'USDT')+' · '+Math.max(age,0)+' 秒前'
 }
 const [selection,select]=useState<SourceId>('ths')
 const showCrypto=category!=='证券与基金',showStock=category!=='加密'
 const [snap,set]=useState<Row>({}),[busy,wait]=useState(false),[error,fail]=useState(''),[stage,step]=useState(0)
 const [paper,show]=useState<Row>({})
 const check=async()=>{
  const [ths,providers,access]=await Promise.all([portal?.ths?.('thsStatus').catch(()=>null),portal?.sources?.({op:'status'}).catch(()=>null),browser?null:portal?.sources?.({op:'privacy'}).catch(()=>null)])
  set({ths,providers,access})
 }
 useEffect(()=>{let running=false;const refresh=async()=>{if(running)return;running=true;try{await check()}finally{running=false}}
 void refresh();const t=setInterval(refresh,1300)
 if(assets)void portal?.strategy?.({op:'paper'}).then(show).catch(()=>{})
 return()=>clearInterval(t)},[portal,assets])
 const connected=(id:SourceId)=>id==='ths'?snap.ths?.state!=='invalid'&&(!!snap.ths?.connected||['ready','partial','daily'].includes(snap.ths?.state)):id==='ht'?['已连接','已保存','请检查授权'].includes(snap.providers?.ht):id==='futu'?!!portfolio.opend?.configured||['正在重连','已连接，延迟未核实'].includes(snap.providers?.quote):id==='fund'?!!portfolio.fund?.state&&portfolio.fund.state!=='未连接':active.some(c=>c.venue===id)
 const status=(id:SourceId)=>id==='ths'?({partial:'部分可用',checking:'检查中',daily:'当日额度已用完',offline:'暂时无法连接',invalid:'需要更新 Key'} as Row)[snap.ths?.state]:id==='ht'?snap.providers?.ht:id==='futu'?snap.providers?.quote:id==='fund'?portfolio.fund?.state:null
 const open=(id:SourceId,b:HTMLElement)=>{
   if(['hyperliquid','binance','okx'].includes(id)){start(b,id as Venue);return}
   fail('');step(1);choose(id)
 }
 const apply=async(id:SourceId)=>{
  wait(true);fail('')
  try{
   if(browser)throw Error('请在 Mac 客户端安全填写，完成后本页会自动更新。')
   if(id==='futu'||id==='fund'){choose(null);other(id==='futu'?'FT':'TF');return}
   if(id==='ths'&&portal?.ths)await portal.ths('thsPrompt')
   else if(id==='ht'&&portal?.sources)await portal.sources({op:'htPrompt'})
   else throw Error('连接暂不可用，请检查客户端。')
   await check();step(2)
  }catch{fail(browser?'请在 Mac 客户端安全填写。':'未完成校验，请检查网络、额度与填写内容。')}finally{wait(false)}
 }
 const rows:SourceId[]=[...(showCrypto?['hyperliquid','binance','okx'] as const:[]),...(showStock?(assets?['futu','fund'] as const:['fund'] as const):[])]
 const dataIds:SourceId[]=[...(showStock?['ths','futu'] as const:[]),...(showCrypto?['ht'] as const:[])]
 const action:Record<string,[SourceId,string]>={'A 股行情':['ths',snap.ths?.state==='invalid'?'需要更新 Key':'填写同花顺 Key'],'港股和美股':['futu','打开富途 OpenD'],'大户动向':['ht','填写 HyperTracker Key'],'账户概况':['hyperliquid',accountsExist()?'设置共享':'连接账户']}
 function accountsExist(){return active.length>0||!!portfolio.opend?.configured||connected('fund')}
 const accounts=[...active.map(c=>({id:c.id,label:c.alias,legacy:snap.access?.enabled})),...(portfolio.opend?.items??[]).filter((a:Row)=>a.ref).map((a:Row)=>({id:'ft-'+a.ref,label:'富途 · '+a.suffix,legacy:snap.access?.securities})),...(connected('fund')?[{id:'fund',label:'同花顺基金',legacy:snap.access?.securities}]:[])]
 const isShared=(a:Row)=>snap.access?.accounts?.[a.id]??a.legacy??false
 async function grant(id:string,enabled:boolean){
    wait(true)
    try{await portal?.sources?.({op:'shareOne',id,enabled,approved:true});await check()}catch{fail('未能更改共享范围，请重试')}finally{wait(false)}
 }
 const caps:[string,boolean][]=[['加密公开行情',true],['模拟盘与提醒',true],['判断记录',true],['A 股行情',connected('ths')],['港股和美股',connected('futu')],['大户动向',connected('ht')],['账户概况',accounts.some(isShared)]]
 const source=chosen&&sources[chosen]
 useEffect(()=>{if(chosen){select(chosen);step(picker?0:1)}else step(0)},[chosen,picker])
 const pickPlatform=(e:React.MouseEvent<HTMLButtonElement>)=>{
    if(['hyperliquid','okx','binance'].includes(selection)){
       choose(null)
       window.setTimeout(()=>window.dispatchEvent(new CustomEvent('ma:choose-venue',{detail:selection})),0)
    }else open(selection,e.currentTarget)
 }

 const current=active.find(c=>c.id===selectedId)??active[0]
 const linked=dataIds.filter(connected), has=!!(active.length||linked.length||accountsExist())
 const list=(ids:SourceId[])=>ids.map(id=><div className="ro12" key={id}><Mark id={id}/><div className="co"><b>{sources[id].name}</b><small className="su">{sources[id].ability}</small></div><span className="t7">{status(id)||({hyperliquid:'钱包地址',binance:'只读 Key',okx:'只读 Key',fund:'App 扫码'} as Row)[id]||sources[id].mode}</span><button className="b7 o" onClick={e=>open(id,e.currentTarget)}>{connected(id)?'管理':id==='ths'?'填写 Key':sources[id].mode}</button></div>)
 const share=(id:string)=>{const a=accounts.find(x=>x.id===id);return a&&!browser&&snap.access?<label className="kv7">允许 Agent 查看资产<input type="checkbox" className="share55" role="switch" disabled={busy} checked={isShared(a)} onChange={e=>void grant(a.id,e.currentTarget.checked)}/></label>:null}
 return <div className="g7 connections34">
 <div className="g7">
 {assets?<section className="c7"><h3 className="hd7">连接账户后查看资产</h3>{list(rows)}</section>:<>
 {showCrypto&&<section className="c7"><header className="hd7 sb"><b>已内置</b><span className="su">无需连接</span></header><div className="bi12 fx">{platformIds.filter(id=>sources[id].publicMarket).map(id=><div key={id} className="fx"><Mark id={id}/><div className="co"><b>{sources[id].name}</b><small className="su">{latest(id)}</small></div></div>)}</div></section>}
 {has&&<section className="c7"><h3 className="hd7">已连接</h3>{active.map(a=><div className={'ro12 c12 '+(a.id===current?.id?'on':'')} key={a.id}><Mark id={a.venue}/><div className="co"><b>{a.alias}</b><small>{a.environment==='test'?'平台模拟':'实盘只读'} · {a.kind}</small></div>
 <span className="t7">{a.error?.message??(a.permission.source==='binance_test_unverified'?'测试网无法校验权限':a.state==='connected'?'已连接':'待检查')}</span><button className="b7" onClick={()=>manage(a.id)}>管理</button></div>)}{list(linked)}</section>}
 <h3>{has?'可添加':'行情与数据'}</h3>
 <div className="gr3">{dataIds.filter(id=>!connected(id)).map(id=><section className="c7 a12 g7" key={id}><div className="fx"><Mark id={id}/><b>{sources[id].name}</b></div><small className="su">{status(id)||sources[id].ability}</small><button className="b7 o" onClick={e=>open(id,e.currentTarget)}>{id==='ths'?'填写 Key':sources[id].mode}</button></section>)}</div>
 <section className="c7"><h3 className="hd7">账户与资产</h3>{list(rows.filter(id=>!active.some(a=>a.venue===id)))}</section>
 {tools}
 {accounts.filter(a=>!active.some(x=>x.id===a.id)).map(a=><section key={a.id} className="c7 block34"><b>{a.label}</b>{share(a.id)}</section>)}</>}
 {!chosen&&error&&<p role="alert">{error}</p>}
 </div>
 <aside className="g7" id="account-share">
 {assets?<><div className="k7 block34 g7"><b>模拟盘正在运行</b><span>模拟资产 · USDC</span><strong className="big">{displayMoney(paper.balance?Number(paper.balance.cash)+Number(paper.balance.floating):null)}</strong><button className="b7 w" onClick={()=>window.dispatchEvent(new Event('ma:paper'))}>查看模拟资产</button></div><div className="c7 block34"><h3>连接后显示</h3><p>余额、持仓和普通挂单，按账户分开查看。</p></div></>:<>
 <section className="k7 block34"><header className="sb"><b>Agent 可以使用</b><strong>{caps.filter(([,ok])=>ok).length} / {caps.length}</strong></header>
 <div className="bars34">{caps.map(([name,ok])=><i key={name} className={ok?'on':''}/>)}</div>
 {caps.map(([name,ok])=><div className="sb ability34" key={name}><span><i className={'dot '+(ok?'':'off')}/> {name}</span>{ok?<small>可用</small>:<button className="b7 w" onClick={e=>{if(name==='账户概况'&&accountsExist()){document.getElementById('account-share')?.scrollIntoView();return}open(action[name][0],e.currentTarget)}}>{action[name][1]}</button>}</div>)}</section>
 {current?<section className="c7 block34 g7"><div className="fx"><Mark id={current.venue}/><b>{current.alias}</b></div><small>检查时间　{current.checkedAt?new Date(current.checkedAt).toLocaleString('zh-CN'):'待检查'}</small>
 {share(current.id)}<small>启用后，询问资产时会将余额和持仓发送给 DeepSeek。</small>
 {current.venue!=='hyperliquid'&&<><span>Key 剩余时间　平台未提供</span><button className="b7" onClick={e=>replace(e.currentTarget,current)}>更换 Key</button></>}
 {options.trade&&<button className="b7" onClick={trade}>管理或停用交易</button>}
 <button className="b7 d" onClick={e=>disconnect(e.currentTarget,current)}>断开连接</button></section>:
 <section className="c7 block34 g7"><h3>Key 的保管</h3><p>仅在本机安全窗口输入。</p><p>密钥由系统钥匙串保管，不发给模型。</p><p>含提现权限的 Key 不会保存。</p></section>}</>}
 </aside>
 {source&&chosen&&createPortal(<div className="tc-overlay"><section className="tc-dialog c7 connectWizard34" role="dialog" aria-modal="true" aria-label={'连接'+source.name}>
 <aside className="k7 block34"><h3>添加连接</h3>{['选择平台','申请 Key','安全输入','自动检查','开始使用'].map((v,i)=><p key={v} aria-current={i===(stage===0?0:stage===2&&connected(chosen)?4:busy?3:1)}>{i+1}　{v}</p>)}</aside>
 <div className="block34">{stage===0?<><h2>选择平台</h2>
 <p>含提现权限的 Key 不会保存。</p><div className="choices34">{(['ths','ht','futu','hyperliquid','binance','okx','fund'] as const).map(id=><button className="c7 fx" key={id} aria-pressed={selection===id} onClick={()=>select(id)}><Mark id={id}/><strong>{sources[id].name}</strong><small>{sources[id].mode}</small></button>)}</div>
 <footer className="fx"><button className="b7 g" disabled={busy} onClick={()=>choose(null)}>取消</button><span className="sp0"/><button className="b7" disabled>上一步</button><button className="b7 p" onClick={pickPlatform}>下一步</button></footer></>:<><Mark id={chosen}/><h2>{source.name} · {status(chosen)||(connected(chosen)?'已连接':'添加连接')}</h2>
 <p>{source.ability}</p>
 {stage===2&&connected(chosen)?<><h3>Agent 现在可以使用</h3>{source.examples.map(x=><p key={x}>{x}</p>)}</>:<>
 {!!source.fields.length&&<p>请在系统窗口填写 {source.fields.join('、')}，不要发送到对话里。</p>}
 {source.guide&&<button onClick={()=>options.openGuide?.(source.guide!)}>打开官方说明 ↗</button>}
 <p>检查项目　{source.checks.join(' · ')}</p>
 {chosen==='ht'&&<p>验证会读取分群目录和一份摘要。本期本机请求 {snap.providers?.usage?.used??'暂无记录'}，剩余额度请查看平台控制台。</p>}
 {chosen==='ths'&&<p>验证会读取代码表和一笔股票报价。剩余额度以平台显示为准。</p>}
 {error&&<p role="alert">{error}</p>}
 {stage===2&&!connected(chosen)&&<p role="status">尚未连接。请核对系统窗口和授权状态。</p>}
 <button disabled={busy} className="tc-primary" onClick={()=>void apply(chosen)}>{busy?'正在检查…':source.mode}</button></>}
 <button className="b7" disabled={busy} onClick={()=>step(0)}>上一步</button> <button className="b7" disabled={busy} onClick={()=>choose(null)}>关闭</button></>}</div></section></div>,document.querySelector('.tc-shell')!)}
 </div>
}
