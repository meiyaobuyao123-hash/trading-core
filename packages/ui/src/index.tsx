import {switchToLive,type Decision as ModeDecision,DecisionDialog,DiagnosticExport,TradeSettings,PlatformRecords,type TradeClient} from './trade.js'
import {Pick} from './ticket.js'
import {Connections,Mark} from './connections.js'
import type {SourceId} from '../../core/src/registry.js'
import {Lines} from './charts.js';
import {PlanPane,PlanMonitor} from './planning.js'
import {UpdatePanel,LicensePanel,type LicenseClient} from './license.js';
import {PaperPanel} from './paper.js';
import {BinanceMarkets,Privacy,SourceDialog,AccountRows,TrackerSection,EquityView,useAccounts,type Sources} from './sources.js';
import {PricePreferences,Drafts,WatchPanel,Notify,type StrategyControl} from './strategy.js';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {amount,money,marginMode,leverage,localTime,short} from './format.js';
import Decimal from 'decimal.js';
import type { Connection, ConnectionInput, Draft, Environment, Snapshot, TradingBridge, Venue, View } from '../../core/src/types.js';
import entrances from '../../core/src/entrances.json';
export { entrances };
export type EntryRequest = { venue:Venue; environment:Environment; replace?:string };
export type Page = 'agent' | 'exchanges' | 'assets' | 'strategies' | 'events' | 'settings';
type Bridge = Omit<TradingBridge, 'appearance'|'refresh'> & {
  refresh(id?:string, source?:'manual'|'timer'):Promise<View>
};
export interface AgentRect { x:number; y:number; width:number; height:number }
export interface ShellOptions {
  trade?:TradeClient;
  authorization?:LicenseClient;
  sleepPreference?:(hold?:boolean)=>Promise<boolean>
  noticeMode?:(mode?:number)=>Promise<number>;
  testNotification?:()=>Promise<void>;
  shellAction?:(action:'ready'|'hide'|'exit')=>Promise<void>;
  onAgentFocus?:()=>void;
  onAgentLayout?: (rect:AgentRect, visible:boolean) => void;
  agentPane?: HTMLElement;
  portal?: { sources?:Sources; strategy?:StrategyControl; ths?:(action:ThsAction)=>Promise<ThsState>; status:()=>Promise<string>; open:()=>Promise<void>; handoff?:(entry:EntryRequest)=>Promise<void> };
  bindConnectionDialog?: (open:(trigger:HTMLElement)=>void) => void;
  productName: string; onPage?: (page: Page) => void;
  version?:string; openAgentSettings?: () => void; openGuide?: (url: string) => void;
}
const names: Record<Venue,string> = { binance: '币安', okx: 'OKX', hyperliquid: 'Hyperliquid' };
const states: Record<string,string> = { disconnected: '未连接', validating: '校验中', connected: '已连接', degraded: '部分异常', invalid: '已失效', permission_mismatch: '权限不符' };
const kindNames: Record<string,string> = { spot: '现货', usdm: 'U 本位合约', trading: '交易账户', perpetual: '永续合约' };
const empty: View = { connections: [], snapshots: [], settings: { appearance: 'system' } };
const envName = (e: Environment) => e === 'test' ? '测试网' : '实盘';
const reason = {missing_price:'缺少同所换算行情', stale_price:'行情已过期', invalid_price:'行情无效'};
const codes = {binance:'BN',okx:'OK',hyperliquid:'HL'};
const settingsIcons:Record<string,React.ReactNode>={
  交易:<svg width="20" height="20" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 8h12.500M13 4.500L16.500 8 13 11.500M18 14H5.500M9 10.500L5.500 14 9 17.500"></path></svg>,
  限额:<svg width="20" height="20" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 6h7M15 6h3M4 11h2M10 11h8M4 16h9M17 16h1M13 4.200v3.600M8 9.200v3.600M15 14.200v3.600"></path></svg>,
  通用:<svg width="20" height="20" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 6h14M4 11h14M4 16h14"></path></svg>,
  授权:<svg width="20" height="20" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M7.500 10V8a3.500 3.500 0 0 1 7 0v2M6 10h10v7H6z"></path></svg>,
  关于:<svg width="20" height="20" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M11 4a7 7 0 1 0 0 14a7 7 0 0 0 0-14zM11 10v4.500M11 7.400v.2"></path></svg>,
};
const nav = {
  agent: ['Agent','⌘1',<svg width="21" height="21" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4.5 5h13a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H11l-4.2 3.2V16H4.5A1.5 1.5 0 0 1 3 14.500v-8A1.500 1.500 0 0 1 4.500 5zM7.500 9.200h7M7.500 12.200h4.500"></path></svg>],
  strategies: ['策略','⌘4',<svg width="21" height="21" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 6h7M15 6h3M4 11h2M10 11h8M4 16h9M17 16h1M13 4.200v3.600M8 9.200v3.600M15 14.200v3.600"></path></svg>],
  events: ['记录','⌘5',<svg width="21" height="21" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 3.500h8.500L18 7v11.500H6zM14 3.500V7h4M9 11h6M9 14.500h6"></path></svg>],
  exchanges: ['连接','⌘2',<svg width="21" height="21" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 8h12.500M13 4.500L16.500 8 13 11.500M18 14H5.500M9 10.500L5.500 14 9 17.500"></path></svg>],
  assets: ['资产','⌘3',<svg width="21" height="21" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3.500 6.500h15v11h-15zM3.500 6.500L14 3.500v3M18.500 10.500H15a1.700 1.700 0 0 0 0 3.500h3.500"></path></svg>],
  settings: ['设置','⌘,',<svg width="21" height="21" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M11 7.800a3.200 3.200 0 1 0 0 6.400a3.200 3.200 0 0 0 0-6.400zM11 3v2.200M11 16.800V19M3 11h2.200M16.800 11H19M5.300 5.300l1.600 1.600M15.100 15.100l1.600 1.600M16.700 5.300l-1.600 1.600M6.900 15.100l-1.600 1.600"></path></svg>],
} as const;
function safeMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : '操作未完成，请重试。';
  return text.replace(/sk-(?:ant-)?[\w-]+/gi, '[已过滤]').replace(/\b(?:0x)?[a-f0-9]{64}\b/gi, '[已过滤]').slice(0, 240);
}
function guide(i: ConnectionInput): string {
  if (i.venue === 'binance') return i.environment === 'test'
    ? i.kind === 'spot' ? 'https://testnet.binance.vision/' : 'https://demo.binance.com/' : 'https://www.binance.com/en/my/settings/api-management';
  return i.environment === 'test' ? 'https://www.okx.com/docs-v5/en/#overview-demo-trading-services' : 'https://www.okx.com/account/my-api';
}

function Select(props:React.ComponentProps<'select'>) {
  return <span className="tc-select"><select {...props}/>
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  </span>;
}

const apiPages={
  binance:{test:'在币安测试网的 API 管理页', live:'在币安官网的 API 管理页'},
  okx:{test:'在 OKX 模拟盘的 API 管理页', live:'在 OKX 官网的 API 管理页'}
};
type Column = string | undefined;
function AssetsTable({title,columns,widths,rows,numeric,pnl,received}:{
  title:string;columns:string[];widths:number[];rows:Column[][];numeric:number[];pnl?:number;received:boolean;
}) {
  return <section className="tc-ledger" aria-label={title}>
    <h2>{title} <small>{rows.length}</small></h2>
    <div className="tc-table-wrap" tabIndex={0}><table>
      <colgroup>{widths.map((width,i)=><col key={i} style={{width:width+'%'}} />)}</colgroup>
      <thead><tr>{columns.map((c,i)=><th key={c} className={numeric.includes(i)?'num':''}>{c}</th>)}</tr></thead>
      <tbody>{rows.map((row,n)=><tr key={n}>{row.map((v,i)=>{
        const sign = i===pnl && v ? new Decimal(v).cmp(0) : 0;
        const formatted = i===pnl ? money(v) : i===1 && v ? short(v) : numeric.includes(i) ? amount(v,title==='余额'?row[0]:undefined) : v || '—';
        return <td key={columns[i]} title={i===0||i===1||i===pnl?v:undefined} className={(numeric.includes(i)?'num ':'')+(sign>0?'gain':sign<0?'loss':'')}>
          {sign>0 && !formatted.startsWith('+')?'+':''}{formatted}
        </td>;
      })}</tr>)}</tbody>
    </table></div>
    {!rows.length && <p className="tc-table-empty">{received?'当前没有可展示的'+title:'尚未取得账户数据，请刷新或检查连接状态。'}</p>}
  </section>;
}

const orderText:Record<string,string>={BUY:'买入',SELL:'卖出',LIMIT:'限价',MARKET:'市价',POST_ONLY:'只挂单',IOC:'立即成交或取消',FOK:'全部成交或取消',STOP:'止损',STOP_MARKET:'止损市价',TAKE_PROFIT:'止盈',TAKE_PROFIT_MARKET:'止盈市价',OPEN:'已挂单',NEW:'已挂单',LIVE:'已挂单',PARTIALLY_FILLED:'部分成交',FILLED:'已成交',CANCELED:'已撤销',EXPIRED:'已过期',REJECTED:'已拒绝'};
function orderLabel(s:string){const key=s.toUpperCase();return Object.hasOwn(orderText,key)?orderText[key]:s;}

export function Assets({active,now,snapshots}:{active:Connection[];now:number;snapshots:Snapshot[]}) {
  const alias = (s:Snapshot) => active.find(c => c.id===s.connectionId)?.alias;
  const unhealthy=active.filter(c=>c.state!=='connected');
  const priced = snapshots.filter(s => now - s.fetchedAt <= 90_000 && s.estimate.valueUsdt !== null && active.find(c=>c.id===s.connectionId)?.state==='connected');
  const quoteBuckets=new Map<string,Decimal>();
  for(const s of snapshots)for(const q of s.quoteTotals)if(['USD','USDT','USDC'].includes(q.currency))quoteBuckets.set(q.currency,(quoteBuckets.get(q.currency)??new Decimal(0)).add(q.amount));
  const total = priced.length ? priced.reduce((sum,s) => sum.add(s.estimate.valueUsdt!), new Decimal(0)).toFixed() : null;
  const excluded = snapshots.flatMap(s => s.estimate.excluded.map(e => ({ ...e, alias: active.find(c => c.id === s.connectionId)?.alias })));
  const old = snapshots.some(s => now - s.fetchedAt > 90_000);

  const omitted = new Map<string,Decimal>();
  for(const s of snapshots) if(!priced.includes(s)) for(const q of s.quoteTotals)
    if(['USD','USDC','USDT'].includes(q.currency)) omitted.set(q.currency,(omitted.get(q.currency)??new Decimal(0)).add(q.amount));
  return <>
    {(old || unhealthy.length>0 || snapshots.some(s => s.partial) || snapshots.length<active.length) &&
      <p className="tc-warning">当前连接异常、数据部分缺失或可能过期，估算结果不完整。请刷新后核对。</p>}

    <div className="k7 as">
     <div className="co"><span>可换算资产 · USDT 估算</span><strong className="big" data-testid="estimate" title={total??undefined}>{money(total)}</strong><span>已计入 {priced.length} / {active.length} 个账户</span></div>
     <div className="as2 co"><b>单独列示</b>{[...omitted].map(([unit,v])=><span key={unit}>{money(v.toFixed())} {unit}</span>)}<span>{excluded.length} 项未折算</span></div>
     <div className="as2 co"><b>未实现盈亏</b>{snapshots.map(s=><span key={s.connectionId}>{alias(s)}　{money(s.positions.reduce((v,r)=>v.add(r.unrealizedPnl??0),new Decimal(0)).toFixed())}</span>)}</div>
    </div>
    <div className="g7 g2s tools34"><section className="c7"><h3 className="hd7">余额</h3>{!snapshots.some(x=>x.balances.length)&&<p className="block34">当前没有可展示的余额</p>}{snapshots.flatMap(s=>s.balances.map((r,i)=><div className="ba" key={s.connectionId+i}>
     <b className="cb7">{r.asset}</b><div className="co"><b>{alias(s)}</b><small>占用 {amount(r.used)} {Number(r.debt)>0?' · 负债 '+amount(r.debt):''}</small><span className="meter34"><i style={{width:Math.min(100,Math.max(0,100*Number(r.used)/(Number(r.total)||1)))+'%'}}/></span></div><div className="rt co"><b>{amount(r.total)}</b><small>可用 {amount(r.free)}</small></div>
    </div>))}</section>
    <div className="g7"><section className="c7 block34 g7"><h3>持仓</h3>
    {snapshots.flatMap(s=>s.positions.map((r,i)=><article key={s.connectionId+i}><div className="sb"><b>{r.market} · {alias(s)}</b><span className="t7">{r.side==='long'?'多':'空'} {amount(r.quantity)} {marginMode(r.marginMode)} {leverage(r.leverage)}</span></div>
     <Lines data={[['强平',r.liquidationPrice],['入场',r.entryPrice],['标记',r.markPrice],...s.orders.filter(o=>o.market===r.market).map(o=>['挂单',o.price] as [string,unknown])]}/>
     <small>未实现盈亏 {amount(r.unrealizedPnl)} {r.contracts&&' · '+amount(r.contracts)+' 张'}</small></article>))}</section>
     <section className="c7 block34"><h3>普通挂单</h3>{snapshots.flatMap(s=>s.orders.map((r,i)=><div className="kv7" key={s.connectionId+i}><span>{r.market} · {alias(s)}<br/>{orderLabel(r.side)} {orderLabel(r.type)} · {amount(r.price)} × {amount(r.quantity)}</span><span>{orderLabel(r.status)} · 剩余 {amount(r.remaining)}<br/>{localTime(r.createdAt,now)}</span></div>))}</section></div></div>
    <details className="tc-more">
      <summary>换算明细（{new Set(excluded.map(e=>e.asset)).size} 个币种没计入）</summary>
      {snapshots.some(s=>Array.isArray(s.estimate.sources)&&s.estimate.sources.some(p=>typeof p==='string'&&p.includes('(USDT0)'))) && <p>Hyperliquid 的 USDT0 按 USDT 计价，使用 USDT0/USDC 现货中间价换算。</p>}
      <p>只用同一交易所的公开行情。按报价币分别汇总（原币净权益，未换算）</p>
      <p>{[...quoteBuckets].map(([unit,v])=><span className="num" key={unit} title={v.toFixed()}>{money(v.toFixed())} {unit}</span>)}</p>
      {excluded.map((e,i)=><p key={i}>{e.alias} · {e.asset} <span className="num">{amount(e.quantity,e.asset)}</span> · {reason[e.reason]}</p>)}
    </details>
    <footer className="tc-notes">{snapshots.map(s=><span key={s.connectionId}>{alias(s)} · 数据截至 <time>{localTime(s.fetchedAt,now)}</time>
      {now-s.fetchedAt>300_000?'（已过期）':now-s.fetchedAt>90_000?'（可能过期）':''}</span>)}
      {snapshots.flatMap(s=>s.warnings).map((w,i)=><span key={i}>{w}</span>)}
      <span>挂单不含条件单和算法单，本页不能交易</span></footer>
  </>;
}

type ThsAction='thsStatus'|'thsCheck'|'thsPrompt'|'thsRemove';
type ThsState={state:'empty'|'checking'|'ready'|'partial'|'invalid'|'daily'|'offline';checked?:string;failed?:string[]};
const thsNames:Record<string,string>={cn_search:'证券查询',cn_quote:'行情',cn_candles:'日线',cn_limit_up:'涨跌停',cn_dragon_tiger:'龙虎榜',cn_fundamentals:'财务',cn_news:'资讯',cn_screen:'选股'};
function ThsSection({call}:{call:NonNullable<NonNullable<ShellOptions['portal']>['ths']>}){
 const [info,update]=useState<ThsState>({state:'checking'});
 const [waiting,setWaiting]=useState(false);
 const [error,setError]=useState('');
 useEffect(()=>{
   let canceled=false;
   async function status(){
     if(!document.hidden&&!waiting)try{const s=await call('thsStatus');if(!canceled)update(s)}
     catch{if(!canceled)update({state:'offline'})}
   }
   void status();const timer=setInterval(status,2000);
   return ()=>{canceled=true;clearInterval(timer)};
 },[call,waiting]);
 const doAction=async(action:ThsAction)=>{
   setWaiting(true);setError('');
   try{update(await call(action))}
   catch{setError('同花顺操作未完成，请重试')}
   finally{setWaiting(false)}
 };
 const {state,checked,failed=[]}=info;
 const titles={empty:'还没录入',checking:'正在检查…',ready:'正常',partial:'部分可用',invalid:'Key 无效',daily:'今天已停',offline:'连不上'};
 const detail={empty:'',checking:'',ready:checked?'8 类数据都能查 · '+checked.slice(5,16).replace('T',' ')+' 检查':'',
   partial:(8-failed.length)+' 类能查，'+failed.map(t=>thsNames[t]).join('、')+'暂时查不到',
   invalid:'同花顺不认这个 Key，请重新录入',daily:'今天的额度用完了，北京时间明天 0 点后再查',offline:'暂时连不上同花顺，Key 没有丢'};
 const busy=waiting||state==='checking';
 return <section tabIndex={-1} id="pref-数据源"><h2>数据源</h2>
   <p>Key 只保存在这台 Mac 的钥匙串里，不交给 AI。</p>
   <div className="tc-ths" data-status={state}>
    <span><h3>同花顺</h3><p>A 股、指数和 ETF 行情，只查询，不能下单</p><small aria-live="polite">{error||detail[state]}</small></span>
    <span className="tc-ths-state">{titles[state]}</span>
    {['partial','offline','ready'].includes(state)&&<button disabled={busy} onClick={()=>void doAction('thsCheck')}>重新检查</button>}
    <button disabled={busy} className={['empty','invalid'].includes(state)?'tc-primary':''} onClick={()=>void doAction('thsPrompt')}>{state==='empty'?'录入 Key':'更换 Key'}</button>
    {!['empty','checking'].includes(state)&&<button disabled={busy} onClick={()=>void doAction('thsRemove')}>删除</button>}
   </div></section>
}
function Shell({ bridge, options }: { bridge: Bridge; options: ShellOptions }) {
  const reviewSerial=useRef(0)
  const [quit,reviewExit]=useState<string[]>()
  const [reviewOpen,dialogVisible]=useState(false)
  useEffect(()=>{
    // Embedded chat is a native sibling above the shell, outside the CSS stacking context.
    const check=()=>dialogVisible(!!document.querySelector('dialog[open]'))
    const observer=new MutationObserver(check)
    observer.observe(document.body,{subtree:true,attributes:true,attributeFilter:['open'],childList:true})
    return ()=>observer.disconnect()
  },[])
  useEffect(()=>{
    if(!options.shellAction)return
    const request=async()=>{
      void options.shellAction?.('ready').catch(()=>{})
      const n=++reviewSerial.current
      reviewExit(['正在核对策略和保护单…'])
      try{
        const [ledger,inbox]=await Promise.all([options.trade?.('history'),options.portal?.strategy?.({op:'events'})])
        if(n!==reviewSerial.current)return
        const active=(ledger?.strategies??[]).filter((s:{state:string})=>s.state!=='已结束')
        const count=(inbox?.items??[]).filter((s:{state:string})=>s.state!=='已结束').length
        const details=active.map((s:{symbol:string;local?:boolean;environment?:string})=>(s.environment==='live'?'实盘，使用真实资金 · ':'')+s.symbol+' · '+(s.local?'本机止损将失效':'平台已挂止损继续有效，程序停止管理'))
        if(count)details.push(count+' 条模拟策略或提醒停止检查')
        if(!active.length&&!count&&Array.isArray(ledger?.strategies)&&!ledger.unverified&&Array.isArray(inbox?.items)){
          await options.shellAction?.('ready');await options.shellAction?.('exit')
          return
        }
        if(!details.length)details.push('请在平台核实持仓和保护状态。')
        reviewExit(details)
      }catch{if(n===reviewSerial.current)reviewExit(['当前无法核对持仓，请在平台检查止损。'])}finally{void options.shellAction?.('ready').catch(()=>{})}
    }
    window.addEventListener('ma:quit-review',request)
    void options.shellAction('ready').catch(()=>{})
    return ()=>{++reviewSerial.current;window.removeEventListener('ma:quit-review',request)}
  },[options])
  const [notes,setNotes]=useState(false),[focusId,setFocusId]=useState('');
  const [route, navigateTo] = useState<Page>('agent');
  const [protect,setProtect]=useState(document.documentElement.dataset.winddown||'')
  const page=protect&&!['strategies','events','settings'].includes(route)?'strategies':route
  const setPage=(p:Page)=>{if(!document.documentElement.dataset.winddown||['strategies','events','settings'].includes(p))navigateTo(p)}; const [environment, setEnvironment] = useState<Environment>('live');


  const [view, setView] = useState<View>(empty); const [loading, setLoading] = useState(true);
  const [error, setError] = useState(''); const [manage,setManage] = useState('');
  const [busy, setBusy] = useState(false); const [wizard, setWizard] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null); const [disconnect, setDisconnect] = useState<Connection | null>(null);
  const [input, setInput] = useState<ConnectionInput>({ venue: 'binance', environment: 'live', kind: 'spot', alias: '币安' });
  const [selected, setSelected] = useState('all');
  const [now, setNow] = useState(Date.now()); const attempt = useRef(0); const refreshing = useRef(false);
  const revision=useRef(0);
  const apply = (v: View) => { revision.current++;setView(v); setError(''); };
  const run = async (action: () => Promise<void>) => { setBusy(true); setError(''); try { await action(); } catch (e) { setError(safeMessage(e)); } finally { setBusy(false); } };
  const refresh = async (source:'manual'|'timer'='manual') => {
    if (refreshing.current || !navigator.onLine) return; refreshing.current = true;
    const before=revision.current;
    try {
      const latest=await bridge.refresh(undefined,source);
      if(before===revision.current)apply(latest);
    } catch (e) { setError(safeMessage(e)); } finally { refreshing.current = false; setNow(Date.now()); }
  };
  useEffect(() => { void bridge.view().then(apply).catch(e => setError(safeMessage(e))).finally(() => setLoading(false)); }, []);
  useEffect(()=>{
    const update=()=>{
      const ticket=++revision.current;
      void bridge.view().then(v=>{if(ticket===revision.current)apply(v)}).catch(e=>setError(safeMessage(e)));
    };
    window.addEventListener('trading:updated',update);
    return ()=>window.removeEventListener('trading:updated',update);
  },[]);
  useEffect(() => { options.onPage?.(page); }, [page]);

  const extra=options.portal?.sources;
  const [shareDraft,allowDraft]=useState(false);
  const [canShare,enableChoice]=useState(false);
  useEffect(()=>{
    if(wizard!==4||!extra||options.portal?.handoff)return;
    let stale=false;enableChoice(false);allowDraft(false);
    void extra({op:'privacy'}).then(v=>{if(!stale){allowDraft(v.explicitOff!==true);enableChoice(true)}},()=>{});
    return ()=>{stale=true};
  },[wizard,extra]);
  const [more,setMore]=useState<''|'FT'|'TF'>('');
  const [stocks,setStocks]=useState(false);
  const [planning,plan]=useState(false)
  useEffect(()=>{if(page!=='assets')plan(false)},[page])
  const portfolio=useAccounts(extra,!!options.portal?.strategy||page==='assets'||page==='exchanges');
  const hasOther=!!extra&&(portfolio.opend?.configured||environment==='live'&&portfolio.fund?.state&&portfolio.fund?.state!=='未连接');
  const useOther=stocks&&hasOther&&page==='assets';
  const [picker,setPicker]=useState(false)
  const [chosen,choose]=useState<SourceId|null>(null)
  const [paperAssets,showPaper]=useState(true)
  const [liveReady,readyLive]=useState(false),[real,setReal]=useState(false),[question,askLive]=useState<ModeDecision>()
  const [demoReady,readyDemo]=useState(false)
  const [demoSelected,selectDemo]=useState<boolean>()
  useEffect(()=>{
    function restrict(){
      const mode=document.documentElement.dataset.winddown||''
      setProtect(mode)
      if(mode){navigateTo('strategies');selectDemo(mode==='platform');setSection('交易')}
    }
    restrict()
    window.addEventListener('ma:winddown',restrict)
    return ()=>window.removeEventListener('ma:winddown',restrict)
  },[])
  const platformView=!!options.trade&&(demoReady||real&&liveReady||protect==='platform')&&demoSelected!==false
  useEffect(()=>{
    let active=true
    if(!options.trade||!['strategies','events','assets'].includes(page))return
    const client=options.trade
    const check=async()=>{
      try{
        const rows=await client('status')
        const bound=rows.some((r:{environments:string[]})=>r.environments.includes('demo'))
        if(active)readyLive(rows.some((r:{environments:string[]})=>r.environments.includes('live')))
        // Keep the last known order records accessible even after a channel is disabled.
        const platformArchive=!bound&&page!=='assets'?await client('history'):null
        if(active)readyDemo(bound||!!platformArchive?.strategies?.length||!!platformArchive?.halt)
      }catch{/* Preserve the last view during an interruption. */}
    }
    void check()
    return ()=>{active=false}
  },[options.trade,page])
  const [category,setCategory]=useState('全部')
  const [testNote,setNotice]=useState('')
  useEffect(()=>{const go=()=>showPaper(true);window.addEventListener('ma:paper',go);return()=>window.removeEventListener('ma:paper',go)},[])
  const modal = !!(wizard || disconnect || more || chosen);
  const [hold,setHold]=useState(true)
  useEffect(()=>{void options.sleepPreference?.().then(setHold).catch(()=>setNotice('未取得睡眠偏好'))},[])
  const [alertMode,setAlertMode]=useState(0)
  const [alertResult,setAlertResult]=useState('')
  const prefer=(mode?:number)=>void options.noticeMode?.(mode).then(v=>{
    setAlertMode(v);setAlertResult((v&3)===1?'已允许':'')
  }).catch(e=>setAlertResult(typeof e==='string'?e:'无法保存提醒偏好'))
  useEffect(()=>{
    if(page==='settings')prefer()
  },[page])
  useEffect(()=>{
    let timer:number|undefined
    const open=(e:Event)=>{
      const id=(e as CustomEvent).detail
      if(typeof id!=='string'||modal)return
      window.clearInterval(timer)
      const order=id.startsWith('order-')
      selectDemo(order)
      setNotes(false)
      setPage(id?'strategies':'events')
      if(!order){setFocusId(id);return}
      let attempts=0
      timer=window.setInterval(()=>{
        const row=document.getElementById(id)
        if(row||++attempts>=30)window.clearInterval(timer)
        if(row instanceof HTMLDetailsElement)row.open=true
        row?.scrollIntoView({block:'center'})
      },100)
    }
    window.addEventListener('ma-notice',open)
    return ()=>{window.removeEventListener('ma-notice',open);window.clearInterval(timer)}
  },[modal])
  const pane = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const [online,setOnline] = useState(navigator.onLine);
  const [section,setSection] = useState(options.trade?'交易':'通用');
  const [webState,setWebState]=useState('starting');
  const [replacing,setReplacing]=useState(false);
  useEffect(()=>{
    if(!options.portal)return;
    const update=()=>void options.portal!.status().then(setWebState).catch(()=>setWebState('offline'));
    update(); window.addEventListener('trading:portal',update);
    return ()=>window.removeEventListener('trading:portal',update);
  },[page]);
  useEffect(()=>{
    const update=()=>setOnline(navigator.onLine);
    window.addEventListener('online',update); window.addEventListener('offline',update);
    return ()=>{window.removeEventListener('online',update);window.removeEventListener('offline',update);};
  },[]);
  useLayoutEffect(()=>{
    const host=pane.current!;
    if(options.agentPane && options.agentPane.parentElement!==host)host.append(options.agentPane);
    const measure=()=>{
      const {x,y,width,height}=host.getBoundingClientRect();
      if(width>=1 && height>=1) options.onAgentLayout?.({x,y,width,height},page==='agent' && !modal && !notes && !reviewOpen);
    };
    const observer=new ResizeObserver(measure);
    observer.observe(host); measure();
    return ()=>observer.disconnect();
  },[page,modal,online,notes,reviewOpen]);
  useLayoutEffect(()=>{
    if(!modal)return;
    const dialog=document.querySelector<HTMLElement>('.tc-dialog')!;
    const focus=()=>dialog.querySelector<HTMLElement>('button:not(:disabled)')?.focus();
    const contain=(event:FocusEvent)=>{ if(!dialog.contains(event.target as Node))focus(); };
    focus();
    document.addEventListener('focusin',contain,true);
    return ()=>{document.removeEventListener('focusin',contain,true);const button=trigger.current;queueMicrotask(()=>button?.focus());};
  },[modal,!!disconnect]);
  useLayoutEffect(()=>{
    if(wizard)document.querySelector<HTMLElement>('.tc-dialog-heading button')?.focus();
  },[wizard]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (modal || !event.metaKey || event.altKey || event.ctrlKey) return;
      const target = ({ '1': 'agent', '2': 'exchanges', '3': 'assets', '4':'strategies', '5':'events', ',': 'settings' } as Record<string,Page>)[event.key];
      if (target) { event.preventDefault(); event.stopPropagation(); setPage(target); }
    };
    const navigate = (event: Event) => { if(modal)return; const p = (event as CustomEvent).detail; if (entrances.pages.includes(p)) setPage(p); };
    document.addEventListener('keydown', key, true); window.addEventListener('trading:navigate', navigate);
    return () => { document.removeEventListener('keydown', key, true); window.removeEventListener('trading:navigate', navigate); };
  }, [modal]);
  useEffect(() => {
    if (!wizard && !disconnect) return;
    const key=(event:KeyboardEvent)=>{
      if(event.key==='Escape'){event.preventDefault(); if(wizard)cancel();else if(more)setMore('');else {setDisconnect(null);setReplacing(false);setError("");}}
      if(event.key==='Tab'){
        const dialog=document.querySelector('.tc-overlay .tc-dialog');
        const nodes=Array.from(dialog?.querySelectorAll<HTMLElement>('button:not(:disabled),input,select')??[]);
        if(!nodes.length)return;
        const index=nodes.indexOf(document.activeElement as HTMLElement);
        event.preventDefault();nodes[(index+(event.shiftKey?-1:1)+nodes.length)%nodes.length].focus();
      }
    };
    document.addEventListener('keydown',key,true);
    return()=>document.removeEventListener('keydown',key,true);
  },[wizard,disconnect]);
  useEffect(() => {
    let previous = Date.now(); const timer = setInterval(() => {
      setNow(Date.now());
      if(options.portal)return;
      const interval = document.hidden ? 120_000 : 30_000;
      if (Date.now() - previous >= interval) { previous = Date.now(); void refresh('timer'); }
    }, 1000);
    // Both MoneyAgent views subscribe to the same host clock. A hidden page
    // refreshes only on every fourth tick. Other integrations keep local timers.
    const tick=(event:Event)=>{
      if(options.portal && (!document.hidden || (event as CustomEvent).detail==='background'))void refresh('timer');
    };
    window.addEventListener('trading:tick',tick);
    const resume = () => { if (!document.hidden) void refresh('timer'); };
    window.addEventListener('online', resume); document.addEventListener('visibilitychange', resume);
    return () => { clearInterval(timer); window.removeEventListener('trading:tick',tick);window.removeEventListener('online', resume); document.removeEventListener('visibilitychange', resume); };
  }, []);
  const cancel = () => { attempt.current++; setWizard(0); setDraft(null); setBusy(false); setError(''); void bridge.cancel().catch(() => {}); };

  const start = (button:HTMLElement,venue:Venue='binance',env:Environment='live',replace?:Connection) => {
    if(options.portal?.handoff){
      void run(()=>options.portal!.handoff!({venue,environment:env,replace:replace?.id}));return;
    }
    if(modal || busy)return;
    setEnvironment(env);setPage('exchanges');
    if(replace){
      trigger.current=button;setReplacing(true);setDisconnect(replace);return;
    }
    trigger.current=button; attempt.current++;
    setInput({venue,environment:env,kind:venue==='binance'?'spot':venue==='okx'?'trading':'perpetual',alias:'新连接'});
    setDraft(null);setWizard(1);setError('');
  };
  useEffect(()=>{
    const open=(event:Event)=>{
      const venue=(event as CustomEvent).detail
      if(!['binance','hyperliquid','okx'].includes(venue))return
      const button=document.querySelector<HTMLButtonElement>('.tc-rail button[aria-label="连接"]')
      if(button)start(button,venue,'live')
    }
    window.addEventListener('ma:choose-venue',open);return()=>window.removeEventListener('ma:choose-venue',open)
  })
  useLayoutEffect(()=>{options.bindConnectionDialog?.(button=>start(button));},[environment]);
  useEffect(()=>{
    if(!options.portal || options.portal.handoff)return;
    const receive=(event:Event)=>{
      const entry=(event as CustomEvent<EntryRequest>).detail;
      const c=view.connections.find(c=>c.id===entry.replace && c.venue===entry.venue && c.environment===entry.environment);
      if(entry.replace && !c)return;
      start(document.querySelector<HTMLButtonElement>('.tc-rail button[aria-label="连接"]')!,entry.venue,entry.environment,c);
    };
    window.addEventListener('trading:connect',receive);
    return ()=>window.removeEventListener('trading:connect',receive);
  },[modal,busy,view]);
  const validate = () => {
    const validationRevision = ++attempt.current;
    void run(async () => {
      let result: Draft | null;
      try { result = await bridge.validate(input); } catch (e) { if (validationRevision !== attempt.current) return; throw e; }
      if (validationRevision !== attempt.current) return;
      if (result) { setDraft(result); setWizard(4); } else setError('已取消安全输入，未保存连接。');
    });
  };
  const visible = view.connections.filter(c => page==='exchanges'?category!=='证券与基金':c.environment === environment);
  const active = selected === 'all' ? visible : visible.filter(c => c.id === selected);
  const snapshots = view.snapshots.filter(s => active.some(c => c.id === s.connectionId));

  const notice = (c: Connection) => c.venue === 'hyperliquid' ? '观察模式（只读）' : c.venue === 'binance' && c.environment === 'test'
    ? '测试网无法校验权限（测试网无真实资金）' : '权限已校验 · 只读';

  const management=visible.find(c=>c.id===manage);
  const showEnv=page==='exchanges'||page==='assets'&&!planning&&!paperAssets;
  const hl=input.venue==='hyperliquid';
  const steps=hl?['选账户','填地址','读取校验','核对保存']:['选账户','创建 Key','安全输入','核对保存'];
  const [strategyTab,tabStrategy]=useState('交易策略'),[heading,detailTitle]=useState('')
  const [guideText,setGuideNotice34]=useState('')
  useEffect(()=>{
    const assets=()=>{showPaper(false);setEnvironment('live')}
    const visits=()=>{setPage('events');records('事件');setReal(false);selectDemo(false)}
    const connect=()=>setPage('exchanges')
    const guide=(e:Event)=>setGuideNotice34(String((e as CustomEvent).detail))
    window.addEventListener('ma:assets',assets);window.addEventListener('ma:records',visits);window.addEventListener('ma:guide',guide);window.addEventListener('ma:connections',connect)
    return()=>{window.removeEventListener('ma:assets',assets);window.removeEventListener('ma:records',visits);window.removeEventListener('ma:guide',guide);window.removeEventListener('ma:connections',connect)}
  },[])
  const [recordTab,records]=useState('事件')
  useEffect(()=>{detailTitle('')},[page,platformView])
  const visitStrategy=(id='')=>{setFocusId(id);setReal(false);selectDemo(false);setPage('strategies')}
  const [notice17,show17]=useState<ModeDecision>()
  const [clock17,skew17]=useState(false)
  useEffect(()=>{
    const trade=options.trade
    if(!trade)return
    let active=true
    const check=async()=>{
      try{
       const h=await trade('history'),day=new Date().toISOString().slice(0,10)
       if(!active)return
       if(h.clockWarning&&Date.now()-h.clockWarning<86400000&&localStorage.getItem('clockNotice')!==String(h.clockWarning)){
        skew17(true);localStorage.setItem('clockNotice',String(h.clockWarning))
       }
       const due=h.age?.filter((r:any)=>r.platform==='hyperliquid'&&r.days<=7)
       if(due?.length&&localStorage.getItem('walletNotice')!==day){
        show17({title:'交易授权即将到期',message:'最后 24 小时暂停新开仓，请在平台核对 API 钱包及持仓，保留止损。',details:due.map((r:any)=>(r.environment==='demo'?'平台模拟':'实盘')+' · Hyperliquid 剩余 '+r.days+' 个整天'),confirmText:'更换 Key',cancelText:'稍后处理',accept:()=>openTrade()})
        localStorage.setItem('walletNotice',day)
       }
      }catch{/* The broker may still be starting. */}
    }
    void check();const t=window.setInterval(check,60000)
    return ()=>{active=false;clearInterval(t)}
  },[options.trade])
  const openTrade=()=>{setSection('交易');setPage('settings')}
  const pickDemo=()=>{setReal(false);demoReady||protect==='platform'?selectDemo(true):openTrade()}
  const liveHint='请先在设置中核对平台授权'
  return <div className="tc-shell ap pg" data-route={page}>
    <nav className="tc-rail rl" aria-label="主导航" inert={modal}>
      <img className="ma-logo lg" width="42" height="42" alt={options.productName} src={appLogo}/>
      {(Object.keys(nav) as Page[]).map(id=>{
        const [title,key,icon]=nav[id];
        return <button key={id} disabled={!!protect&&!['strategies','events','settings'].includes(id)} className={id===page?'on':''} aria-label={title} title={title+'（'+key+'）'} aria-current={id===page?'page':undefined} onClick={()=>setPage(id)}>{icon}{title}</button>;
      })}
    </nav>
    <div className="tc-screen mn" inert={modal}>
      {protect&&<aside className="sb nt w" role="alert"><b>授权已到期或停用，只能减仓。请处理持仓和挂单。</b><div>
        <button className="b7 g" onClick={()=>window.dispatchEvent(new Event('ma:verify'))}>立即核对</button>
        <button className="b7 p" onClick={()=>window.dispatchEvent(new Event('ma:renew'))}>续费</button>
      </div></aside>}
      {clock17&&<aside className="nt w" role="alert">本机与交易平台时差超过 2 秒，请检查自动对时。<button className="b7 o" onClick={()=>skew17(false)}>知道了</button></aside>}
      {page!=='agent'&&<header className="tc-heading tb">{planning&&<button className="b7 o" aria-label="返回资产" onClick={()=>plan(false)}>‹ 返回</button>}<h1>{planning?'资产规划':heading&&page==='strategies'&&!platformView?heading:nav[page][0]}</h1>
        {page==='events'&&!platformView&&<nav className="tab7">{['事件','成交','我的判断'].map(t=><button key={t} className={recordTab===t?'on':''} onClick={()=>records(t)}>{t}</button>)}</nav>}
        {(page==='strategies'||page==='events')&&<div className="s7 tc-segments" aria-label="记录环境">
          <button className={!platformView?'on':''} aria-pressed={!platformView} onClick={()=>{setReal(false);selectDemo(false)}}>模拟盘</button>
          <button title={demoReady?'平台模拟':'前往设置开通交易'} className={platformView&&!real?'on':''} aria-pressed={platformView&&!real} onClick={pickDemo}>平台模拟</button>
          <button disabled={!liveReady} title={liveReady?'实盘，使用真实资金':liveHint} className={platformView&&real?'on':''} aria-pressed={real&&platformView} onClick={()=>{if(options.trade)void switchToLive(options.trade,askLive,()=>{setReal(true);selectDemo(true)}).catch(()=>openTrade())}}>实盘</button>
          {question&&<DecisionDialog choice={question} onClose={()=>askLive(undefined)}/>}</div>}
        {page==='exchanges'&&<div className="s7 tc-segments" aria-label="连接类型" role="group">{['全部','加密','证券与基金'].map(v=><button className={category===v?'on':''} key={v} aria-pressed={category===v} onClick={()=>{setCategory(v);setManage('')}}>{v}</button>)}</div>}
        {page==='assets'&&!planning&&options.portal?.strategy&&<button className="b7 o" onClick={()=>plan(true)}>资产规划</button>}
        {page==='assets'&&!planning&&<div className="s7 tc-segments"><button className={paperAssets?'on':''} aria-pressed={paperAssets} onClick={()=>showPaper(true)}>模拟盘</button><button className={!paperAssets&&environment==='test'?'on':''} aria-pressed={!paperAssets&&environment==='test'} onClick={()=>{if(!view.connections.some(c=>c.environment==='test')&&!demoReady)return openTrade();showPaper(false);setEnvironment('test')}}>平台模拟</button><button title="仅查看资产" className={!paperAssets&&environment==='live'?'on':''} aria-pressed={!paperAssets&&environment==='live'} onClick={()=>{showPaper(false);setEnvironment('live')}}>实盘</button></div>}
        <span className="sp0"/>
        {options.portal?.strategy&&<Notify call={options.portal.strategy} open={notes} toggle={setNotes} go={visitStrategy} settings={page==='settings'}/>}
        {!protect&&page==='strategies'&&(!heading||platformView)&&<button className="b7 p" onClick={()=>setPage('agent')}>{!platformView&&strategyTab==='盯盘提醒'?'新建提醒':'新建策略'}</button>}
        {page==='exchanges'&&<button className="b7 p" onClick={()=>{setPicker(true);choose('ths')}}>添加连接</button>}
        <div id="page-actions"/>
      </header>}
      {options.authorization&&<LicensePanel call={options.authorization} header/>}
      {!online && <div className="tc-offline" role="status">当前离线。保留的数据可能已经过期，网络恢复后会重新校验。</div>}
      {guideText&&<button className="b7" onClick={()=>setGuideNotice34("")}>{guideText}　×</button>}
      {options.portal?.strategy&&<PlanMonitor call={options.portal.strategy} trade={options.trade} view={view} other={portfolio} ready={!loading}/>}
      <div className="tc-stage">
        {page==='agent'&&options.portal?.strategy&&<Drafts readFund={extra} visit={visitStrategy} edit={()=>{pane.current?.querySelector('iframe')?.focus();options.onAgentFocus?.()}} trade={options.trade} call={options.portal.strategy} go={k=>{setPicker(false);setPage("exchanges");if(k==="ths"||k==="ht"||k==="futu")choose(k)}}/>}
         {page==='agent'&&options.portal?.strategy&&<PlanPane call={options.portal.strategy} view={view} go={()=>pane.current?.querySelector('iframe')?.focus()} agent ready={!loading}/>}
        <div ref={pane} className="tc-agent" aria-hidden={page!=='agent' || modal}/>
        {page!=='agent' && <main className="tc-main" key={page}>
          {(page==='strategies'||page==='events')&&platformView&&options.trade&&<PlatformRecords env={real?'live':'demo'} key={String(protect)+String(real)} restricted={!!protect} go={()=>setPage('agent')} client={options.trade} events={page==='events'}/>}
          {page==='events'&&!platformView&&options.portal?.strategy&&<PaperPanel view="events" call={options.portal.strategy} tab={recordTab}/>}
          {page==='strategies'&&!platformView&&options.portal?.strategy&&<WatchPanel liveReady={liveReady} key={protect||'normal'} restricted={!!protect} focusId={focusId} call={options.portal.strategy} go={()=>setPage('agent')} tab={strategyTab} change={tabStrategy} heading={detailTitle} />}
          {error && !modal && <p role="alert" className="tc-error">{error}</p>}
          {showEnv&&page==='assets'&&(hasOther||visible.length>0)&&<div className="fx tools34">
            {hasOther&&<div className="s7"><button className={!stocks?'on':''} onClick={()=>setStocks(false)}>加密</button><button className={stocks?'on':''} onClick={()=>setStocks(true)}>证券和基金</button></div>}
            {!useOther&&!!visible.length&&<Pick label="查看账户" value={selected} choose={setSelected} items={[['all','全部账户'],...visible.map(c=>[c.id,c.alias] as [string,string])]}/>}
            <button className="b7" onClick={()=>useOther&&extra?void run(async()=>{await extra({op:'refresh'})}):void run(refresh)} disabled={busy}>刷新</button></div>}
          {loading ? <div aria-label="加载中" className="tc-skeleton"><div/><div/><div/></div> :
          showEnv&&(page==='exchanges'||!visible.length&&!useOther)&&<Connections category={page==='assets'?'全部':category} options={options} portfolio={portfolio} active={visible} start={start} manage={id=>{setPage('exchanges');setManage(id)}} other={setMore} assets={page==='assets'} choose={id=>{setPicker(false);choose(id)}} chosen={chosen} picker={picker} selectedId={manage} trade={openTrade}
              replace={(el,c)=>start(el,c.venue,c.environment,c)}
              disconnect={(el,c)=>{trigger.current=el;setReplacing(false);setDisconnect(c);setError('')}}
              tools={<>
              {extra&&hasOther&&category!=='加密'&&<table className="tbl"><tbody><AccountRows data={portfolio} env={environment} call={extra} browser={!!options.portal?.handoff}/></tbody></table>}
              <details className="c7 block34"><summary>管理行情与隐私</summary>
              {options.portal?.ths&&<ThsSection call={options.portal.ths}/>}
              {extra&&<Privacy call={extra} browser={!!options.portal?.handoff}/>}
              {options.portal?.strategy&&<BinanceMarkets call={options.portal.strategy}/>}
              {extra&&<TrackerSection call={extra} browser={!!options.portal?.handoff}/>}</details></>}/>}
          {page==='assets'&&planning&&options.portal?.strategy&&<PlanPane call={options.portal.strategy} trade={options.trade} view={view} other={portfolio} go={()=>setPage('agent')} agent={false} ready={!loading}/>}
          {page==='assets'&&!planning&&paperAssets&&options.portal?.strategy&&<PaperPanel call={options.portal.strategy} view="assets"/>}
          {!planning&&!paperAssets&&useOther&&<EquityView data={portfolio} env={environment}/>}
          {!planning&&!loading && !paperAssets && !useOther && page==='assets' && !!visible.length && <Assets active={active} snapshots={snapshots} now={now}/>}
          {page==='settings' && <div className="preferences74 stg" data-view={section}>
          <nav className="stn" aria-label="设置分类">
          {[...(options.trade?['交易']:[]),...(options.portal?.strategy?['限额']:[]),'通用',...(options.authorization?['授权','关于']:[])].map(v=><button key={v} aria-pressed={section===v} className={section===v?'on':''} onClick={()=>setSection(v)}>{settingsIcons[v]}{v}</button>)}
          </nav><div>
            {options.trade&&section==='交易'&&<TradeSettings client={options.trade}/>}

            {section==='通用'&&<div id="pref-通用" className="g7">
            <div className="g7 g2s">
            {options.sleepPreference&&<section className="c7 block34"><button type="button" className="b7" role="switch" aria-checked={hold} onClick={()=>void options.sleepPreference?.(!hold).then(setHold).catch(()=>setNotice('无法保存睡眠偏好'))}>策略运行时防止自动睡眠 · {hold?'开启':'关闭'}</button><p>合上盖子、手动睡眠或没电时仍会睡眠。</p></section>}
            {options.portal?.strategy&&<PricePreferences call={options.portal.strategy}/>}
            <section className="c7 block34"><div className="sb"><h3>通知</h3>
            {options.testNotification&&<button className="b7" onClick={()=>void options.testNotification!().then(()=>setNotice('已按当前提醒方式发送。'),()=>setNotice('系统未接收通知，请检查通知权限。'))}>测试</button>}</div>
            <div className="kv7"><b>紧急事件</b><span>始终开启</span></div>
            <div className="kv7"><b>重要事件</b><span>行情中断和恢复</span></div>
            <div className="kv7"><b>提醒方式</b>{options.noticeMode?<Pick label="提醒方式" value={String(alertMode%4)} items={['悬浮提醒','系统通知','只显示角标'].map((v,i)=>[String(i),v])} choose={v=>prefer((alertMode&4)+Number(v))}/>:<span>右上角通知与记录</span>}</div>
            <span role="status">{testNote||alertResult}</span></section></div>
            <div className="g7 g2s">
            <section className="c7 block34"><h3>资产刷新</h3><p>前台每 30 秒，后台每 120 秒。断网暂停，恢复后重新校验。</p></section>
            <section className="c7 block34"><div className="sb"><h3>模拟盘</h3><button className="b7 o" onClick={()=>setSection('限额')}>管理</button></div><p>模拟本金 10,000 USDC，不使用真实资金。</p></section>
            {options.portal&&<section className="c7 block34" id="pref-网页版"><div className="sb"><h3>网页版</h3><button className="b7 o" disabled={webState!=='ready'||busy} onClick={()=>void run(options.portal!.open)}>打开</button></div>
            <p>{webState==='busy'?'端口被占用':webState==='offline'?'网页入口不可用':webState==='starting'?'正在启动网页版':'只能在这台 Mac 上访问'}</p></section>}
            <section className="c7 block34" id="pref-模型"><div className="sb"><h3>模型</h3><button className="b7 o" aria-label="打开原有模型设置" onClick={()=>options.openAgentSettings?.()}>去设置</button></div><p>模型与交易所凭据分开保管。</p></section></div></div>}
            {section==='限额'&&options.portal?.strategy&&<PaperPanel trade={options.trade} view="settings" call={options.portal.strategy}/>}
            {section==='授权'&&options.authorization&&<LicensePanel call={options.authorization} web={!!options.portal?.handoff}/>}

            {section==='关于'&&options.authorization&&<section id="pref-关于" className="g7">
            <div className="k7 about34 fx"><img width="64" height="64" src={appLogo} alt=""/><div><h2>MoneyAgent</h2><p>版本 {options.version??'见应用程序信息'}</p></div></div>{!options.portal?.handoff&&<UpdatePanel trade={options.trade} call={options.authorization} strategy={options.portal?.strategy}/>}
            <div className="g7 g2s"><div className="c7 block34"><h3>运行信息</h3><p className="kv7">本机服务 <b>{webState==='ready'?'可用':'等待连接'}</b></p><p className="kv7">实盘交易 <b>{liveReady?'已开通':'需本人开通'}</b></p></div>
            <div className="c7 block34"><h3>支持</h3>{options.trade&&<div className="fx"><DiagnosticExport client={options.trade}/><DiagnosticExport client={options.trade} copy/></div>}<p>操作遇到问题时可保留诊断记录。</p></div></div>
            <div className="fx foot34">{[['用户协议','terms'],['隐私政策','privacy'],['退款规则','refund'],['风险说明','risk'],['开源许可','licenses']].map(([title,path])=><button className="b7 g" key={path} onClick={()=>path==='licenses'?setGuideNotice34('本机开源组件包括 Tauri（MIT 或 Apache-2.0）、React（MIT）、Node.js（MIT）。'):options.openGuide?.('https://www.ai100trading.cn/moneyagent/'+path)}>{title}</button>)}</div>
            <small>各平台的名称和标志归其所有者所有。MoneyAgent 与这些平台没有合作或从属关系。</small></section>}
          </div></div>}
        </main>}
      </div>
    </div>
    {quit&&<DecisionDialog choice={{title:'退出 MoneyAgent',message:'退出后，本机提醒和保护不再运行。平台已有委托不会自动撤销。',details:quit,alternate:'留在后台',other:()=>void options.shellAction?.('hide'),confirmText:'确认退出',danger:true,accept:()=>void options.shellAction?.('exit')}} onClose={()=>{++reviewSerial.current;reviewExit(undefined);void options.shellAction?.("ready").catch(()=>{})}}/>}
    {extra&&more&&<SourceDialog which={more} env={environment} call={extra} close={()=>setMore('')} guide={options.openGuide}/>}
    {wizard>0 && <div className="tc-overlay"><section className="tc-dialog c7 cf" role="dialog" aria-modal="true" aria-labelledby="tc-wizard-title">
      <div className="tc-dialog-heading cfh"><h2 id="tc-wizard-title">连接{wizard===1?(extra?'账户':'交易所'):names[input.venue].replace(/^[A-Za-z]/,' $&')}</h2>
        <button className="b7 g" aria-label="取消连接" onClick={cancel}><svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18"><path d="M4 4l10 10M4 14L14 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/></svg></button></div>
      <ol>{steps.map((v,i)=><li key={v} aria-current={wizard===i+1?'step':undefined} className={i+1<wizard?'tc-done':''}>{v}</li>)}</ol>
      <div className="tc-dialog-body cfb" key={wizard}>
        {error && <p className="tc-error" role="alert">{error}</p>}
      {wizard===1 && <>{extra&&<div className="ma-source-list">
        <button type="button" className="b7 o" onClick={()=>{setEnvironment(input.environment);setWizard(0);setMore('FT')}}><b>FT</b> 富途 <span>证券 · 港股、美股。不用填 Key</span></button>
        {environment==='live'&&<button type="button" className="b7 o" onClick={()=>{setWizard(0);setMore('TF')}}><b>TF</b> 同花顺基金 <span>场外基金 · 同花顺 App 扫码</span></button>}
        </div>}<label>交易所<Select aria-label="连接" value={input.venue} onChange={e => { const v=e.target.value as Venue; setInput({...input,venue:v,kind:v==='binance'?'spot':v==='okx'?'trading':'perpetual',address:undefined}); }}>
        {(Object.keys(names) as Venue[]).map(v => <option key={v} value={v}>{names[v]}</option>)}</Select></label>
        <div className="tc-pair"><label>环境<Select aria-label="连接环境" value={input.environment} onChange={e => setInput({...input,environment:e.target.value as Environment})}><option value="test">测试网 / 模拟盘</option><option value="live">真实账户，只读</option></Select></label>
        {input.venue==='binance' && <label>账户类型<Select aria-label="账户类型" value={input.kind} onChange={e => setInput({...input,kind:e.target.value as ConnectionInput["kind"]})}><option value="spot">币安现货</option><option value="usdm">币安 U 本位合约</option></Select></label>}
        {input.venue==='okx' && <label>注册地区<Select aria-label="注册地区" value={input.region??'global'} onChange={e => setInput({...input,region:e.target.value as ConnectionInput["region"]})}><option value="global">全球站</option><option value="us_au">美国 / 澳洲</option><option value="eea">欧洲</option></Select></label>}
        </div><label>连接名称<input aria-label="连接名称" value={input.alias} maxLength={40} onChange={e => setInput({...input,alias:e.target.value})}/></label>
        <p className="tc-muted">保存后不能直接切换环境。换环境需要重新填写并校验；两个客户端分别连接。</p>
      </>}
      {wizard===2 && (hl ? <>
        <p className="tc-muted">Hyperliquid · {envName(input.environment)} · 永续合约 · 观察模式（只读）</p>
        <label>主钱包地址<input aria-label="主钱包地址" placeholder="0x…" value={input.address??''} onChange={e=>setInput({...input,address:e.target.value.trim()})}/></label>
        <ul className="tc-perms"><li>只能看，不能下单</li><li>不需要私钥，也不要填私钥</li><li>不验证这个地址是不是你的</li></ul>
      </> : <>
        <p className="tc-lead">{input.venue!=='hyperliquid' && apiPages[input.venue][input.environment]}，新建一个<strong>只读 Key</strong>，用于{kindNames[input.kind]}。</p>
        <ul className="tc-perms">
          <li>读取<b className="gain">打开</b></li>
          <li>交易和划转<span className="tc-muted">关闭</span></li>
          <li>提现<b className="loss">必须关闭</b></li>
        </ul>
        <button className="b7 o tc-doc-link" onClick={()=>options.openGuide?.(guide(input))}>打开官方创建说明<span aria-hidden="true">↗</span></button>
        {input.environment==='test' && input.venue==='binance'
          ? <p className="tc-warning">测试网无法校验权限（测试网无真实资金），请自己确认提现已经关闭。</p>
          : <p>保存前会核对当前权限，无法确认时不保存。</p>}
        <p className="tc-muted">{input.venue==='okx'
            ? (input.environment==='test'?'模拟盘需单独创建模拟 API。':'请确认注册地区。')+'需要 API Key、Secret、Passphrase。'
            : (input.environment==='test'?'现货与合约的测试 Key 来自不同的测试环境。':'')+'需要 API Key、Secret。'}</p>
      </>)}
      {wizard===3 && <><h3>{hl?'校验观察地址':'安全输入与校验'}</h3>
        <p>校验所选环境的读取连接，尚不保存凭据。请勿输入主钱包私钥或账户登录密码。</p>
        <p className="tc-muted">{hl?'只读取公开信息。':'请在 macOS 原生安全面板中输入，页面不会收集凭据。'}</p>
        {busy&&<div className="tc-skeleton" aria-label="正在校验"><div/><div/></div>}</>}
      {wizard===4 && draft && <>
        <h3>连接可用，请核对后保存</h3>
        {extra&&!options.portal?.handoff&&<label><input type="checkbox" disabled={!canShare} checked={shareDraft} onChange={e=>allowDraft(e.currentTarget.checked)}/> 允许 Agent 查看余额与持仓。问到资产时，这些数据会发送给 DeepSeek。</label>}
        <dl className="tc-confirm">
          <div><dt>名称</dt><dd>{draft.input.alias}</dd></div>
          <div><dt>账户</dt><dd>{names[draft.input.venue]} · {kindNames[draft.input.kind]}</dd></div>
          <div><dt>环境</dt><dd>{envName(draft.input.environment)}</dd></div>
          <div><dt>权限</dt><dd className={draft.permission.verified?'':'tc-warn'}>{draft.permission.source==='binance_test_unverified'?'测试网无法校验权限（测试网无真实资金）':hl?'观察模式（只读）':'权限已校验 · 不含提现权限'}</dd></div>
        </dl>
        <p className="tc-muted">数据已取得。保存后仅用于本机，已有环境不能直接切换。</p>
      </>}
      </div>
      <footer className="cff">
        {wizard===2 && !hl && <span className="tc-muted">下一步将在 macOS 原生安全面板输入，凭据不会进入聊天或网页表单。</span>}
        {wizard===2||wizard===3 ? <button className="b7 g" disabled={busy} onClick={()=>setWizard(wizard-1)}>上一步</button> : <button className="b7 g" onClick={cancel}>取消</button>}
        {wizard<3 && <button className="b7 p tc-primary" disabled={!input.alias.trim() || (wizard===2 && hl && !/^0x[a-fA-F0-9]{40}$/.test(input.address??''))} onClick={()=>setWizard(wizard+1)}>下一步</button>}
        {wizard===3 && <button className="b7 p tc-primary" disabled={busy} onClick={validate}>{busy?'正在校验…':input.venue==='hyperliquid'?'读取公开账户':'打开安全输入面板'}</button>}
        {wizard===4 && draft && <button className="b7 p tc-primary" disabled={busy} onClick={() => void run(async () => { if(extra&&!options.portal?.handoff)await extra({op:'shareOne',id:draft.id,enabled:shareDraft,approved:true});apply(await bridge.save(draft.id)); setWizard(0); setDraft(null); setSelected('all'); setPage('exchanges'); setEnvironment(draft.input.environment); })}>{busy?'保存中…':draft.input.venue==='hyperliquid'?'保存观察地址':'保存到钥匙串'}</button>}
      </footer>
    </section></div>}
    {notice17&&!question&&!disconnect&&!wizard&&<DecisionDialog choice={notice17} onClose={()=>show17(undefined)}/>}
    {disconnect && <div className="tc-overlay"><section className="tc-dialog c7 cf" role="dialog" aria-modal="true" aria-label="确认断开">
      <header className="cfh"><Mark id={disconnect.venue}/><div className="co">
        <h2 className="f18 b6">断开 {disconnect.alias}？</h2>
        <span className="f13 su">{names[disconnect.venue]} · {kindNames[disconnect.kind]} · {envName(disconnect.environment)}</span>
      </div></header>
      <div className="cfb">
        <dl><div className="kv7"><dt>资产页</dt><dd>停止更新余额与持仓</dd></div></dl>
        {(()=>{const snap=view.snapshots.find(s=>s.connectionId===disconnect.id);return snap?<div style={{maxHeight:128,overflow:'auto'}}><p>上次记录有 {snap.positions.length} 个持仓，{snap.orders.length} 张挂单（止损可能需另查）。断开只读连接不会撤单。</p>
        {snap.positions.map((x,i)=><div key={i}>{x.market} {x.side==='long'?'多':'空'} {x.quantity}</div>)}
        {snap.orders.map((x,i)=><div key={i}>{x.market} {x.type} 剩余 {x.remaining}</div>)}</div>:<p>无法取得持仓、挂单和止损，请先在交易平台核对。</p>})()}
        {replacing&&<p className="nt">更换 Key 需要先断开原连接。确认后会打开新连接表单，取消录入也不会恢复原连接。</p>}
        <p className="nt">将删除本机的连接凭据和资产缓存。公开行情不受影响。{disconnect.venue!=='hyperliquid'&&'不会删除交易所的 Key，请在官网自行管理。'}</p>
        {error&&<p role="alert" className="tc-error">{error}</p>}
      </div>
      <div className="cff"><button type="button" className="b7 g" disabled={busy} onClick={()=>{ setDisconnect(null); setReplacing(false); setError(''); }}>取消</button>
        <button type="button" className="b7 d" style={{flex:1}} disabled={busy} onClick={()=>void run(async()=>{
          apply(await bridge.disconnect(disconnect.id));setManage('');setSelected('all');setDisconnect(null);
          if(replacing){
            setReplacing(false);
            const {venue,environment,kind,alias,region}=disconnect;
            setInput({venue,environment,kind,alias,region});setWizard(1);
          }
        })}>{disconnect.venue==='hyperliquid'?'断开并删除本机记录':'断开并删除 Key'}</button></div>
    </section></div>}
  </div>;
}
export function mountTradingShell(element: HTMLElement, bridge: Bridge, options: ShellOptions): () => void {
  const root = createRoot(element); root.render(<Shell bridge={bridge} options={options}/>); return () => root.unmount();
}

const appLogo='data:image/svg+xml;base64,PD94bWwgdmVyc2lvbj0iMS4wIiBlbmNvZGluZz0iVVRGLTgiPz4KPHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI1MTIiIGhlaWdodD0iNTEyIiB2aWV3Qm94PSIwIDAgMzIgMzIiPjxkZWZzPjxsaW5lYXJHcmFkaWVudCBpZD0iYXA1ZyIgeDE9IjAiIHkxPSIwIiB4Mj0iMCIgeTI9IjEiPjxzdG9wIG9mZnNldD0iMCIgc3RvcC1jb2xvcj0iIzIyMzA0RiI+PC9zdG9wPjxzdG9wIG9mZnNldD0iLjUiIHN0b3AtY29sb3I9IiMxMDFBMzAiPjwvc3RvcD48c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiMwODBEMTkiPjwvc3RvcD48L2xpbmVhckdyYWRpZW50PjxyYWRpYWxHcmFkaWVudCBpZD0iYXA1ciIgY3g9Ii44OCIgY3k9IjAiIHI9Ii44Ij48c3RvcCBvZmZzZXQ9IjAiIHN0b3AtY29sb3I9IiM0QzgwRkYiIHN0b3Atb3BhY2l0eT0iLjM0Ij48L3N0b3A+PHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjNEM4MEZGIiBzdG9wLW9wYWNpdHk9IjAiPjwvc3RvcD48L3JhZGlhbEdyYWRpZW50PjwvZGVmcz48cmVjdCB3aWR0aD0iMzIiIGhlaWdodD0iMzIiIHJ4PSI3LjQiIGZpbGw9InVybCgjYXA1ZykiPjwvcmVjdD48cmVjdCB3aWR0aD0iMzIiIGhlaWdodD0iMzIiIHJ4PSI3LjQiIGZpbGw9InVybCgjYXA1cikiPjwvcmVjdD48cmVjdCB4PSIuMTUiIHk9Ii4xNSIgd2lkdGg9IjMxLjciIGhlaWdodD0iMzEuNyIgcng9IjcuMjUiIGZpbGw9Im5vbmUiIHN0cm9rZT0iI0ZGRkZGRiIgc3Ryb2tlLW9wYWNpdHk9Ii4xNiIgc3Ryb2tlLXdpZHRoPSIuMyI+PC9yZWN0PjxnIHRyYW5zZm9ybT0idHJhbnNsYXRlKDE2IDE2KSBzY2FsZSguODYpIHRyYW5zbGF0ZSgtMTYgLTE1LjY1KSI+PGRlZnM+PGNsaXBQYXRoIGlkPSJtazZjIj48cGF0aCBkPSJNNC43MCAxMS4zNlE0LjcwIDEwLjUxIDUuNTUgMTAuNTFMOS4xNSAxMC41MVExMC4wMCAxMC41MSAxMC40MiAxMS4yNUwxMy45OCAxNy40MVExNC4xNSAxNy43MSAxNC4zMiAxNy40MUwyMS41OCA0Ljg0UTIyLjAwIDQuMTAgMjIuODUgNC4xMEwyNi40NSA0LjEwUTI3LjMwIDQuMTAgMjcuMzAgNC45NUwyNy4zMCAyNi4zNVEyNy4zMCAyNy4yMCAyNi40NSAyNy4yMEwyMi44NSAyNy4yMFEyMi4wMCAyNy4yMCAyMi4wMCAyNi4zNUwyMi4wMCAxMy42M1EyMi4wMCAxMy4yOSAyMS44MyAxMy41OEwxNy4yMiAyMS41NlExNi44MCAyMi4zMCAxNS45NSAyMi4zMEwxMi4zNSAyMi4zMFExMS41MCAyMi4zMCAxMS4wOCAyMS41NkwxMC4xNyAxOS45OVExMC4wMCAxOS43MCAxMC4wMCAyMC4wNEwxMC4wMCAyNi4zNVExMC4wMCAyNy4yMCA5LjE1IDI3LjIwTDUuNTUgMjcuMjBRNC43MCAyNy4yMCA0LjcwIDI2LjM1WiI+PC9wYXRoPjwvY2xpcFBhdGg+PGxpbmVhckdyYWRpZW50IGlkPSJtazZhIiBncmFkaWVudFVuaXRzPSJ1c2VyU3BhY2VPblVzZSIgeDE9IjE0LjE1IiB5MT0iMjIuMzAiIHgyPSIyNC42NSIgeTI9IjQuMTAiPjxzdG9wIG9mZnNldD0iMCIgc3RvcC1jb2xvcj0iIzJFNkJGRiI+PC9zdG9wPjxzdG9wIG9mZnNldD0iMC41IiBzdG9wLWNvbG9yPSIjNkU5QUZGIj48L3N0b3A+PHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjQTlDNUZGIj48L3N0b3A+PC9saW5lYXJHcmFkaWVudD48bGluZWFyR3JhZGllbnQgaWQ9Im1rNmIiIGdyYWRpZW50VW5pdHM9InVzZXJTcGFjZU9uVXNlIiB4MT0iNy44OCIgeTE9IjEyLjUxIiB4Mj0iMTQuMTUiIHkyPSIyMi4zMCI+PHN0b3Agb2Zmc2V0PSIwIiBzdG9wLWNvbG9yPSIjRkZGRkZGIj48L3N0b3A+PHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjQjRDMkRDIj48L3N0b3A+PC9saW5lYXJHcmFkaWVudD48bGluZWFyR3JhZGllbnQgaWQ9Im1rNmUiIGdyYWRpZW50VW5pdHM9InVzZXJTcGFjZU9uVXNlIiB4MT0iMjYuMzAiIHkxPSI1LjEwIiB4Mj0iMjYuMzAiIHkyPSIxOS4xMCI+PHN0b3Agb2Zmc2V0PSIwIiBzdG9wLWNvbG9yPSIjNEY4NEZGIj48L3N0b3A+PHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjN0ZBNkZGIj48L3N0b3A+PC9saW5lYXJHcmFkaWVudD48L2RlZnM+PGcgY2xpcC1wYXRoPSJ1cmwoI21rNmMpIj48cGF0aCBkPSJNNC43MCAxMC41MUwxMC4wMCAxMC41MUwxMC4wMCAyNy4yMEw0LjcwIDI3LjIwWiIgZmlsbD0iI0ZGRkZGRiIgc3Ryb2tlPSIjRkZGRkZGIiBzdHJva2Utd2lkdGg9Ii4xNCI+PC9wYXRoPjxwYXRoIGQ9Ik00LjcwIDEwLjUxTDEwLjAwIDEwLjUxTDE2LjgwIDIyLjMwTDExLjUwIDIyLjMwWiIgZmlsbD0idXJsKCNtazZiKSIgc3Ryb2tlPSJ1cmwoI21rNmIpIiBzdHJva2Utd2lkdGg9Ii4xNCI+PC9wYXRoPjxwYXRoIGQ9Ik0yMi4wMCA0LjEwTDI3LjMwIDQuMTBMMjcuMzAgMjcuMjBMMjIuMDAgMjcuMjBaIiBmaWxsPSJ1cmwoI21rNmUpIiBzdHJva2U9InVybCgjbWs2ZSkiIHN0cm9rZS13aWR0aD0iLjE0Ij48L3BhdGg+PHBhdGggZD0iTTExLjUwIDIyLjMwTDE2LjgwIDIyLjMwTDI3LjMwIDQuMTBMMjIuMDAgNC4xMFoiIGZpbGw9InVybCgjbWs2YSkiIHN0cm9rZT0idXJsKCNtazZhKSIgc3Ryb2tlLXdpZHRoPSIuMTQiPjwvcGF0aD48L2c+PC9nPjwvc3ZnPgo=';
