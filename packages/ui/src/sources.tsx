import React,{useState,useEffect,useRef} from 'react';
type Row=Record<string,any>;
export type Sources=(action:Row)=>Promise<Row>;
const labelTime=(iso:string)=>iso?new Date(iso).toLocaleString('zh-CN',{hour12:false}):'—';
const fmt=(v:any)=>v==null||v===''?'—':typeof v==='number'?v.toLocaleString('zh-CN',{maximumFractionDigits:6}):String(v);
function profit(v:number){return <span className={v>0?'gain':v<0?'loss':''}>{fmt(v)}</span>}
export function useAccounts(call?:Sources,visible=false){
 const [snapshot,set]=useState<Row>({});
 useEffect(()=>{
  if(!call||!visible)return;
  let closed=false,busy=false;
  const read=async()=>{
   if(busy)return;busy=true;
   try{const v=await call({op:'view'});if(!closed)set(v)}catch{if(!closed)set(v=>({...v,error:'连接状态未更新'}))}finally{busy=false}
  };
  void read();
  const timer=setInterval(read,5000);
  window.addEventListener('moneyagent:account',read);
  return ()=>{closed=true;clearInterval(timer);window.removeEventListener('moneyagent:account',read)}
 },[call,visible]);
 return snapshot
}
function changed(){window.dispatchEvent(new Event('moneyagent:account'))}
export function TrackerSection({call,browser}:{call:Sources,browser:boolean}){
 const [info,set]=useState<Row>({}),[busy,setBusy]=useState(false);
 const [checking,check]=useState(true);
 const [lastStatus,stamp]=useState('');
 const run=async(op:string,plan?:string)=>{
  setBusy(true);
  if(op==='status')check(true);
  try{
   const data=await call(plan?{op,plan}:{op});
   if(data?.equity==='已保存'||data?.equity==='未连接')stamp(new Date().toISOString());
   set(data??{});
  }catch{set({ht:'未完成，请在客户端检查网络和授权',failed:true})}
  finally{setBusy(false);check(false)}
 };
 useEffect(()=>{void run(browser?'status':'htUsage')},[call]);
 // 这里只报告本机授权状态读取时间，不以此证明已取得股票报价。
 const known=info.equity==='已保存'||info.equity==='未连接';
 const noStatus=info.failed||(!info.ht&&!info.quote);
 const equityNote=checking?'正在检查':known?info.equity:
   (noStatus?'全部取不到，无法同步授权状态':'部分取不到，缺少授权状态')+
   (lastStatus?'。上次成功检查 '+labelTime(lastStatus):'。本页尚未成功检查');
 return <><section className="tc-ths ma-ht"><div><h3>HyperTracker</h3>
 <p>查看 Hyperliquid 分群与持仓变化。数据约每 15 至 20 分钟更新。</p>
 <small role="status">{info.ht??'正在检查'}{info.usage&&' · '+(info.usage.plan==='Free'?'今日':'本月')+'本机用量 '+info.usage.used+' / '+info.usage.limit}</small></div>
 {browser?<p>请在客户端管理连接。</p>:<div className="ma-actions">{info.warn&&<span role="alert">用量已达到套餐的 80%，请注意剩余额度。</span>}<label>套餐 <select value={info.usage?.plan??'Free'} disabled={busy} onChange={e=>void run('htPlan',e.currentTarget.value)}>{['Free','Pulse','Surge','Flow','Stream'].map(p=><option key={p}>{p}</option>)}</select></label><button disabled={busy} onClick={()=>void run('htPrompt')}>{info.ht==='未连接'?'连接':'更换'}</button>
 {info.ht!=='未连接'&&<button disabled={busy} onClick={()=>void run('htRemove')}>断开</button>}</div>}
 <p>富途行情 · {info.quote??'正在检查'}</p></section>
 <section className="tc-ths ma-equity-source"><div><h3>币安股票报价</h3>
 <p>请在币安建只读 Key，不要打开交易和提现</p><small role="status">{equityNote}</small></div>
 {!known?<button disabled={busy||checking} onClick={()=>void run(browser?'status':'htUsage')}>刷新状态</button>:browser?<p>请在客户端管理连接。</p>:<div className="ma-actions">
 <button disabled={busy} onClick={()=>void run('equityPrompt')}>{info.equity==='已保存'?'更换':'连接'}</button>
 {info.equity==='已保存'&&<button disabled={busy} onClick={()=>void run('equityRemove')}>断开</button>}</div>}</section></>
}
export function SourceDialog({which,call,env,close,guide}:{which:'FT'|'TF',call:Sources,env:string,close:()=>void,guide?:(url:string)=>void}){
 const ft=which==='FT';
 const steps=ft?['选账户','连接 OpenD','核对保存']:['选账户','确认范围','扫码授权','核对保存'];
 const [step,stepTo]=useState(2),[port,edit]=useState('11111'),[accounts,found]=useState<Row[]|null>(null);
 const [selected,select]=useState<string[]>([]),[busy,pending]=useState(false),[error,fail]=useState(''),[status,note]=useState(''),[left,tick]=useState(0);
 const saved=useRef(false),last=step===steps.length;
 useEffect(()=>()=>{if(!saved.current)void call({op:ft?'cancelInspect':'cancelScan'}).catch(()=>{})},[call,ft]);
 useEffect(()=>{
  if(!ft||step!==2)return;
  let done=false,wait:ReturnType<typeof setTimeout>;
  const probe=async()=>{
    if(done)return;
    if(!/^\d{4,5}$/.test(port)||Number(port)>65535||Number(port)<1024){fail('检查端口号');return}
    try{
     const r=await call({op:'inspect',port:Number(port)});
     if(done)return;
     if(!r.error&&Array.isArray(r.options)){
       found(r.options.filter((a:Row)=>a.env===env));fail('');return
     }
     fail(r.error??'连不上 OpenD')
    }catch{if(!done)fail('连不上 OpenD')}
    if(!done)wait=setTimeout(probe,2000)
  };
  void probe();return ()=>{done=true;clearTimeout(wait)}
 },[step,port,ft,env,call]);
 useEffect(()=>{
  if(ft||step!==3)return;
  let done=false,expires=0,busy=false;
  const update=async()=>{
    if(busy||!expires||done)return;
    const seconds=Math.max(0,Math.ceil((expires-Date.now())/1000));tick(seconds);
    if(!seconds){fail('二维码已过期');expires=0;return}
    busy=true;
    try{const r=await call({op:'poll'});if(done)return;
      if(r.state==='等待核对保存'){stepTo(4);fail('')}else note(r.state)
    }catch{if(!done){fail('扫码未完成，请换一个二维码');expires=0}}finally{busy=false}
  };
  void call({op:'scan'}).then(r=>{if(!done){expires=r.expires;void update()}}).catch(()=>{if(!done)fail('未取得二维码，请稍后重试')});
  const timer=setInterval(update,1000);
  return ()=>{done=true;clearInterval(timer)}
 },[step,ft,call]);
 const [shareNew,shareChoice]=useState(false)
 useEffect(()=>{let closed=false;if(last)void call({op:'privacy'}).then(v=>{
   if(!closed)shareChoice(!v.explicitOff&&!(ft?selected.map(id=>'ft-'+id):['fund']).some(id=>v.accounts?.[id]===false))
 },()=>{});return ()=>{closed=true}},[last,call,ft,selected])
 async function finish(){
  pending(true);
  try{
   if(ft){
     for(const ref of selected)await call({op:'shareOne',id:'ft-'+ref,enabled:shareNew,approved:true})
     await call({op:'save',port:Number(port),selected});
     try{await call({op:'quotesConnect',port:Number(port)})}catch{fail('已保存账户，但行情未连接。请在设置中检查。');return}
   }else {await call({op:'shareOne',id:'fund',enabled:shareNew,approved:true});await call({op:'accept'})}
   saved.current=true;changed();close()
  }catch{fail('未能保存，请重新连接')}finally{pending(false)}
 }
 return <div className="tc-overlay"><section className="tc-dialog" role="dialog" aria-modal="true" aria-label={ft?'连接富途':'连接同花顺基金'}>
 <div className="tc-dialog-heading"><h2>{ft?last?'选择要显示的账户':'连接富途':last?'授权成功':step===3?'用同花顺 App 扫码':'连接同花顺基金'}</h2><button onClick={close} disabled={busy} aria-label="取消连接">×</button></div>
 <ol>{steps.map((v,i)=><li key={v} className={i+1<step?'tc-done':''} aria-current={step===i+1?'step':undefined}>{v}</li>)}</ol>
 <div className="tc-dialog-body">{error&&<p role="alert" className="tc-error">{error}</p>}
 {ft?!last?<><p>不用填 Key。打开富途官方的 OpenD，登录后这里会自动连接。</p>
 <ul className="tc-perms"><li>找到 OpenD <b>{accounts||error.includes('登录')?'✓':'○'}</b></li><li>已登录 <b>{accounts?'✓':'○'}</b></li></ul>
 {error&&<label>端口<input aria-label="端口" inputMode="numeric" value={port} onChange={e=>{found(null);edit(e.target.value)}}/></label>}
 {accounts?.length===0&&<p>当前环境没有可用的港美股账户，请切换环境。</p>}
 <button onClick={()=>guide?.('https://openapi.futunn.com/futu-api-doc/quick/opend-base.html')}>下载 OpenD ↗</button>
 </>:<>{accounts?.map(a=><label className="ma-choice" key={a.ref}><input type="checkbox" checked={selected.includes(a.ref)} onChange={e=>select(e.target.checked?[...selected,a.ref]:selected.filter(k=>k!==a.ref))}/>
 {a.env==='test'?'模拟':'真实'}账户 · {a.market==='HK'?'港股':'美股'} · 尾号 {a.suffix}</label>)}
 <p>读取余额、持仓和挂单。不会下单、改单、撤单或解锁。</p></>
 :step===2?<><p>仅连接爱基金的场外基金。与同花顺行情授权分开，不包含股票。</p>
 <ul className="tc-perms"><li>基金持仓和收益<b>读取</b></li><li>申购、赎回、撤单<span>不使用</span></li></ul></>:step===3?<><p>打开同花顺 App，扫描本机原生窗口中的二维码，在手机上确认授权，然后回到这里。</p>
 <p role="status">{status} · 剩余 {left} 秒</p></>:<><p>同花顺基金 · 爱基金场外基金</p>
 <p className="tc-warning">同花顺授予的权限本身包含交易能力。MoneyAgent 只放行读取，不使用交易权限。</p><p>凭证保存在本机钥匙串。</p></>}
 {last&&<label><input type="checkbox" checked={shareNew} onChange={e=>shareChoice(e.currentTarget.checked)}/> 允许 Agent 查看余额与持仓。问到资产时，这些数据会发送给 DeepSeek。</label>}
 </div><footer><button disabled={busy} onClick={close}>取消</button>
 {step>2&&!last&&<button onClick={()=>{stepTo(2);fail('');void call({op:'cancelScan'}).catch(()=>{})}}>上一步</button>}
 {last?<button className="tc-primary" disabled={busy||(ft&&!selected.length)} onClick={()=>void finish()}>{ft?'保存':'保存到钥匙串'}</button>:
 step===2&&<button className="tc-primary" disabled={ft&&!accounts?.length} onClick={()=>stepTo(3)}>下一步</button>}</footer></section></div>
}
export function AccountRows({data,env,call,browser}:{data:Row,env:string,call:Sources,browser:boolean}){
 const [active,manage]=useState(''),[err,show]=useState('');
 async function command(op:string){
   try{show('');await call({op});if(op==='opendOff')await call({op:'quotesOff'});changed();manage('')}
   catch{show('操作未完成，请重试')}
 }
 return <>{['FT','TF'].map(source=>{
   const ft=source==='FT',a=ft?data.opend:data.fund;
   if(!a||(!ft&&(env!=='live'||a.state==='未连接'))||(ft&&!a.configured))return null;
   const list=ft?a.items.filter((r:Row)=>r.env===env):[{}];
   if(!list.length&&!a.stale&&a.state!=='正在更新')return null;
   return <React.Fragment key={source}>
    <tr className="ma-group"><th colSpan={4}>{ft?'证券':'基金'}</th></tr>
    {(list.length?list:[{}]).map((r:Row,i:number)=><tr key={i}><td><div className="tc-identity"><b>{source}</b><div><strong>{ft?'富途':'同花顺基金'}</strong><p>{r.market?r.market+' · 尾号 '+r.suffix:ft?'通过本机 OpenD 连接':'爱基金 · 场外基金'}</p></div></div></td>
    <td>{a.state}</td><td>{labelTime(a.at)}</td><td><button onClick={()=>manage(active===source?'':source)}>管理</button></td></tr>)}
    {active===source&&<tr><td colSpan={4}><section className="tc-manage">
     <h3>只读连接</h3><p>断开后不再更新数据，不影响远端账户。</p>{browser?<p>请在客户端管理。</p>:<>
     <button onClick={()=>void command('refresh')}>重试</button> <button className="tc-danger" onClick={()=>void command(ft?'opendOff':'fundOff')}>断开</button>
     {err&&<p role="alert">{err}</p>}</>}</section></td></tr>}
   </React.Fragment>
 })}</>
}
export function EquityView({data,env}:{data:Row,env:string}){
 const ac:Row[]=(data.opend?.items??[]).filter((r:Row)=>r.env===env);
 const funds:Row[]=env==='live'?data.fund?.items??[]:[];
 function table(label:string,keys:string,rows:any[][]){
  return rows.length>0&&<section><h3>{label} · {rows.length}</h3>
   <div className="tc-table-wrap"><table><thead><tr>{keys.split(' ').map(k=><th key={k}>{k}</th>)}</tr></thead>
    <tbody>{rows.map((line,i)=><tr key={i}>{line.map((x,j)=><td key={j}>{React.isValidElement(x)?x:fmt(x)}</td>)}</tr>)}</tbody></table></div></section>
 }
 return <div className="ma-equities">
 <div className="ma-totals">{['HKD','USD','CNY'].map((code,i)=>{
   const selected=ac.filter(a=>a.currency===i+1);
   const unknown=selected.some(r=>r.positions.some((p:Row)=>p.currency!=null&&p.currency!==i+1));
   const value=i===2?funds.length?funds.reduce((s,f)=>s+f.value,0):null:!selected.length||unknown?null:
     selected.reduce((v,a)=>v+a.balance+a.positions.reduce((s:number,p:Row)=>s+p.value,0),0);
   const debt=selected.reduce((s,r)=>s+(r.debt??0),0);
   return <section key={code} title="现金加同币种持仓市值，不含在途资金、应计利息和融资负债"><small>{['港币资产','美元资产','人民币基金'][i]}</small>
    <strong>{fmt(value)} <small>{code}</small></strong>{debt>0&&<small>融资负债 {fmt(debt)}</small>}</section>
 })}</div>
 {data.opend?.stale&&<p role="status">证券数据已过期，请检查 OpenD 是否已登录。</p>}
 {env==='live'&&data.fund?.stale&&<p role="status">{data.fund.state}，显示上次取得的基金数据。</p>}
 {table('证券持仓','股票 账户 数量 可卖 成本价 现价 市值 未实现盈亏',ac.flatMap(a=>a.positions.map((p:Row)=>[p.name||p.symbol,a.suffix,p.qty,p.available,p.cost,p.price,p.value,profit(p.pnl)])))}
 {table('证券挂单','股票 账户 方向 类型 价格 数量 剩余 有效期',ac.flatMap(a=>a.orders.map((o:Row)=>[o.symbol,a.suffix,o.side===1?'买入':o.side===2?'卖出':o.side,o.type===1?'限价':o.type===2?'市价':o.type,o.price,o.qty,o.qty-(o.filled??0),o.expiry===1?'当日':o.expiry])))}
 {table('基金持仓','基金 账户 持有金额 持有份额 持有收益 最新日收益 净值日期',funds.map(f=>[f.name,'爱基金',f.value,f.qty,profit(f.pnl),profit(f.daily),f.navDate]))}
 <footer>富途 {labelTime(data.opend?.at)}{env==='live'&&' · 同花顺基金 '+labelTime(data.fund?.at)+' · 净值每个交易日更新一次，不是实时价格。'}</footer>
 </div>
}

