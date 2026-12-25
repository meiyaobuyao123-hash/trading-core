import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import Decimal from 'decimal.js';
import type { Connection, ConnectionInput, Draft, Environment, Snapshot, TradingBridge, Venue, View } from '../../core/src/types.js';
export type Page = 'agent' | 'exchanges' | 'assets' | 'settings';
type Bridge = Omit<TradingBridge, 'appearance'>;
export interface AgentRect { x:number; y:number; width:number; height:number }
export interface ShellOptions {
  onAgentLayout?: (rect:AgentRect, visible:boolean) => void;
  agentPane?: HTMLElement;
  bindConnectionDialog?: (open:(trigger:HTMLElement)=>void) => void;
  productName: string; onPage?: (page: Page) => void;
  openAgentSettings?: () => void; openGuide?: (url: string) => void;
}
const names: Record<Venue,string> = { binance: '币安', okx: 'OKX', hyperliquid: 'Hyperliquid' };
const states: Record<string,string> = { disconnected: '未连接', validating: '校验中', connected: '已连接', degraded: '部分异常', invalid: '已失效', permission_mismatch: '权限不符' };
const kindNames: Record<string,string> = { spot: '现货', usdm: 'U 本位合约', trading: '交易账户', perpetual: '永续合约' };
const empty: View = { connections: [], snapshots: [], settings: { appearance: 'system' } };
const envName = (e: Environment) => e === 'test' ? '测试网' : '实盘';
const amount = (s?: string | null) => s == null || s === '' ? '—' : s.replace(/^-/, '−');
const short = (s:string) => [...s].length > 12 ? [...s].slice(0,12).join('')+'…' : s;
const reason = {missing_price:'缺少同所换算行情', stale_price:'行情已过期', invalid_price:'行情无效'};
const codes = {binance:'BN',okx:'OK',hyperliquid:'HL'};
const nav = {
  agent: ['Agent','⌘1',<><path d="M4 4.5h12a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H9l-4 3v-3H4a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1zM7.5 9h.01M10 9h.01M12.5 9h.01"></path></>],
  exchanges: ['交易所','⌘2',<><path d="M4 7h12l-3-3M16 13H4l3 3"></path></>],
  assets: ['资产','⌘3',<><path d="M3.5 6.5h13v9h-13zM3.5 6.5l9-3v3M13 11h.01"></path></>],
  settings: ['设置','⌘,',<><path d="M3 6h7M14 6h3M3 14h3M10 14h7"></path><circle cx="12" cy="6" r="2"></circle><circle cx="8" cy="14" r="2"></circle></>],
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

type Column = string | undefined;
function AssetsTable({title,columns,rows,numeric,pnl,received}:{
  title:string;columns:string[];rows:Column[][];numeric:number[];pnl?:number;received:boolean;
}) {
  return <section className="tc-ledger" aria-label={title}>
    <h2>{title} <small>{rows.length}</small></h2>
    <div className="tc-table-wrap" tabIndex={0}><table>
      <thead><tr>{columns.map((c,i)=><th key={c} className={numeric.includes(i)?'num':''}>{c}</th>)}</tr></thead>
      <tbody>{rows.map((row,n)=><tr key={n}>{row.map((v,i)=>{
        const sign = i===pnl && v!=null ? Math.sign(Number(v)) : 0;
        const formatted = numeric.includes(i) ? amount(v) : v || '—';
        return <td key={columns[i]} className={(numeric.includes(i)?'num ':'')+(sign>0?'gain':sign<0?'loss':'')}>
          {sign>0 && !formatted.startsWith('+')?'+':''}{formatted}
        </td>;
      })}</tr>)}</tbody>
    </table></div>
    {!rows.length && <p className="tc-table-empty">{received?'当前没有可展示的'+title:'尚未取得账户数据，请刷新或检查连接状态。'}</p>}
  </section>;
}

function Assets({active,now,snapshots}:{active:Connection[];now:number;snapshots:Snapshot[]}) {
  const alias = (s:Snapshot) => active.find(c => c.id===s.connectionId)?.alias;
  const unhealthy=active.filter(c=>c.state!=='connected');
  const priced = snapshots.filter(s => now - s.fetchedAt <= 90_000 && s.estimate.valueUsdt !== null && active.find(c=>c.id===s.connectionId)?.state==='connected');
  const quoteBuckets=new Map<string,Decimal>();
  for(const s of snapshots)for(const q of s.quoteTotals)if(['USD','USDT','USDC'].includes(q.currency))quoteBuckets.set(q.currency,(quoteBuckets.get(q.currency)??new Decimal(0)).add(q.amount));
  const total = priced.length ? priced.reduce((sum,s) => sum.add(s.estimate.valueUsdt!), new Decimal(0)).toFixed(2) : null;
  const excluded = snapshots.flatMap(s => s.estimate.excluded.map(e => ({ ...e, alias: active.find(c => c.id === s.connectionId)?.alias })));
  const old = snapshots.some(s => now - s.fetchedAt > 90_000);

  const omitted = new Map<string,Decimal>();
  for(const s of snapshots) if(!priced.includes(s)) for(const q of s.quoteTotals)
    if(['USD','USDC','USDT'].includes(q.currency)) omitted.set(q.currency,(omitted.get(q.currency)??new Decimal(0)).add(q.amount));
  return <>
    {(old || unhealthy.length>0 || snapshots.some(s => s.partial) || snapshots.length<active.length) &&
      <p className="tc-warning">当前连接异常、数据部分缺失或可能过期，估算总值不完整。请刷新后核对。</p>}
    <div className="tc-summary">
      <section><p>USDT 估算总值</p><strong data-testid="estimate">{amount(total)} <small>USDT</small></strong>
        <p>{active.length} 个账户里有 {priced.length} 个能换算，不等于可提金额</p></section>
      {!!omitted.size && <section><p>没有换算的</p>
        {[...omitted].sort().map(([currency,v])=><strong key={currency}>{amount(v.toFixed())} <small>{currency}</small></strong>)}
        <p>{[...new Set(snapshots.filter(s=>!priced.includes(s)).flatMap(s=>s.estimate.excluded.map(e=>reason[e.reason])))].join('、') || '不在当前可估值账户内'}</p>
      </section>}
    </div>
    <p className="tc-muted">仅使用同一交易所公开行情 · 不代表可提现金额</p>
    {!!quoteBuckets.size && <div className="tc-buckets">按报价币分别汇总（原币净权益，未换算）
      {[...quoteBuckets].map(([currency,value])=><span key={currency}>{amount(value.toFixed())} {currency}</span>)}</div>}
    {!!excluded.length && <details><summary>没计入估算的币种（{excluded.length}）</summary>
      {excluded.map((e,i)=><p key={i}>{e.alias} · {e.asset} <span className="num">{amount(e.quantity)}</span> · {reason[e.reason]}</p>)}</details>}
    <AssetsTable title="余额" columns={['币种','账户','总量','净额','可用','占用','负债']} received={!!snapshots.length}
      numeric={[2,3,4,5,6]} rows={snapshots.flatMap(s=>s.balances.map(r=>[r.asset,alias(s),r.total,r.net,r.free,r.used,r.debt]))}/>
    <AssetsTable title="持仓" columns={['标的','账户','方向','币数量','合约张数','入场价','标记价','强平价','保证金模式','杠杆','未实现盈亏']}
      numeric={[3,4,5,6,7,9,10]} pnl={10} received={!!snapshots.length}
      rows={snapshots.flatMap(s=>s.positions.map(r=>[r.market,alias(s),r.side==='long'?'多':'空',r.quantity,r.contracts,r.entryPrice,r.markPrice,r.liquidationPrice,r.marginMode,r.leverage,r.unrealizedPnl]))}/>
    <AssetsTable title="普通挂单" columns={['标的','账户','方向','类型','价格','数量','剩余','状态','创建时间']}
      numeric={[4,5,6,8]} received={!!snapshots.length}
      rows={snapshots.flatMap(s=>s.orders.map(r=>[r.market,alias(s),r.side,r.type,r.price,r.quantity,r.remaining,r.status,r.createdAt?new Date(r.createdAt).toLocaleString():undefined]))}/>
    <footer className="tc-notes">{snapshots.map(s=><span key={s.connectionId}>{alias(s)} · 数据截至 <time>{new Date(s.fetchedAt).toLocaleTimeString()}</time>
      {now-s.fetchedAt>300_000?'（已过期）':now-s.fetchedAt>90_000?'（可能过期）':''}</span>)}
      {snapshots.flatMap(s=>s.warnings).map((w,i)=><span key={i}>{w}</span>)}
      <span>挂单不含条件单和算法单，本页不能交易</span></footer>
  </>;
}

function Shell({ bridge, options }: { bridge: Bridge; options: ShellOptions }) {
  const [page, setPage] = useState<Page>('agent'); const [environment, setEnvironment] = useState<Environment>('test');
  const [view, setView] = useState<View>(empty); const [loading, setLoading] = useState(true);
  const [error, setError] = useState(''); const [manage,setManage] = useState('');
  const [busy, setBusy] = useState(false); const [wizard, setWizard] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null); const [disconnect, setDisconnect] = useState<Connection | null>(null);
  const [input, setInput] = useState<ConnectionInput>({ venue: 'binance', environment: 'test', kind: 'spot', alias: '币安测试' });
  const [selected, setSelected] = useState('all');
  const [now, setNow] = useState(Date.now()); const attempt = useRef(0); const refreshing = useRef(false);
  const apply = (v: View) => { setView(v); setError(''); };
  const run = async (action: () => Promise<void>) => { setBusy(true); setError(''); try { await action(); } catch (e) { setError(safeMessage(e)); } finally { setBusy(false); } };
  const refresh = async () => {
    if (refreshing.current || !navigator.onLine) return; refreshing.current = true;
    try { apply(await bridge.refresh()); } catch (e) { setError(safeMessage(e)); } finally { refreshing.current = false; setNow(Date.now()); }
  };
  useEffect(() => { void bridge.view().then(apply).catch(e => setError(safeMessage(e))).finally(() => setLoading(false)); }, []);
  useEffect(() => { options.onPage?.(page); }, [page]);

  const modal = !!(wizard || disconnect);
  const pane = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const [online,setOnline] = useState(navigator.onLine);
  const [section,setSection] = useState('刷新');
  useEffect(()=>{
    const update=()=>setOnline(navigator.onLine);
    window.addEventListener('online',update); window.addEventListener('offline',update);
    return ()=>{window.removeEventListener('online',update);window.removeEventListener('offline',update);};
  },[]);
  useLayoutEffect(()=>{
    const host=pane.current!;
    if(options.agentPane)host.append(options.agentPane);
    const measure=()=>{
      const {x,y,width,height}=host.getBoundingClientRect();
      if(width>=1 && height>=1) options.onAgentLayout?.({x,y,width,height},page==='agent' && !modal);
    };
    const observer=new ResizeObserver(measure);
    observer.observe(host); measure();
    return ()=>observer.disconnect();
  },[page,modal,online]);
  useLayoutEffect(()=>{
    if(!modal)return;
    const dialog=document.querySelector<HTMLElement>('.tc-dialog')!;
    const focus=()=>dialog.querySelector<HTMLElement>('button:not(:disabled)')?.focus();
    const contain=(event:FocusEvent)=>{ if(!dialog.contains(event.target as Node))focus(); };
    focus();
    document.addEventListener('focusin',contain,true);
    return ()=>{document.removeEventListener('focusin',contain,true);const button=trigger.current;queueMicrotask(()=>button?.focus());};
  },[modal]);
  useLayoutEffect(()=>{
    if(wizard)document.querySelector<HTMLElement>('.tc-dialog-heading button')?.focus();
  },[wizard]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (modal || !event.metaKey || event.altKey || event.ctrlKey) return;
      const target = ({ '1': 'agent', '2': 'exchanges', '3': 'assets', ',': 'settings' } as Record<string,Page>)[event.key];
      if (target) { event.preventDefault(); event.stopPropagation(); setPage(target); }
    };
    const navigate = (event: Event) => { if(modal)return; const p = (event as CustomEvent).detail; if (['agent','exchanges','assets','settings'].includes(p)) setPage(p); };
    document.addEventListener('keydown', key, true); window.addEventListener('trading:navigate', navigate);
    return () => { document.removeEventListener('keydown', key, true); window.removeEventListener('trading:navigate', navigate); };
  }, [modal]);
  useEffect(() => {
    if (!wizard && !disconnect) return;
    const key=(event:KeyboardEvent)=>{
      if(event.key==='Escape'){event.preventDefault(); if(wizard)cancel();else {setDisconnect(null);setError("");}}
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
      setNow(Date.now()); const interval = document.hidden ? 120_000 : 30_000;
      if (Date.now() - previous >= interval) { previous = Date.now(); void refresh(); }
    }, 1000);
    const resume = () => { if (!document.hidden) void refresh(); };
    window.addEventListener('online', resume); document.addEventListener('visibilitychange', resume);
    return () => { clearInterval(timer); window.removeEventListener('online', resume); document.removeEventListener('visibilitychange', resume); };
  }, []);
  const cancel = () => { attempt.current++; setWizard(0); setDraft(null); setBusy(false); setError(''); void bridge.cancel().catch(() => {}); };

  const start = (button:HTMLElement,venue:Venue='binance') => {
    trigger.current=button; attempt.current++;
    setInput({venue,environment,kind:venue==='binance'?'spot':venue==='okx'?'trading':'perpetual',alias:'新连接'});
    setDraft(null);setWizard(1);setError('');
  };
  useLayoutEffect(()=>{options.bindConnectionDialog?.(button=>start(button));},[environment]);
  const validate = () => {
    const version = ++attempt.current;
    void run(async () => {
      let result: Draft | null;
      try { result = await bridge.validate(input); } catch (e) { if (version !== attempt.current) return; throw e; }
      if (version !== attempt.current) return;
      if (result) { setDraft(result); setWizard(4); } else setError('已取消安全输入，未保存连接。');
    });
  };
  const visible = view.connections.filter(c => c.environment === environment);
  const active = selected === 'all' ? visible : visible.filter(c => c.id === selected);
  const snapshots = view.snapshots.filter(s => active.some(c => c.id === s.connectionId));

  const notice = (c: Connection) => c.venue === 'hyperliquid' ? '观察模式（只读）' : c.venue === 'binance' && c.environment === 'test'
    ? '测试网无法校验权限（测试网无真实资金）' : '权限已校验 · 只读';

  const management=visible.find(c=>c.id===manage);
  const showEnv=page==='exchanges'||page==='assets';
  const connect=<button className="tc-primary" onClick={e=>start(e.currentTarget)}>连接交易所</button>;
  const hl=input.venue==='hyperliquid';
  const steps=hl?['选账户','填地址','读取校验','核对保存']:['选账户','创建 Key','安全输入','核对保存'];
  return <div className="tc-shell">
    <nav className="tc-rail" aria-label="主导航" inert={modal}>
      <svg width="32" height="32" viewBox="0 0 32 32" role="img" aria-label={options.productName}><rect width="32" height="32" rx="8" fill="var(--tc-text)"></rect><path d="M8 9h5M8 13h9M8 17h5M8 21h9" stroke="var(--tc-bg)" strokeWidth="1.8" strokeLinecap="round"></path><path d="M25 15l-5 3 5 3z" fill="var(--tc-logo)" transform="translate(0 -3)"></path></svg>
      {(Object.keys(nav) as Page[]).map(id=>{
        const [title,key,icon]=nav[id];
        return <button key={id} aria-label={title} title={title+'（'+key+'）'} aria-current={id===page?'page':undefined} onClick={()=>setPage(id)}>
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{icon}</svg>{title}
        </button>;
      })}
    </nav>
    <div className="tc-screen" inert={modal}>
      <header className="tc-heading"><h1>{nav[page][0]}</h1>
        {showEnv && <><span data-testid="environment-bar" className={'tc-tag '+environment}>{envName(environment)}</span>
          <span className="tc-muted">{environment==='test'?'测试币，没有真实资金':'真实账户，这里只能看，不能下单'}</span></>}
      </header>
      {!online && <div className="tc-offline" role="status">当前离线。保留的数据可能已经过期，网络恢复后会重新校验。</div>}
      <div className="tc-stage">
        <div ref={pane} className="tc-agent" aria-hidden={page!=='agent' || modal}/>
        {page!=='agent' && <main className="tc-main" key={page}>
          {error && !modal && <p role="alert" className="tc-error">{error}</p>}
          {showEnv && <div className="tc-toolbar">
            <div className="tc-segments" role="group" aria-label="查看环境">
              {(['test','live'] as const).map(v=><button key={v} aria-pressed={environment===v} onClick={()=>{setEnvironment(v);setSelected('all');setManage('');}}>{envName(v)}</button>)}
            </div>
            {page==='assets' && !!visible.length && (visible.length>4 ?
              <select aria-label="查看账户" title={visible.find(c=>c.id===selected)?.alias??'全部账户'} value={selected} onChange={e=>setSelected(e.target.value)}>
                <option value="all">全部账户</option>{visible.map(c=><option key={c.id} value={c.id} title={c.alias}>{short(c.alias)}</option>)}
              </select> :
              <div className="tc-segments" role="group" aria-label="查看账户"><button aria-pressed={selected==='all'} onClick={()=>setSelected('all')}>全部账户</button>
                {visible.map(c=><button key={c.id} aria-pressed={selected===c.id} title={c.alias} onClick={()=>setSelected(c.id)}>{short(c.alias)}</button>)}</div>)}
            <div className="tc-tools"><button onClick={()=>void run(refresh)} disabled={busy}>刷新</button>
              {page==='exchanges' && !!visible.length && connect}</div>
          </div>}
          {loading ? <div aria-label="加载中" className="tc-skeleton"><div/><div/><div/></div> :
          showEnv && !visible.length && <div className="tc-empty">
            <h2>{page==='exchanges'?'连接你的第一个交易所':'还没有可查看的资产'}</h2>
            <p>{page==='exchanges'?'添加只读连接后，即可在本机查看资产。':'请先连接一个交易所，或切换查看环境。'}</p>{connect}</div>}
          {!loading && page==='exchanges' && <>
            <div className="tc-table-wrap"><table className="tc-links">
              <thead><tr><th>账户</th><th>只读连接</th><th>最近检查</th><th>操作</th></tr></thead>
              <tbody>{visible.map(c=>{
                const unknown=c.state==='connected' && c.permission.source==='binance_test_unverified';
                return <tr key={c.id} className={manage===c.id?'tc-selected':''}>
                  <td><div className="tc-identity"><b>{codes[c.venue]}</b><div><strong>{c.alias}</strong><p>{names[c.venue]} · {kindNames[c.kind]}</p></div></div></td>
                  <td><i className={'tc-dot '+(unknown?'degraded':c.state)}/>{unknown?'权限未校验':states[c.state]}
                    <p>{notice(c)}</p>{c.error && <p className="tc-error" role="alert">{c.error.message}</p>}</td>
                  <td><time>{c.checkedAt?new Date(c.checkedAt).toLocaleString():'—'}</time></td>
                  <td><button aria-expanded={manage===c.id} onClick={()=>setManage(manage===c.id?'':c.id)}>管理</button></td>
                </tr>;
              })}
              {(Object.keys(names) as Venue[]).filter(v=>!visible.some(c=>c.venue===v)).map(v=><tr key={v}>
                <td><div className="tc-identity"><b className="tc-missing">{codes[v]}</b><div><strong>{names[v]}</strong>
                  <p>{v==='hyperliquid'?'永续合约 · 地址观察':v==='okx'?'交易账户 · 只读':'现货 / U 本位 · 只读'}</p></div></div></td>
                <td><i className="tc-dot"/>未连接</td><td>—</td><td><button className="tc-link" onClick={e=>start(e.currentTarget,v)}>连接</button></td>
              </tr>)}</tbody>
            </table></div>
            {management && <section className="tc-manage"><div><h2>管理 {management.alias}</h2>
              <p>环境不可直接切换。断开后，交易所的 Key 仍然有效。</p></div>
              <button className="tc-danger" onClick={e=>{trigger.current=e.currentTarget;setDisconnect(management);setError('');}}>断开</button></section>}
            <footer className="tc-notes">凭据仅存本 App 钥匙串，不会交给 Agent</footer>
          </>}
          {!loading && page==='assets' && !!visible.length && <Assets active={active} snapshots={snapshots} now={now}/>}
          {page==='settings' && <div className="tc-preferences"><aside>
            {['刷新','模型'].map(v=><button key={v} aria-pressed={section===v} onClick={()=>{setSection(v);document.getElementById('pref-'+v)?.focus();}}>{v}</button>)}
          </aside><div><section tabIndex={-1} id="pref-刷新"><h2>刷新</h2>
            <div><h3>账户数据</h3><p>前台30秒、后台120秒；可随时手动刷新。断网暂停，恢复后重新校验。</p></div></section>
            <section tabIndex={-1} id="pref-模型"><h2>模型</h2><div><button aria-label="打开原有模型设置" onClick={()=>options.openAgentSettings?.()}>去设置</button>
              <h3>模型与 Agent</h3><p>模型凭据与交易所凭据相互独立，交易所凭据不会发送给模型。</p></div></section>
          </div></div>}
        </main>}
      </div>
    </div>
    {wizard>0 && <div className="tc-overlay"><section className="tc-dialog" role="dialog" aria-modal="true" aria-labelledby="tc-wizard-title">
      <div className="tc-dialog-heading"><h2 id="tc-wizard-title">连接{wizard===1?'交易所':names[input.venue]}</h2>
        <button aria-label="取消连接" onClick={cancel}>×</button></div>
      <ol>{steps.map((v,i)=><li key={v} aria-current={wizard===i+1?'step':undefined} className={i<wizard?'tc-progress':''}>{v}</li>)}</ol>
      <div className="tc-dialog-body" key={wizard}>
        {error && <p className="tc-error" role="alert">{error}</p>}
      {wizard===1 && <><label>交易所<select aria-label="交易所" value={input.venue} onChange={e => { const v=e.target.value as Venue; setInput({...input,venue:v,kind:v==='binance'?'spot':v==='okx'?'trading':'perpetual',address:undefined}); }}>
        {(Object.keys(names) as Venue[]).map(v => <option key={v} value={v}>{names[v]}</option>)}</select></label>
        <div className="tc-pair"><label>环境<select aria-label="连接环境" value={input.environment} onChange={e => setInput({...input,environment:e.target.value as Environment})}><option value="test">测试网 / 模拟盘</option><option value="live">实盘（仅查看）</option></select></label>
        {input.venue==='binance' && <label>账户类型<select aria-label="账户类型" value={input.kind} onChange={e => setInput({...input,kind:e.target.value as ConnectionInput["kind"]})}><option value="spot">币安现货</option><option value="usdm">币安 U 本位合约</option></select></label>}
        {input.venue==='okx' && <label>注册地区<select aria-label="注册地区" value={input.region??'global'} onChange={e => setInput({...input,region:e.target.value as ConnectionInput["region"]})}><option value="global">全球站</option><option value="us_au">美国 / 澳洲</option><option value="eea">欧洲</option></select></label>}
        </div><label>连接名称<input aria-label="连接名称" value={input.alias} maxLength={40} onChange={e => setInput({...input,alias:e.target.value})}/></label>
        <p className="tc-muted">保存后不能直接切换环境。换环境需要重新填写并校验；两个客户端分别连接。</p>
      </>}
      {wizard===2 && <><h3>{names[input.venue]} · {envName(input.environment)} · {kindNames[input.kind]}</h3>
        {input.venue==='hyperliquid' ? <><p className="tc-tag">观察模式（只读）</p><p>只填写主钱包公开地址。无需私钥或API钱包授权，不验证地址所有权。</p><label>主钱包地址<input aria-label="主钱包地址" placeholder="0x…" value={input.address??''} onChange={e => setInput({...input,address:e.target.value.trim()})}/></label></> : <>
          <p>在交易所的 API 管理页面手动创建专用 Key，仅保留读取；禁止提现和交易/划转权限。</p>
          {input.environment==='test' && input.venue==='binance' ? <p className="tc-warning">测试网无法校验权限（测试网无真实资金）</p> : <p>保存前会核对当前权限，无法确认时不保存。</p>}
          <p>{input.venue==='okx'?'模拟盘需单独创建模拟API；需要 API Key、Secret、Passphrase。':'现货与合约测试Key来自对应测试环境；需要 API Key、Secret。'}</p>
          <button onClick={() => options.openGuide?.(guide(input))}>打开官方创建说明 ↗</button><p className="tc-muted">下一步将在 macOS 原生安全面板输入，凭据不会进入聊天或网页表单。</p></>}
      </>}
      {wizard===3 && <><h3>{input.venue==='hyperliquid'?'校验观察地址':'安全输入与校验'}</h3><p>校验所选环境的读取连接，尚不保存凭据。请勿输入主钱包私钥或账户登录密码。</p><p className="tc-muted">{hl?'只读取公开信息。':'请在 macOS 原生安全面板中输入，页面不会收集凭据。'}</p>{busy&&<div className="tc-skeleton" aria-label="正在校验"><div/><div/></div>}</>}
      {wizard===4 && draft && <><h3>连接可用，请核对后保存</h3><p>{draft.input.alias} · {names[draft.input.venue]} · {envName(draft.input.environment)} · {kindNames[draft.input.kind]}</p>
        <p className={draft.permission.verified?'tc-muted':'tc-warning'}>{draft.permission.source==='binance_test_unverified'?'测试网无法校验权限（测试网无真实资金）':draft.input.venue==='hyperliquid'?'观察模式（只读）':'权限已校验 · 不含提现权限'}</p>
        <p>数据已取得。保存后仅用于本机，已有环境不能直接切换。</p> </>}
      </div>
      <footer><button onClick={cancel}>取消</button>
        {(wizard===2 || wizard===3) && <button disabled={busy} onClick={()=>setWizard(wizard-1)}>返回</button>}
        {wizard<3 && <button className="tc-primary" disabled={!input.alias.trim() || (wizard===2 && hl && !/^0x[a-fA-F0-9]{40}$/.test(input.address??''))} onClick={()=>setWizard(wizard+1)}>下一步</button>}
        {wizard===3 && <button className="tc-primary" disabled={busy} onClick={validate}>{busy?'正在校验…':input.venue==='hyperliquid'?'读取公开账户':'打开安全输入面板'}</button>}
        {wizard===4 && draft && <button className="tc-primary" disabled={busy} onClick={() => void run(async () => { apply(await bridge.save(draft.id)); setWizard(0); setDraft(null); setSelected('all'); setPage('exchanges'); setEnvironment(draft.input.environment); })}>{busy?'保存中…':draft.input.venue==='hyperliquid'?'保存观察地址':'保存到钥匙串'}</button>}
      </footer>
    </section></div>}
    {disconnect && <div className="tc-overlay"><section className="tc-dialog" role="dialog" aria-modal="true" aria-label="确认断开">
      <h2>断开 {disconnect.alias}？</h2>
      <div className="tc-dialog-body"><p>将停止更新并删除本机连接凭据和资产缓存。不会删除交易所的 Key，请在官网自行管理。</p>
        {error&&<p role="alert" className="tc-error">{error}</p>}</div>
      <footer><button onClick={()=>{ setDisconnect(null); setError(''); }}>取消</button>
        <button className="tc-danger" disabled={busy} onClick={()=>void run(async()=>{
          apply(await bridge.disconnect(disconnect.id));setManage('');setSelected('all');setDisconnect(null);
        })}>断开</button></footer>
    </section></div>}
  </div>;
}
export function mountTradingShell(element: HTMLElement, bridge: Bridge, options: ShellOptions): () => void {
  const root = createRoot(element); root.render(<Shell bridge={bridge} options={options}/>); return () => root.unmount();
}
