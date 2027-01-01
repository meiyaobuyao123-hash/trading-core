import { binance, okx } from 'ccxt';
import type { ConnectionInput, Credential, Permission, ReadAdapter, Snapshot, Price } from './types.js';
import { permission, TEST_WARNING } from './permissions.js';
import { Network, ORIGINS } from './network.js';
import { decimal,sub } from './valuation.js';
import { estimateUsdt } from './valuation.js';
import { CoreError } from './errors.js';
import * as p from './parsers.js';
import { createHash } from 'node:crypto';

const zero=(v:unknown)=>typeof v==='number'?v===0:typeof v==='string'&&/^-?0(?:\.0+)?$/.test(v);
type MarketCache={expires:number;data:any;known:Set<string>;unmatched:Set<string>};
const catalogs=new WeakMap<typeof fetch,Map<string,MarketCache>>();
async function specs(transport:typeof fetch,scope:string,symbols:string[],load:()=>Promise<any>){
  const markets=catalogs.get(transport)??new Map<string,MarketCache>();
  catalogs.set(transport,markets);
  const saved=markets.get(scope);
  if(saved && saved.expires>Date.now() && symbols.every(k=>saved.known.has(k)||saved.unmatched.has(k)))return saved.data;
  const data=await load();
  const known=new Set<string>(p.array(data.symbols).map(m=>m?.symbol).filter(s=>typeof s==='string'));
  if(!known.size)throw new CoreError('SCHEMA_CHANGED');
  const unmatched=new Set(symbols.filter(s=>!known.has(s)));
  markets.set(scope,{expires:Date.now()+3600000,data,known,unmatched});
  return data;
}

const clocks=new WeakMap<typeof fetch,Map<string,{until:number,difference:number}>>();
export async function serverDifference(input:ConnectionInput,net:Network,signal:AbortSignal){
  if(input.venue==='hyperliquid')return 0;
  const ok=input.venue==='okx', futures=input.kind==='usdm';
  const url=ok?ORIGINS.okx[input.region??'global']+'/api/v5/public/time':
    ORIGINS.binance[futures?'usdm':'spot'][input.environment]+(futures?'/fapi/v1/time':'/api/v3/time');
  const scope=url+input.environment;
  if(typeof net.fetcher!=='function')return 0;
  const entries=clocks.get(net.fetcher)??new Map<string,{until:number,difference:number}>();
  clocks.set(net.fetcher,entries);
  const saved=entries.get(scope),before=Date.now();
  if(saved&&saved.until>before)return saved.difference;
  try{
    const headers:Record<string,string>={};
    if(ok&&input.environment==='test')headers['x-simulated-trading']='1';
    const response=await net.request(url,'GET',headers,undefined,AbortSignal.any([signal,AbortSignal.timeout(3000)]));
    const server=Number(ok?response?.data?.[0]?.ts:response?.serverTime);
    const difference=Math.round((Date.now()+before)/2-server);
    if(!Number.isSafeInteger(server)||Math.abs(difference)>86400000)return 0;
    entries.set(scope,{until:before+600000,difference});
    return difference;
  }catch{return 0}
}

