import React,{useEffect,useState,useRef} from 'react'
import {venues,defaults,ceilings,type Platform,type Environment,type Group} from '../../core/src/trade/limits.js'
import {Mark} from './connections.js'
import {sources} from '../../core/src/registry.js'

type State={platform:Platform;ready:Environment[];environments:Environment[];used?:string;day?:string}
type Review={platform:Platform;environment:Environment;symbol:string;summary:string;cost:string;loss:string;stop:string;hash:string;isDefault?:boolean;agreements?:string[]}
type Report={state:string;symbol:string;quantity:string;price:string;stop?:string}
export type TradeClient=(op:'status'|'authorize'|'limits'|'check'|'test'|'confirm'|'disable'|'orders',params?:unknown)=>Promise<any>
const detail={hyperliquid:'永续与现货，API 钱包',binance:'现货与 U 本位合约，本机密钥',okx:'现货与 USDT 永续',futu:'港股与美股，登录 OpenD 后使用',fund:'场外基金申购与赎回'}
const tips={hyperliquid:'到官方 API 页面创建专用钱包。不要使用主钱包私钥。现货由本机监控止损，Mac 必须保持运行。',binance:'先开通合约账户，再登记本机公钥。请确认单向持仓、单币种保证金。现货止损使用最新成交价。',okx:'在全球站创建读取和交易权限，使用买卖模式。未绑定 IP 的密钥可能因闲置失效。',futu:'在 OpenD 选择本机密钥并重启。交易密码只在 OpenD 输入，用完请锁定。模拟止损由本机执行。',fund:'请在同花顺 App 扫码。每一笔申购、赎回都需单独确认。'}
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
export function TradeSettings({client}:{client:TradeClient}){
 const [rows,setRows]=useState<State[]>(blank),[platform,select]=useState<Platform>(),[env,environment]=useState<Environment>('demo')
 const [step,go]=useState(0),[busy,working]=useState(false),[error,setTradeMessage]=useState(''),[review,preview]=useState<Review>()
 const guard=useRef(false)
 const refresh=()=>client('status').then(x=>setRows(x as State[])).catch(()=>setTradeMessage('交易状态未能核对，开通已暂停。'))
 useEffect(()=>{void refresh()},[client])
 const selected=rows.find(x=>x.platform===platform)
 async function run(op:Parameters<TradeClient>[0],body?:unknown){
  if(guard.current)return
  guard.current=true;working(true);setTradeMessage('')
  try{
   const result=await client(op,{platform,environment:env,body})
   if(!result?.ok){setTradeMessage('没有完成，请核对平台状态。');return}
   if(op==='disable'||result.done){select(undefined);await refresh()}
   else if(result.review)preview(result.review)
   else go(step+1)
  }catch{setTradeMessage('操作未确认，请先核对，避免重复操作。')}
  finally{working(false);guard.current=false}
 }
 const count=rows.filter(x=>x.environments.length).length
 return <section id="pref-交易" tabIndex={-1} className="trade15">
 <header><h2>交易</h2><span>已开通 {count} / 5 个平台</span>{!!count&&<button disabled={busy} onClick={()=>{if(confirm('停止全部新订单，撤销开仓挂单并保留止损。删除凭证后本机不能再撤单。'))void run('disable','all')}}>停用全部交易</button>}</header>
 <article>{rows.map(row=><main key={row.platform}><Mark id={row.platform}/><span><b>{sources[row.platform].name}</b><small>{detail[row.platform]}</small></span>
 <span>{row.environments.length?row.environments.map(mode).join('、'):'未开通'}</span>
 {row.ready.length||row.environments.length?<button onClick={()=>{select(row.platform);go(0);environment(row.ready[0]??row.environments[0]);setTradeMessage('')}}> {row.environments.length?'管理':'开通'} </button>:<small>后续版本提供</small>}</main>)}
 <main><Mark id="ths"/><span><b>同花顺 A 股</b><small>没有面向个人的下单接口，仅提供行情与提醒</small></span><span>仅行情</span></main></article>
 <p>停用后停止新订单，撤销会增加持仓的挂单，保留已挂的止损。删除凭证后本机不能再撤单。</p>
 {error&&<p role="alert">{error}</p>}
 {platform&&selected&&<dialog open aria-label="开通交易">
 <h2>{sources[platform].name} · {['选择环境','授权','自动检查','设置限额','试一单'][step]}</h2>
 <p>{tips[platform]}</p>
 {step===0?<>{selected.ready.map(v=><button key={v} onClick={()=>{if(v==='demo'||confirm('确认切换至实盘？实盘交易会使用真实资金。')){environment(v);go(1)}}}>{mode(v)}</button>)}
 {selected.environments.map(v=><button key={v} disabled={busy} onClick={()=>{if(confirm('删除本机交易凭证后不能再撤单，请先检查仓位。'))void run('disable',v)}}>停用{mode(v)}</button>)}</>:
 step===1?<button disabled={busy} onClick={()=>run('authorize')}>打开系统安全窗口</button>:
 step===2?<button disabled={busy} onClick={()=>run('check')}>检查权限和账户模式</button>:
 step===3?<Limits groups={platform==='fund'?['fund']:platform==='futu'?['HK','US']:['crypto']} save={data=>run('limits',data)} busy={busy}/>:
 platform==='fund'?<p>首笔申购需要你确认</p>:review?<OrderReview client={client} review={review}/>:<button disabled={busy} onClick={()=>run('test')}>试挂最小限价单并撤销</button>}
 {error&&<p role="alert">{error}</p>}
 <button disabled={busy} onClick={()=>{select(undefined);preview(undefined)}}>关闭</button></dialog>}
 </section>
}
export function OrderReview({client,review}:{client:TradeClient;review:Review}){
 const locked=useRef(false)
 const [progress,set]=useState(''),[status,update]=useState<Report>()
 async function confirmOrder(){
  if(locked.current)return
  locked.current=true;set('正在提交')
  const timer=setTimeout(()=>set('正在核对结果'),10000)
  try{const r=await client('confirm',{hash:review.hash});if(r?.state)update(r);else set('正在核对结果')}
  catch{set('正在核对结果，请到平台核实，不要重复提交')}finally{clearTimeout(timer)}
 }
 const fund=review.platform==='fund',complete=!fund||(review.agreements?.length===3&&review.agreements.every(s=>/^https:\/\/trade\.5ifund\.com\//.test(s)))
 return status?<OrderStatus report={status}/>:<article className="trade15-card">
 <strong className={review.environment}>{mode(review.environment)}</strong>
 <h2>{review.symbol} · {review.summary}</h2><p>{sources[review.platform].name}{review.isDefault?'（默认）':''}</p>
 <dl><dt>预计花费</dt><dd>{review.cost}</dd><dt>止损时预计亏损</dt><dd>{review.loss}</dd><dt>保护方式</dt><dd>{review.stop}</dd></dl>
 {fund&&complete&&review.agreements?.map((url,i)=><a key={i} href={url} target="_blank" rel="noopener noreferrer">{['基金合同','产品资料概要','风险揭示书'][i]}</a>)}
 <button className="tc-primary" disabled={!complete||!!progress} onClick={confirmOrder}>{progress||(fund?'同意协议并申购':'确认下单')}</button></article>
}
const labels:Record<string,string>={recorded:'已记录',sent:'正在核对结果',unknown:'正在核对结果',pending:'等待成交',partial:'部分成交',filled:'已成交',rejected:'被拒绝',cancelled:'已撤销',expired:'已过期',mismatch:'持仓不一致，请处理'}
export function OrderStatus({report:r}:{report:Report}){
 return <article role="status" className="trade15-card"><strong>{labels[r.state]??'等待核实'}</strong><h2>{r.symbol}</h2><p>成交数量 {r.quantity}　成交均价 {r.price}</p><p>{r.stop}</p></article>
}
