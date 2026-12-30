import {daysLeft,Meter} from './charts.js';
import React,{useState,useEffect} from 'react';
export type AccessSummary={state:string;activatedAt?:number;deadline:number|null;offlineUntil:number;notice?:string;online?:boolean;versions?:string[]};
export type LicenseClient=(action:'status'|'check'|'updates'|'renew'|'purchase'|'licenses')=>Promise<AccessSummary>;
const status:Record<string,string>={ACTIVE:'授权正常',UNACTIVATED:'请在客户端激活',OTHER_MAC:'已绑定其他设备',DAMAGED:'软件需要修复',UNSAFE:'必须更新',CLOCK:'系统时间异常',STALE:'离线已满 30 天',ENDED:'授权已停用',EXPIRED:'授权已到期',WINDDOWN:'授权已停用，仅可减仓',EXPIRED_WINDDOWN:'授权已到期，仅可减仓'};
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
  if(action==='updates'){note('体验版暂不支持软件内更新');return}
  setBusy(true);note('');
  try{
   const r=await call(action);
   if(action==='check'){set(r);note(r.notice??(r.online?'核对完成':'请检查体验服务。'))}
  }catch{note('未能完成，请检查本机授权服务。')}finally{setBusy(false)}
 }
 if(header){const line=s&&noticeFor(s,Date.now());return line?<span role="status" className="tc-license-note">{line}</span>:null}
 return <section tabIndex={-1} id="pref-授权"><h2>授权</h2><div><h3>{s?status[s.state]:'正在核对'}</h3>
 <div className="k7 v7-lease"><p>MoneyAgent 体验版 · 当前 Mac</p>
 {s?.activatedAt&&s.deadline?<><Meter label="剩余有效期" value={daysLeft(s.activatedAt,s.deadline,Date.now())}/><p>剩余 {Math.max(0,Math.ceil((s.deadline-Date.now())/86400000))} 天</p></>:null}</div>{s&&<p>{s.deadline?beijing(s.deadline)+' 北京时间到期':'永久授权'}</p>}
 {web?<p>请在客户端完成激活、续费核对和软件更新。</p>:<div>
 <button disabled={busy} onClick={()=>run('check')}>立即核对</button>
 <button disabled={busy} onClick={()=>run('renew')}>续费</button>
 <button disabled={busy} onClick={()=>run('licenses')}>查看账户</button>
 <button disabled={busy} onClick={()=>run('updates')}>检查更新</button></div>}
 <p role="status">{info}</p></div></section>;
}