export class Adapter implements ReadAdapter {
  private exchange: any; private signal?: AbortSignal;
  constructor(private input: ConnectionInput, private id: string, secret?: Credential,
    private network = new Network(input)) {
    if (input.venue !== 'hyperliquid') {
      if (!secret) throw new CoreError('AUTH_INVALID');
      this.exchange = input.venue === 'binance' ? new binance({ apiKey: secret.apiKey, secret: secret.secret, enableRateLimit: true })
        : new okx({ apiKey: secret.apiKey, secret: secret.secret, password: secret.passphrase,
          hostname: new URL(ORIGINS.okx[input.region ?? 'global']).hostname, enableRateLimit: true });
      if (input.environment === 'test') {
        if (input.venue === 'binance' && input.kind === 'usdm') this.exchange.enableDemoTrading(true);
        else this.exchange.setSandboxMode(true);
      }
      // 最终网络出口替换：签名由CCXT负责，所有请求受白名单与禁止重定向约束。
      this.exchange.fetch = (url: string, method: string, headers: Record<string,string>, body?: string) =>
        network.request(url, method, { ...this.exchange.headers, ...headers }, body, this.signal);
      this.exchange.setLastRequest = () => {};
      this.exchange.fetchHistoryCacheSize = 0;
      this.exchange.verbose = false;
    }
  }
  private async get(path: string, api: string, signal: AbortSignal, params = {}): Promise<any> {
    this.signal = signal; if (signal.aborted) throw new CoreError('CANCELED');
    if(api!=='public'&&!api.startsWith('fapiPublic')){
      this.exchange.options.timeDifference=await serverDifference(this.input,this.network,signal);
      if(signal.aborted)throw new CoreError('CANCELED');
    }
    return this.exchange.fetch2(path, [api], 'GET', params);
  }
  private async info(type: string, signal: AbortSignal, user = false): Promise<any> {
    return this.network.request(ORIGINS.hyperliquid[this.input.environment] + '/info', 'POST', { 'Content-Type': 'application/json' },
      JSON.stringify({ type, ...(user ? { user: this.input.address } : {}) }), signal);
  }
  async permissions(signal: AbortSignal): Promise<Permission> {
    let response: any;
    if (this.input.venue === 'binance' && this.input.environment === 'live') response = await this.get('account/apiRestrictions', 'sapi', signal);
    if (this.input.venue === 'okx') response = await this.get('account/config', 'private', signal);
    return permission(this.input, response);
  }
  async snapshot(signal: AbortSignal): Promise<Snapshot> {
    const now = Date.now(); let balances:Snapshot['balances']; let positions; let orders; let prices: Price[] = [];
    const warnings: string[] = []; let partial = false; let identity: string | undefined;
    function rows<T>(name:string,items:unknown,parse:(row:any)=>T[],exclude=(row:any)=>false){
      const values:T[]=[];let missed=0;
      for(const row of p.array(items)){
        try{
          if(exclude(row))continue;
          const result=parse(row);
          if(!result.length)missed++;
          values.push(...result);
        }catch{missed++;}
      }
      if(missed){partial=true;warnings.push('有 '+missed+' 条'+name+'不在支持范围或数据不完整，未显示。');}
      return values;
    }
    const priced = async (operation: () => Promise<Price[]>) => {
      try { prices = await operation(); } catch { partial = true; warnings.push('部分公开行情不可用，缺价资产未计入估算。'); }
    };
    if (this.input.venue === 'binance') {
      const spot = this.input.kind === 'spot'; const api = spot ? 'private' : 'fapiPrivateV3';
      const account = await this.get('account', api, signal);
      const key=spot?'balances':'assets';
      balances = rows('余额',account[key],b=>p.binanceBalances({[key]:[b]}, this.input.kind, now),
        b=>spot ? zero(b.free)&&zero(b.locked) : zero(b.walletBalance)&&zero(b.unrealizedProfit??0)&&zero(b.marginBalance??0));
      if (account.uid !== undefined) identity = String(account.uid);
      // 不能确定UID时不猜账户所有权，服务层会阻止同分区的不明重复连接。
      positions = spot ? [] : rows('仓位',await this.get('positionRisk','fapiPrivateV3',signal),v=>p.binancePositions([v]),v=>/^0(?:\.0+)?$/.test(v.positionAmt));
      if(!spot&&positions.some(p=>!p.leverage||!p.marginMode)){
        try{
          const settings=new Map(p.array(await this.get('symbolConfig','fapiPrivate',signal)).map(s=>[s.symbol,s]));
          for(const position of positions){
            const cfg=settings.get(position.market);
            if(!cfg)continue;
            if(!position.leverage&&Number(cfg.leverage)>0)position.leverage=decimal(cfg.leverage);
            position.marginMode??=cfg.marginType==='CROSSED'?'cross':cfg.marginType==='ISOLATED'?'isolated':undefined;
          }
        }catch{if(signal.aborted)throw new CoreError('CANCELED')}
        const missing=positions.filter(p=>!p.leverage||!p.marginMode).length;
        if(missing){partial=true;warnings.push(missing+' 个仓位缺少杠杆或保证金模式，请在交易所核对。')}
      }
      orders = rows('挂单',await this.get('openOrders', spot ? 'private' : 'fapiPrivate', signal),o=>p.binanceOrders([o]));
      if (this.input.environment === 'test') warnings.push(TEST_WARNING);
      await priced(async()=>{
        const ticks=p.array(await this.get('ticker/price',spot?'public':'fapiPublicV2',signal));
        const symbols=ticks.map(t=>t?.symbol).filter(s=>typeof s==='string');
        const metadata=await specs(this.network.fetcher,this.input.environment+':'+this.input.kind,symbols,
          ()=>this.get('exchangeInfo',spot?'public':'fapiPublic',signal));
        return p.binancePrices(metadata,ticks,now);
      });
    } else if (this.input.venue === 'okx') {
      const config = await this.get('account/config', 'private', signal);
      identity = config.data?.[0]?.uid;
      const balance=await this.get('account/balance','private',signal);
      balances=rows('余额',balance.data?.[0]?.details,b=>p.okxBalances({data:[{details:[b]}]},now),b=>/^0(?:\.0+)?$/.test(b.eq));
      const market = await this.get('public/instruments', 'public', signal, { instType: 'SWAP' });
      const instruments=new Map(p.array(market.data).map(m=>[m?.instId,m]));
      const positionsData=await this.get('account/positions','private',signal,{instType:'SWAP'});
      positions=rows('仓位',positionsData.data,pos=>p.okxPositions({data:[pos]},{data:[instruments.get(pos.instId)]}),
        pos=>/^0(?:\.0+)?$/.test(pos.pos));
      // 按账户覆盖SPOT/SWAP普通挂单；固定limit，满页不谎称完整。
      const orderData = await this.get('trade/orders-pending', 'private', signal, { limit: 100 });
      orders=rows('挂单',orderData.data,o=>p.okxOrders({data:[o]}));
      if (p.array(orderData.data).length === 100) { partial = true; warnings.push('普通挂单达到分页上限，当前列表不完整。'); }
      await priced(async () => p.okxPrices(await this.get('market/tickers', 'public', signal, { instType: 'SPOT' }), now));
    } else {
      identity = this.input.address;
      const data = await this.info('clearinghouseState', signal, true);
      balances=data?.marginSummary?.accountValue!=null?p.hlBalances(data,now):[];
      let mode:unknown;
      try{mode=await this.info('userAbstraction',signal,true)}
      catch{if(signal.aborted)throw new CoreError('CANCELED')}
      if(mode==='unifiedAccount'||mode==='portfolioMargin'){
        // Unified collateral is booked in spot. Never add perpetual accountValue twice.
        balances=[];
        try{
          const state=await this.info('spotClearinghouseState',signal,true);
          balances=rows('余额',state.balances,b=>{
            const total=decimal(b.total),used=decimal(b.hold);
            return [{asset:p.label(b.coin),net:total,total,used,free:sub(total,used),fetchedAt:now}]
          },b=>zero(b.total)&&zero(b.hold));
          warnings.push((mode==='portfolioMargin'?'组合保证金':'统一账户')+'按现货抵押余额展示，估算不等于可提金额。');
          if(!balances.length||mode==='portfolioMargin'){partial=true;warnings.push('请在交易所核对抵押、借款和实际净值。')}
        }catch{partial=true;warnings.push('无法核实统一账户抵押余额，请到交易所核对。')}
      }else if(!['default','disabled'].includes(String(mode))||!balances.length||data.unifiedAccount||data.isUnifiedAccount){
        partial=true;warnings.push('无法确认统一账户余额，当前永续数据不完整，请到交易所核对。');
      }
      positions=rows('仓位',data.assetPositions??[],v=>p.hlPositions({assetPositions:[v]}),v=>/^0(?:\.0+)?$/.test(v.position?.szi));
      if(!Array.isArray(data.assetPositions)){partial=true;warnings.push('仓位数据缺失。');}
      orders=rows('挂单',await this.info('frontendOpenOrders',signal,true),o=>p.hlOrders([o]));
      warnings.push('观察模式（只读） · 公开地址，不验证所有权。');
      await priced(async () => p.hlPrices(await this.info('spotMeta', signal), await this.info('allMids', signal), now));
    }
    if (signal.aborted) throw new CoreError('CANCELED');
    return { accountIdentity: identity ? createHash('sha256').update(this.input.venue + ':' + this.input.environment + ':' + this.input.kind + ':' + identity).digest('hex') : undefined,
      connectionId: this.id, balances, positions, orders,
      quoteTotals: balances.map(b => ({ currency: b.asset, amount: b.net })),
      planValues:Object.fromEntries(balances.flatMap(b=>{
       if(b.asset==='USDC'&&this.input.venue==='hyperliquid')return []
       const v=estimateUsdt([b],prices,now).valueUsdt
       return v?[ [b.asset,v] ]:[]
      })),estimate: estimateUsdt(balances, prices, now), fetchedAt: now, partial, warnings };
  }
  async close(): Promise<void> {
    if (this.exchange) { this.exchange.apiKey = ''; this.exchange.secret = ''; this.exchange.password = ''; await this.exchange.close(); }
  }
}