export function Privacy({call,browser}:{call:Sources,browser:boolean}){
 const [ask,review]=useState<{enabled:boolean,securities:boolean}>();
 const [access,set]=useState<Row>(),[busy,pending]=useState(false),[error,fail]=useState('');
 useEffect(()=>{
   if(browser)return;
   let closed=false;
   call({op:'privacy'}).then(v=>{if(!closed)set(v)},()=>{if(!closed)fail('读取开关失败，请重新打开设置。')});
   return ()=>{closed=true};
 },[call,browser]);
 async function share(enabled:boolean,securities:boolean,approved=false){
   if(!access||busy)return;
   if(!approved&&(enabled&&!access.enabled||securities&&!access.securities)){review({enabled,securities});return}
   review(undefined);
   pending(true);fail('');
   try{set(await call({op:'share',enabled,securities,approved:true}))}
   catch{fail('未能保存开关，请重新打开设置核对。')}finally{pending(false)}
 }
 return <section className="tc-ths ma-privacy"><h3>账户隐私</h3>
   {browser?<p>请在客户端管理 AI 读取账户的权限。开关同时适用于两个入口。</p>:<>
   <label><input type="checkbox" disabled={!access||busy} checked={!!access?.enabled} onChange={e=>share(e.currentTarget.checked,false)}/> 让 AI 看到我的余额和持仓</label>
   <p>打开后，余额、持仓和普通挂单会随对话发给 DeepSeek 的模型。关闭仅阻止新的查询，无法收回已发送的内容。</p>
   <label><input type="checkbox" disabled={!access?.enabled||busy} checked={!!access?.securities} onChange={e=>share(true,e.currentTarget.checked)}/> 另含证券和基金持仓</label>
   <p>只分享名称、数量、成本和盈亏。</p>
   {ask&&<div role="group" aria-label="确认共享范围"><p>{ask.securities?'证券和基金的名称、数量、成本和盈亏':'各交易所的余额、持仓和挂单'}会随对话发给 DeepSeek 的模型。两个入口都会生效，确认允许吗？</p><button onClick={()=>review(undefined)}>取消共享</button> <button className="tc-primary" onClick={()=>share(ask.enabled,ask.securities,true)}>确认共享</button></div>}
   {error&&<p role="alert">{error}</p>}</>}
 </section>;
}

