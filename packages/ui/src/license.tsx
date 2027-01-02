import {daysLeft,Meter} from './charts.js';
import React,{useState,useEffect} from 'react';
type Release={version:string;security?:boolean;notes?:string;size:number;sha:string}
export type AccessSummary={state:string;activatedAt?:number;deadline:number|null;offlineUntil:number;notice?:string;online?:boolean;versions?:string[];releases?:Release[];downloaded?:Release};
export type LicenseClient=(action:'status'|'check'|'updates'|'renew'|'purchase'|'licenses'|'fetchUpdate'|'installUpdate',code?:string)=>Promise<AccessSummary>;
const status:Record<string,string>={ACTIVE:'授权正常',UNACTIVATED:'请在客户端激活',OTHER_MAC:'已绑定其他设备',DAMAGED:'软件需要修复',UNSAFE:'必须更新',CLOCK:'系统时间异常',STALE:'离线超过 30 天',ENDED:'授权已停用',EXPIRED:'授权已到期',WINDDOWN:'授权已停用，仅可减仓',EXPIRED_WINDDOWN:'授权已到期，仅可减仓'};
const beijing=(ms:number)=>new Date(ms).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
export function noticeFor(s:AccessSummary,now:number){
 if(s.state!=='ACTIVE')return (status[s.state]??'请核对授权')+'，请在客户端核对';
 const span=s.activatedAt&&s.deadline?s.deadline-s.activatedAt:Infinity;
 const days=s.deadline?Math.ceil((s.deadline-now)/86400000):Infinity;
 if(days<=1)return '授权即将到期。软件关闭期间，原挂单不会自动撤销。';
 if(days<=7&&span>7*86400000)return '授权剩余 '+days+' 天，到期后只减仓、不加仓。';
 if(days<=30&&span>30*86400000&&s.deadline)return '授权将于 '+beijing(s.deadline)+' 到期。';
 if(s.offlineUntil>now&&s.offlineUntil-now<=864000000)return '离线已满 20 天，请联网核对。';
 return '';
}
export function LicensePanel({call,header=false,web=false}:{call:LicenseClient;header?:boolean;web?:boolean}){
 const [s,set]=useState<AccessSummary>(),[info,note]=useState(''),[busy,setBusy]=useState(false);
 useEffect(()=>{
  let done=false;
  const tick=()=>void call('status').then(x=>{if(!done)set(x)},()=>{if(!done)note('无法获取状态')});
  tick();window.addEventListener('license-change',tick);const id=setInterval(tick,30000);
  return ()=>{done=true;clearInterval(id);window.removeEventListener('license-change',tick)};
 },[call]);
 async function run(action:Parameters<LicenseClient>[0]){
  setBusy(true);note('');
  try{
   const r=await call(action);
   if(action==='check'){set(r);note(r.notice??(r.online?'核对完成':'请检查网络。'))}
  }catch{note('未能完成，请检查授权和网络。')}finally{setBusy(false)}
 }

 if(header){
  const line=s&&noticeFor(s,Date.now())
  if(!line||!s)return null
  const renew=s.state.includes('EXPIRED')||s.state==='ACTIVE'&&line.includes('到期')
  return <div className="banner34 fx" role="status"><i/><b>{s.state==='STALE'?'离线超过 30 天':line}</b><span className="sp0">{renew?'到期后停止开仓':s.state==='STALE'?'请连接网络核对授权':'请确认授权状态'}</span>{!web&&<button className="b7" disabled={busy} onClick={()=>run(renew?'renew':'check')}>{renew?'续费':'立即核对'}</button>}</div>
 }
 return <section className="g7" id="pref-授权">
 <div className="k7 g2s g7 lease34"><div><p>MoneyAgent · 当前 Mac</p><h2>{s?status[s.state]:'正在核对'}</h2>{!web&&<button className="b7 p" disabled={busy} onClick={()=>run('renew')}>续费</button>}</div>
 <div><b>剩余有效期</b>{s&&<><p>{s.deadline?Math.max(0,Math.ceil((s.deadline-Date.now())/86400000))+' 天':'永久授权'}</p>{s.deadline&&<><Meter label="剩余有效期" value={daysLeft(s.activatedAt,s.deadline,Date.now())}/><small>{beijing(s.deadline)} 北京时间到期</small></>}</>}</div></div>
 <div className="g7 g2s"><section className="c7 block34"><h3>设备与账户</h3><p>加密行情、股票和基金、策略服务均已包含。</p>{!web&&<button className="b7 o" disabled={busy} onClick={()=>run('purchase')}>购买</button>}<p className="kv7">此 Mac {s?.online?'在线':'待核对'}</p>{!web&&<button className="b7 o" disabled={busy} onClick={()=>run('licenses')}>查看账户</button>}</section>
 <section className="c7 block34"><h3>核对范围</h3><p>激活设备、有效期和版本。无需提交交易所凭据。</p>{!web&&<button className="b7 p" disabled={busy} onClick={()=>run('check')}>立即核对</button>}</section></div>
 {web&&<p>请在客户端完成激活与续费。</p>}<p role="status">{info}</p></section>;

}

