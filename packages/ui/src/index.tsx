import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import Decimal from 'decimal.js';
import type { Connection, ConnectionInput, Draft, Environment, Settings, TradingBridge, Venue, View } from '../../core/src/types.js';
export type Page = 'agent' | 'exchanges' | 'assets' | 'settings';
export interface ShellOptions {
  productName: string; onPage?: (page: Page) => void;
  openAgentSettings?: () => void; openGuide?: (url: string) => void;
}
const names: Record<Venue,string> = { binance: '币安', okx: 'OKX', hyperliquid: 'Hyperliquid' };
const states: Record<string,string> = { disconnected: '未连接', validating: '校验中', connected: '已连接', degraded: '部分异常', invalid: '已失效', permission_mismatch: '权限不符' };
const kindNames: Record<string,string> = { spot: '现货', usdm: 'U 本位合约', trading: '交易账户', perpetual: '永续合约' };
const empty: View = { connections: [], snapshots: [], settings: { appearance: 'system' } };
const envName = (e: Environment) => e === 'test' ? '测试网' : '实盘';
const amount = (s?: string) => s === undefined ? '—' : s;
function safeMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : '操作未完成，请重试。';
  return text.replace(/sk-(?:ant-)?[\w-]+/gi, '[已过滤]').replace(/\b(?:0x)?[a-f0-9]{64}\b/gi, '[已过滤]').slice(0, 240);
}
function guide(i: ConnectionInput): string {
  if (i.venue === 'binance') return i.environment === 'test'
    ? i.kind === 'spot' ? 'https://testnet.binance.vision/' : 'https://demo.binance.com/' : 'https://www.binance.com/en/my/settings/api-management';
  return i.environment === 'test' ? 'https://www.okx.com/docs-v5/en/#overview-demo-trading-services' : 'https://www.okx.com/account/my-api';
}
function Shell({ bridge, options }: { bridge: TradingBridge; options: ShellOptions }) {
  const [page, setPage] = useState<Page>('agent'); const [environment, setEnvironment] = useState<Environment>('test');
  const [view, setView] = useState<View>(empty); const [loading, setLoading] = useState(true);
  const [error, setError] = useState(''); const [collapsed, setCollapsed] = useState(false);
  const [busy, setBusy] = useState(false); const [wizard, setWizard] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null); const [disconnect, setDisconnect] = useState<Connection | null>(null);
  const [input, setInput] = useState<ConnectionInput>({ venue: 'binance', environment: 'test', kind: 'spot', alias: '币安测试' });
  const [tab, setTab] = useState('balances'); const [selected, setSelected] = useState('all');
  const [now, setNow] = useState(Date.now()); const attempt = useRef(0); const refreshing = useRef(false);
  const apply = (v: View) => { setView(v); setError(''); };
  const run = async (action: () => Promise<void>) => { setBusy(true); setError(''); try { await action(); } catch (e) { setError(safeMessage(e)); } finally { setBusy(false); } };
  const refresh = async () => {
    if (refreshing.current || !navigator.onLine) return; refreshing.current = true;
    try { apply(await bridge.refresh()); } catch (e) { setError(safeMessage(e)); } finally { refreshing.current = false; setNow(Date.now()); }
  };
  useEffect(() => { void bridge.view().then(apply).catch(e => setError(safeMessage(e))).finally(() => setLoading(false)); }, []);
  useEffect(() => { options.onPage?.(page); }, [page]);
  useEffect(() => {
    const selected = view.settings.appearance;
    document.documentElement.dataset.tradingTheme = selected;
    document.documentElement.style.colorScheme = selected === 'system' ? 'light dark' : selected;
  }, [view.settings.appearance]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (!event.metaKey || event.altKey || event.ctrlKey) return;
      const target = ({ '1': 'agent', '2': 'exchanges', '3': 'assets', ',': 'settings' } as Record<string,Page>)[event.key];
      if (target) { event.preventDefault(); event.stopPropagation(); setPage(target); }
    };
    const navigate = (event: Event) => { const p = (event as CustomEvent).detail; if (['agent','exchanges','assets','settings'].includes(p)) setPage(p); };
    document.addEventListener('keydown', key, true); window.addEventListener('trading:navigate', navigate);
    return () => { document.removeEventListener('keydown', key, true); window.removeEventListener('trading:navigate', navigate); };
  }, []);
  useEffect(() => {
    if (!wizard && !disconnect) return;
    const previous=document.activeElement as HTMLElement | null;
    const key=(event:KeyboardEvent)=>{
      if(event.key==='Escape'){event.preventDefault(); if(wizard)cancel();else setDisconnect(null);}
      if(event.key==='Tab'){
        const dialog=document.querySelector('.tc-overlay .tc-dialog');
        const nodes=[...(dialog?.querySelectorAll<HTMLElement>('button:not(:disabled),input,select')??[])];
        if(!nodes.length)return;
        const index=nodes.indexOf(document.activeElement as HTMLElement);
        event.preventDefault();nodes[(index+(event.shiftKey?-1:1)+nodes.length)%nodes.length].focus();
      }
    };
    document.addEventListener('keydown',key,true);
    const timer=setTimeout(()=>document.querySelector<HTMLElement>('.tc-dialog button')?.focus(),0);
    return()=>{clearTimeout(timer);document.removeEventListener('keydown',key,true);previous?.focus();};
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
  const start = () => { attempt.current++; setInput({ venue: 'binance', environment, kind: 'spot', alias: '新连接' }); setDraft(null); setWizard(1); setError(''); };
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
  const unhealthy=active.filter(c=>c.state!=='connected');
  const priced = snapshots.filter(s => now - s.fetchedAt <= 90_000 && s.estimate.valueUsdt !== null && active.find(c=>c.id===s.connectionId)?.state==='connected');
  const quoteBuckets=new Map<string,Decimal>();
  for(const s of snapshots)for(const q of s.quoteTotals)if(['USD','USDT','USDC'].includes(q.currency))quoteBuckets.set(q.currency,(quoteBuckets.get(q.currency)??new Decimal(0)).add(q.amount));
  const total = priced.length ? priced.reduce((sum,s) => sum.add(s.estimate.valueUsdt!), new Decimal(0)).toFixed(2) : null;
  const excluded = snapshots.flatMap(s => s.estimate.excluded.map(e => ({ ...e, alias: visible.find(c => c.id === s.connectionId)?.alias })));
  const old = snapshots.some(s => now - s.fetchedAt > 90_000);
  const notice = (c: Connection) => c.venue === 'hyperliquid' ? '观察模式（只读）' : c.venue === 'binance' && c.environment === 'test'
    ? '测试网无法校验权限（测试网无真实资金）' : '权限已校验 · 只读';
  const status = (c: Connection) => <span className="tc-status"><i className={'tc-dot ' + c.state}/>{states[c.state]}</span>;
  const blank = (title: string, detail: string) => <div className="tc-empty"><span className="tc-empty-icon">◇</span><h2>{title}</h2><p>{detail}</p><button className="tc-primary" onClick={start}>连接交易所</button></div>;
  return <div className="tc-shell">
    <nav className="tc-rail" aria-label="主导航"><div className="tc-logo" title={options.productName}>◈</div>
      {([['agent','✦','Agent','⌘1'],['exchanges','⇄','交易所','⌘2'],['assets','▤','资产','⌘3']] as const).map(([id,icon,title,key]) =>
        <button key={id} aria-label={title} title={`${title}（${key}）`} aria-current={page===id?'page':undefined} onClick={() => setPage(id)}>{icon}</button>)}
      <div className="tc-rail-spacer"/><button aria-label="设置" title="设置（⌘,）" aria-current={page==='settings'?'page':undefined} onClick={() => setPage('settings')}>⚙</button>
    </nav>
    <div className={'tc-environment ' + environment} data-testid="environment-bar"><span>{envName(environment)} · 只读</span>
      <span className="tc-environment-note">{environment === 'test' ? '无真实资金' : '仅查看真实账户，不提供交易操作'}</span>
      <select aria-label="查看环境" value={environment} onChange={e => { setEnvironment(e.target.value as Environment); setSelected('all'); }}><option value="test">查看测试网</option><option value="live">查看实盘</option></select>
    </div>
    {page !== 'agent' && <div className={'tc-content ' + (collapsed ? 'tc-collapsed':'')}>
      <aside className="tc-secondary"><div className="tc-secondary-heading"><strong>{page==='exchanges'?'连接':page==='assets'?'账户':'偏好设置'}</strong><button onClick={() => setCollapsed(true)} aria-label="收起列表">‹</button></div>
        {page==='settings' ? <p>外观与产品设置</p> : <><button className={selected==='all'?'tc-selected':''} onClick={() => setSelected('all')}>全部账户 <small>{visible.length}</small></button>{visible.map(c => <button key={c.id} className={selected===c.id?'tc-selected':''} onClick={() => setSelected(c.id)}><i className={'tc-dot '+c.state}/><span>{c.alias}</span><small>{names[c.venue]}</small></button>)}</>}
        <div className="tc-secondary-bottom">凭据仅存本 App 钥匙串<br/>不会交给 Agent</div>
      </aside>
      <main className="tc-main">{collapsed && <button className="tc-expand" onClick={() => setCollapsed(false)} aria-label="展开列表">›</button>}
        <header className="tc-heading"><div><p className="tc-eyebrow">{options.productName}</p><h1>{page==='exchanges'?'交易所':page==='assets'?'资产':'设置'}</h1></div><div className="tc-actions">{page!=='settings' && <><button onClick={() => void run(refresh)} disabled={busy}>刷新</button><button className="tc-primary" onClick={start}>＋ 连接交易所</button></>}</div></header>
        {error && !wizard && <p role="alert" className="tc-error">{error}</p>}
        {!navigator.onLine && <p className="tc-warning">当前离线。保留的数据可能已经过期，网络恢复后会重新校验。</p>}
        {loading ? <div aria-label="加载中" className="tc-skeleton"><div/><div/><div/></div> : page==='exchanges' ? <>
          <div className="tc-venues">{(Object.keys(names) as Venue[]).map(v => <div className="tc-venue" key={v}><span className="tc-venue-mark">{v==='binance'?'◇':v==='okx'?'▦':'≈'}</span><strong>{names[v]}</strong><p>{v==='hyperliquid'?'永续合约 · 地址观察':v==='okx'?'交易账户 · 只读':'现货 / U 本位 · 只读'}</p></div>)}</div>
          {!visible.length ? blank('连接你的第一个交易所','添加只读连接后，即可在本机查看资产。') : <div className="tc-connections">{active.map(c => <article className="tc-connection" key={c.id}>
            <div><h2>{c.alias}</h2><p>{names[c.venue]} · {kindNames[c.kind]} · {envName(c.environment)}</p></div>{status(c)}
            <p className={c.permission.source==='binance_test_unverified'?'tc-warning':'tc-muted'}>{notice(c)}</p>
            <p className="tc-muted">最近检查：{new Date(c.checkedAt).toLocaleString()} · 环境不可直接切换</p>
            {c.error && <p role="alert" className="tc-error">{c.error.message}</p>}
            <button className="tc-danger" onClick={() => setDisconnect(c)}>断开连接</button>
          </article>)}</div>}
        </> : page==='assets' ? !visible.length ? blank('还没有可查看的资产','请先连接一个交易所，或切换查看环境。') : <>
          <section className="tc-summary"><p>USDT 估算总值 <span className="tc-tag">估算</span></p><strong data-testid="estimate">{total === null ? '—' : total} <small>USDT</small></strong><p className="tc-muted">仅使用同一交易所公开行情 · 不代表可提现金额 · {priced.length}/{snapshots.length} 个账户可估值</p></section>
          {(old || unhealthy.length>0 || snapshots.some(s => s.partial) || snapshots.length<active.length) && <p className="tc-warning">当前连接异常、数据部分缺失或可能过期，估算总值不完整。请刷新后核对。</p>}
          {!!quoteBuckets.size && <section className="tc-quote-buckets"><p className="tc-muted">按报价币分别汇总（原币净权益，未换算）</p>{[...quoteBuckets].map(([currency,value])=><span className="tc-tag" key={currency}>{value.toFixed()} {currency}</span>)}</section>}
          {!!excluded.length && <details className="tc-excluded"><summary>未计入估算的币种（{excluded.length}）</summary>{excluded.map((e,i) => <p key={i}>{e.alias} · {e.asset} {e.quantity} · {e.reason==='missing_price'?'缺少同所换算行情':e.reason==='stale_price'?'行情已过期':'行情无效'}</p>)}</details>}
          {snapshots.map(s => <p className="tc-muted" key={s.connectionId}>{visible.find(c => c.id===s.connectionId)?.alias}：数据截至 {new Date(s.fetchedAt).toLocaleTimeString()} {now-s.fetchedAt>300_000?'（已过期）':now-s.fetchedAt>90_000?'（可能过期）':''}</p>)}
          <div className="tc-tabs" role="tablist">{[['balances','余额'],['positions','持仓'],['orders','普通挂单']].map(([id,title]) => <button key={id} role="tab" aria-selected={tab===id} onClick={() => setTab(id)}>{title}</button>)}</div>
          <div className="tc-table-wrap"><table><thead><tr>{(tab==='balances'?['账户','币种','总量','净额','可用','占用','负债']:tab==='positions'?['账户','标的','方向','币数量','合约张数','入场价','标记价','强平价','保证金模式','未实现盈亏','杠杆']:['账户','标的','方向','类型','价格','数量','剩余','状态','创建时间']).map(x => <th key={x}>{x}</th>)}</tr></thead><tbody>
            {snapshots.flatMap(s => (tab==='balances'?s.balances:tab==='positions'?s.positions:s.orders).map((row: any,i) => <tr key={s.connectionId+i}><td>{visible.find(c => c.id===s.connectionId)?.alias}</td>{(tab==='balances'?[row.asset,row.total,row.net,row.free,row.used,row.debt]:tab==='positions'?[row.market,row.side==='long'?'多':'空',row.quantity,row.contracts,row.entryPrice,row.markPrice,row.liquidationPrice,row.marginMode,row.unrealizedPnl,row.leverage]:[row.market,row.side,row.type,row.price,row.quantity,row.remaining,row.status,row.createdAt?new Date(row.createdAt).toLocaleString():undefined]).map((v,j) => <td key={j}>{amount(v)}</td>)}</tr>))}
          </tbody></table></div>
          {!snapshots.some(s => (tab==='balances'?s.balances:tab==='positions'?s.positions:s.orders).length) && <div className="tc-table-empty">{snapshots.length?'当前没有可展示的'+(tab==='balances'?'余额':tab==='positions'?'持仓':'普通挂单'):'尚未取得账户数据，请刷新或检查连接状态。'}</div>}
          {snapshots.flatMap(s => s.warnings).map((w,i) => <p key={i} className="tc-muted">{w}</p>)}<p className="tc-muted">只覆盖第一阶段支持的账户；挂单不含全部条件/算法订单。本页没有交易操作。</p>
        </> : <>
          <section className="tc-preferences"><h2>外观</h2><p>在两个产品中保持一致的工作界面。</p><div className="tc-segments">{([['system','跟随系统'],['light','浅色'],['dark','深色']] as const).map(([value,title]) => <button key={value} aria-pressed={view.settings.appearance===value} onClick={() => void run(async () => apply(await bridge.appearance(value)))}>{title}</button>)}</div></section>
          <section className="tc-preferences"><h2>刷新</h2><p>前台30秒、后台120秒；可随时手动刷新。断网暂停，恢复后重新校验。</p></section>
          <section className="tc-preferences"><h2>模型与 Agent</h2><p>模型凭据与交易所凭据相互独立，交易所凭据不会发送给模型。</p><button onClick={() => options.openAgentSettings?.()}>打开原有模型设置</button></section>
        </>}
      </main>
    </div>}
    {wizard>0 && <div className="tc-overlay"><section className="tc-dialog" role="dialog" aria-modal="true" aria-labelledby="tc-wizard-title"><div className="tc-dialog-heading"><div><p className="tc-eyebrow">步骤 {wizard}/4</p><h2 id="tc-wizard-title">连接交易所</h2></div><button aria-label="取消连接" onClick={cancel}>×</button></div>
      {wizard===1 && <><label>交易所<select aria-label="交易所" value={input.venue} onChange={e => { const v=e.target.value as Venue; setInput({...input,venue:v,kind:v==='binance'?'spot':v==='okx'?'trading':'perpetual',address:undefined}); }}>
        {(Object.keys(names) as Venue[]).map(v => <option key={v} value={v}>{names[v]}</option>)}</select></label>
        <label>环境<select aria-label="连接环境" value={input.environment} onChange={e => setInput({...input,environment:e.target.value as Environment})}><option value="test">测试网 / 模拟盘</option><option value="live">实盘（仅查看）</option></select></label>
        {input.venue==='binance' && <label>账户类型<select aria-label="账户类型" value={input.kind} onChange={e => setInput({...input,kind:e.target.value as any})}><option value="spot">币安现货</option><option value="usdm">币安 U 本位合约</option></select></label>}
        {input.venue==='okx' && <label>注册地区<select aria-label="注册地区" value={input.region??'global'} onChange={e => setInput({...input,region:e.target.value as any})}><option value="global">全球站</option><option value="us_au">美国 / 澳洲</option><option value="eea">欧洲</option></select></label>}
        <label>连接名称<input aria-label="连接名称" value={input.alias} maxLength={40} onChange={e => setInput({...input,alias:e.target.value})}/></label>
        <p className="tc-muted">保存后不能直接切换环境。换环境需要重新填写并校验；两个客户端分别连接。</p>
        <button className="tc-primary" disabled={!input.alias.trim()} onClick={() => setWizard(2)}>下一步</button></>}
      {wizard===2 && <><h3>{names[input.venue]} · {envName(input.environment)} · {kindNames[input.kind]}</h3>
        {input.venue==='hyperliquid' ? <><p className="tc-tag">观察模式（只读）</p><p>只填写主钱包公开地址。无需私钥或API钱包授权，不验证地址所有权。</p><label>主钱包地址<input aria-label="主钱包地址" placeholder="0x…" value={input.address??''} onChange={e => setInput({...input,address:e.target.value.trim()})}/></label></> : <>
          <p>在交易所的 API 管理页面手动创建专用 Key，仅保留读取；禁止提现和交易/划转权限。</p>
          {input.environment==='test' && input.venue==='binance' ? <p className="tc-warning">测试网无法校验权限（测试网无真实资金）</p> : <p>保存前会核对当前权限，无法确认时不保存。</p>}
          <p>{input.venue==='okx'?'模拟盘需单独创建模拟API；需要 API Key、Secret、Passphrase。':'现货与合约测试Key来自对应测试环境；需要 API Key、Secret。'}</p>
          <button onClick={() => options.openGuide?.(guide(input))}>打开官方创建说明 ↗</button><p className="tc-muted">下一步将在 macOS 原生安全面板输入，凭据不会进入聊天或网页表单。</p></>}
        <div className="tc-actions"><button onClick={() => setWizard(1)}>返回</button><button className="tc-primary" disabled={input.venue==='hyperliquid'&&!/^0x[a-fA-F0-9]{40}$/.test(input.address??'')} onClick={() => setWizard(3)}>下一步</button></div></>}
      {wizard===3 && <><h3>{input.venue==='hyperliquid'?'校验观察地址':'安全输入与校验'}</h3><p>校验所选环境的读取连接，尚不保存凭据。请勿输入主钱包私钥或账户登录密码。</p><button className="tc-primary" disabled={busy} onClick={validate}>{busy?'正在校验…':input.venue==='hyperliquid'?'读取公开账户':'打开安全输入面板'}</button>{busy&&<div className="tc-skeleton" aria-label="正在校验"><div/><div/></div>}<button disabled={busy} onClick={() => setWizard(2)}>返回</button></>}
      {wizard===4 && draft && <><h3>连接可用，请核对后保存</h3><p>{draft.input.alias} · {names[draft.input.venue]} · {envName(draft.input.environment)} · {kindNames[draft.input.kind]}</p>
        <p className={draft.permission.verified?'tc-muted':'tc-warning'}>{draft.permission.source==='binance_test_unverified'?'测试网无法校验权限（测试网无真实资金）':draft.input.venue==='hyperliquid'?'观察模式（只读）':'权限已校验 · 不含提现权限'}</p>
        <p>数据已取得。保存后仅用于本机，已有环境不能直接切换。</p><button className="tc-primary" disabled={busy} onClick={() => void run(async () => { apply(await bridge.save(draft.id)); setWizard(0); setDraft(null); setPage('exchanges'); setEnvironment(draft.input.environment); })}>{busy?'保存中…':draft.input.venue==='hyperliquid'?'保存观察地址':'保存到钥匙串'}</button></>}
      {error && <p className="tc-error" role="alert">{error}</p>}<button className="tc-quiet" onClick={cancel}>取消</button>
    </section></div>}
    {disconnect && <div className="tc-overlay"><section className="tc-dialog" role="dialog" aria-modal="true" aria-label="确认断开"><h2>断开 {disconnect.alias}？</h2><p>将停止更新并删除本机连接凭据和资产缓存。不会删除交易所的 Key，请在官网自行管理。</p><div className="tc-actions"><button onClick={() => setDisconnect(null)}>取消</button><button className="tc-danger" disabled={busy} onClick={() => void run(async () => { apply(await bridge.disconnect(disconnect.id)); setDisconnect(null); })}>确认断开</button></div>{error&&<p role="alert" className="tc-error">{error}</p>}</section></div>}
  </div>;
}
export function mountTradingShell(element: HTMLElement, bridge: TradingBridge, options: ShellOptions): () => void {
  const root = createRoot(element); root.render(<Shell bridge={bridge} options={options}/>); return () => root.unmount();
}