const venues=[['现货','spot','spot'],['bStocks','spot','bstocks'],['U 本位合约','usdm','perp'],['TradFi 合约','usdm','tradfi'],['交割和币本位','coin','coin_m'],['期权','options','options'],['Alpha','alpha','alpha']];
export function BinanceMarkets({call}:{call:Sources}){
 const [data,set]=useState<Row[]|null>(null);
 const [issue,report]=useState('');
 useEffect(()=>{
   let active=true;
   const load=async()=>{
     try{const result=await call({op:'publicStatus'});
       if(!Array.isArray(result))throw Error('未取得品种表');
       if(active){set(result);report('')}
     }catch(e){if(active)report(e instanceof Error&&e.message.includes('隔离')?'网络隔离尚未通过验收':'行情服务未响应')}
   };
   void load();const timer=setInterval(load,60000);return ()=>{active=false;clearInterval(timer)}
 },[call]);
 const rows=venues.map(([name,venue,key])=>{
   const info=data?.find(v=>v.venue===venue);
   const other=venue==='coin'?data?.find(v=>v.venue==='usdm'):undefined;
   const count=(info?.markets?.[key]??0)+(venue==='coin'?(info?.markets?.delivery??0)+(other?.markets?.delivery??0):0);
   const bad=!!issue||!count||info?.stale||venue==='coin'&&(!other||other.stale);
   return {name,info,bad,count,details:issue||info?.warning||(bad?'行情取不到':'正常')}
 });
 const failed=rows.filter(v=>v.bad).length;
 const waiting=!data&&!issue;
 return <section className="tc-ths ma-public-source"><div>
  <h3>币安行情</h3>
  <p role="status">{waiting?'正在读取品种表':failed===0?'全部正常':failed===rows.length?'全部取不到':'部分取不到'}</p>
  {rows.map(({name,info,bad,count,details})=><div className="ma-public-line" key={name}>
    <strong>{name}</strong><span>{waiting?'加载中':details}{!bad&&count>0?' · '+count+' 个':''}</span>
    <small>{waiting?'正在检查':info?.asOf?(bad?'上次成功 ':'更新于 ')+labelTime(info.asOf):'尚未成功'}</small>
  </div>)}
 </div></section>
}