export function UpdatePanel({call,strategy,trade}:{trade?:import('./trade.js').TradeClient;call:LicenseClient;strategy?:import('./strategy.js').StrategyControl}){
 const [held,positions]=useState<any[]>([])
 const [notice,note]=useState(''),[busy,lock]=useState(false),[release,offer]=useState<Release>(),[install,ready]=useState(false),[rows,show]=useState<string[]>([])
 async function check(){
  lock(true);offer(undefined);ready(false)
  try{
   const cur=await call('status')
   if(!['ACTIVE','UNSAFE'].includes(cur.state)){note('续费后可更新');return}
   const releases=(await call('updates')).releases
   if(!releases){note('请先用官网授权码在此设备激活');return}
   const r=releases.slice().sort((a,b)=>b.version.localeCompare(a.version,'en',{numeric:true}))[0]
   offer(r);note(r?'':'当前已是最新版本')
  }catch{note('检查更新失败，请核对网络和授权。')}finally{lock(false)}
 }
 const localRisk=(s:any)=>s.state!=='已结束'&&Number(s.quantity)>0&&(s.local||!s.protections)
 const summary=(s:any)=>[s.id,s.version,s.state,s.quantity,s.protections,s.stop,s.local]
 async function update(closeFirst=false){
  if(!release)return
  lock(true)
  try{
   if(install){
    if(trade){
     const current=(await trade('history')).strategies.filter((s:any)=>!['已结束'].includes(s.state))
     if(JSON.stringify(current.map(summary))!==JSON.stringify(held.map(summary))){
      positions(current);note('交易状态有变化，请核对后重新选择。');return
     }
     if(closeFirst){
      for(const s of current.filter(localRisk)){
       await trade('manage',{op:'close',strategy:s.id,platform:s.platform,environment:s.environment})
      }
      if((await trade('history')).strategies.some(localRisk)){note('仍有本机保护的持仓，请核对后再更新。');return}
     }
    }
    await call('installUpdate',release.version);note('正在退出，更新程序将接管安装。');return
   }
   note('正在下载并验证更新，当前策略继续运行。')
   const got=(await call('fetchUpdate',release.version)).downloaded
   if(!got||got.sha!==release.sha||got.version!==release.version)throw Error()
   const running=await strategy?.({op:'list'})
   if(!Array.isArray(running?.items))throw Error()
   if(trade)positions((await trade('history')).strategies.filter((s:any)=>s.state!=='已结束'))
   show(running.items.filter((r:any)=>['运行中','等待触发'].includes(r.state)).map((r:any)=>[r.fields?.symbol,r.kind].join(' ')))
   note('更新期间本机触发、移动止损、定投和本机止损会暂停。请先确认平台已保护持仓，更新后系统可能再次询问交易凭证权限。')
   ready(true)
  }catch(e){note(install&&typeof e==='string'?e:'未完成下载或校验，请检查网络、空间和授权，重试可继续下载。')}finally{lock(false)}
 }
 return <section className="c7 block34"><button className="b7 o" disabled={busy} onClick={()=>void check()}>检查更新</button>
 {release&&<><h3>{release.version} {release.security?'必须更新':'可用更新'}</h3><p>{release.notes} · {Math.ceil(release.size/1048576)} MB</p>
 {install&&held.map(s=><p key={s.id}>{s.environment==='live'?'实盘':'平台模拟'} · {s.platform} · {s.symbol}　{s.quantity} · {s.state} · {localRisk(s)?'更新期间没有平台止损保护':s.protections?'已有平台保护':'本机触发暂停'}</p>)}
 {install&&held.some(localRisk)&&<div className="nt w">以下操作只平掉上面标出的无平台止损持仓，实盘会真实成交。<button className="b7 d" disabled={busy} onClick={()=>void update(true)}>平仓后更新</button></div>}
 {install&&<p>运行中　{rows.join('、')||'无'}</p>}
 <div className="fx" style={{gap:10}}><button className="b7 p" disabled={busy} onClick={()=>void update()}>{install?held.some(localRisk)?'继续更新':'确认暂停并安装':'下载更新'}</button>
 <button className="b7 o" disabled={busy} onClick={()=>{offer(undefined);note('')}}>{install?'取消':'稍后'}</button>
 {!release.security&&<button className="b7 o" disabled={busy} onClick={()=>{localStorage.setItem('skip-update',release.version);offer(undefined);note('已跳过该版本')}}>跳过此版</button>}</div></>}
 <p role="status">{notice}</p></section>
}
