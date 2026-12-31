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
export function Connections({category="全部",options,portfolio,active,start,manage,other,assets=false,choose,chosen,picker=false }:{picker?:boolean,category?:string,options:ShellOptions,portfolio:Row,active:Connection[],start:(b:HTMLElement,v:Venue)=>void,manage:(v:string)=>void,other:(k:'FT'|'TF')=>void,assets?:boolean,choose:(v:SourceId|null)=>void,chosen:SourceId|null}){
 const portal=options.portal, browser=!!portal?.handoff;
 const binance=useBinance(portal?.strategy)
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
 return <div className="v73-grid">
 <div>{!assets&&<>
 {showCrypto&&<><header><h3>已内置</h3><small>无需连接，不用 Key</small></header>
 <div className="v73-box v73-built">{platformIds.filter(id=>sources[id].publicMarket).map(id=><div key={id}><Mark id={id}/><div><b>{sources[id].name}</b><small>{id==='binance'?binance.label:'公开行情'}</small></div></div>)}</div>
 </>}
 <header><h3>行情与数据</h3></header>
 <div className="v73-list">{dataIds.map(id=><section className="v73-box" key={id}>
 <div><Mark id={id}/><div><b>{sources[id].name}</b><small>{status(id)||(connected(id)?'已连接':'未连接')}</small></div></div>
 <p>{sources[id].ability}</p>
 <button className={connected(id)?'':'v74-guide'} onClick={e=>open(id,e.currentTarget)}>{connected(id)?'管理':sources[id].mode}</button></section>)}</div></>}
 <header><h3>{assets?'连接账户后查看资产':'账户与资产'}</h3></header>
 <div className="v73-box">{rows.map(id=><div className="v73-account" key={id}><Mark id={id}/><div><b>{sources[id].name}</b><small>{id==='hyperliquid'?'余额、持仓与挂单':sources[id].ability}{options.trade&&' · 下单需另行开通'}</small></div>
 <small>{portfolio.error&&['futu','fund'].includes(id)?'状态未更新':connected(id)?'已连接':'未连接'}</small>
 <button className={connected(id)?'':'v74-guide'} onClick={e=>{const a=active.find(c=>c.venue===id);if(a)manage(a.id);else open(id,e.currentTarget)}}>{connected(id)?'管理':sources[id].mode}</button></div>)}</div>
 {!browser&&!!accounts.length&&snap.access&&<section className="v73-box" id="account-share"><h3>允许 Agent 查看余额与持仓</h3><p>问到资产时，这些数据会发送给 DeepSeek。</p>
 {accounts.map(a=><label key={a.id}><input type="checkbox" disabled={busy} checked={isShared(a)} onChange={e=>void grant(a.id,e.currentTarget.checked)}/>{a.label}</label>)}
 {!chosen&&error&&<p role="alert">{error}</p>}</section>}
 </div>
 <aside>{assets?<div className="k7"><h3>模拟盘总资产 · USDC</h3><h2>{displayMoney(paper.balance?Number(paper.balance.cash)+Number(paper.balance.floating):null)}</h2><button onClick={()=>window.dispatchEvent(new Event('ma:paper'))}>查看模拟资产</button></div>:<div className="k7 v73-abilities"><header>Agent 可以使用<strong>{caps.filter(([,ok])=>ok).length} / {caps.length}</strong></header>
 {caps.map(([name,ok])=><div key={name}><span>{name}</span>{ok?<small>可用</small>:<button className="v74-link" onClick={e=>{if(name==='账户概况'&&accountsExist()){document.getElementById('account-share')?.scrollIntoView();return}open(action[name][0],e.currentTarget)}}>{action[name][1]}</button>}</div>)}</div>}
 <section className="v73-box"><h3>{assets?'只读连接':'隐私与权限'}</h3><p>密钥仅在本机安全窗口填写。查看公开行情和模拟交易无需连接账户。</p><p>实盘仅接受已确认无提现权限的只读连接。</p></section></aside>
 {source&&chosen&&createPortal(<div className="tc-overlay"><section className="tc-dialog v73-dialog" role="dialog" aria-modal="true" aria-label={'连接'+source.name}>
 <aside className="k7"><h3>添加连接</h3>{['选择平台','申请 Key','安全输入','自动检查','开始使用'].map((v,i)=><p key={v} aria-current={i===(stage===0?0:stage===2&&connected(chosen)?4:busy?3:1)}>{i+1}　{v}</p>)}</aside>
 <div>{stage===0?<><h2>选择平台</h2>
 <div className="v74-choices">{(['ths','ht','futu','hyperliquid','binance','okx','fund'] as const).map(id=><button key={id} aria-pressed={selection===id} onClick={()=>select(id)}><Mark id={id}/><strong>{sources[id].name}</strong><small>{sources[id].mode}</small></button>)}</div>
 <footer><button disabled={busy} onClick={()=>choose(null)}>取消</button><button className="tc-primary" onClick={pickPlatform}>下一步</button></footer></>:<><Mark id={chosen}/><h2>{source.name} · {status(chosen)||(connected(chosen)?'已连接':'添加连接')}</h2>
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
 <button disabled={busy} onClick={()=>choose(null)}>关闭</button></>}</div></section></div>,document.querySelector('.tc-shell')!)}
 </div>
}
