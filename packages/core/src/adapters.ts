import { binance, okx } from 'ccxt';
import type { ConnectionInput, Credential, Permission, ReadAdapter, Snapshot, Price } from './types.js';
import { permission, TEST_WARNING } from './permissions.js';
import { Network, ORIGINS } from './network.js';
import { estimateUsdt } from './valuation.js';
import { CoreError } from './errors.js';
import * as p from './parsers.js';
import { createHash } from 'node:crypto';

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
    const now = Date.now(); let balances; let positions; let orders; let prices: Price[] = [];
    const warnings: string[] = []; let partial = false; let identity: string | undefined;
    const priced = async (operation: () => Promise<Price[]>) => {
      try { prices = await operation(); } catch { partial = true; warnings.push('部分公开行情不可用，缺价资产未计入估算。'); }
    };
    if (this.input.venue === 'binance') {
      const spot = this.input.kind === 'spot'; const api = spot ? 'private' : 'fapiPrivateV3';
      const account = await this.get('account', api, signal);
      balances = p.binanceBalances(account, this.input.kind, now);
      if (account.uid !== undefined) identity = String(account.uid);
      // 不能确定UID时不猜账户所有权，服务层会阻止同分区的不明重复连接。
      positions = spot ? [] : p.binancePositions(await this.get('positionRisk', 'fapiPrivateV3', signal));
      orders = p.binanceOrders(await this.get('openOrders', spot ? 'private' : 'fapiPrivate', signal));
      if (this.input.environment === 'test') warnings.push(TEST_WARNING);
      await priced(async () => p.binancePrices(await this.get('exchangeInfo', spot ? 'public' : 'fapiPublic', signal),
        await this.get('ticker/price', spot ? 'public' : 'fapiPublicV2', signal), now));
    } else if (this.input.venue === 'okx') {
      const config = await this.get('account/config', 'private', signal);
      identity = config.data?.[0]?.uid;
      balances = p.okxBalances(await this.get('account/balance', 'private', signal), now);
      const market = await this.get('public/instruments', 'public', signal, { instType: 'SWAP' });
      positions = p.okxPositions(await this.get('account/positions', 'private', signal, { instType: 'SWAP' }), market);
      // 按账户覆盖SPOT/SWAP普通挂单；固定limit，满页不谎称完整。
      const orderData = await this.get('trade/orders-pending', 'private', signal, { limit: 100 });
      orders = p.okxOrders(orderData);
      if (p.array(orderData.data).length === 100) { partial = true; warnings.push('普通挂单达到分页上限，当前列表不完整。'); }
      await priced(async () => p.okxPrices(await this.get('market/tickers', 'public', signal, { instType: 'SPOT' }), now));
    } else {
      identity = this.input.address;
      const data = await this.info('clearinghouseState', signal, true);
      balances = p.hlBalances(data, now); positions = p.hlPositions(data);
      orders = p.hlOrders(await this.info('frontendOpenOrders', signal, true));
      warnings.push('观察模式（只读） · 公开地址，不验证所有权。');
      await priced(async () => p.hlPrices(await this.info('spotMeta', signal), await this.info('allMids', signal), now));
    }
    if (signal.aborted) throw new CoreError('CANCELED');
    return { accountIdentity: identity ? createHash('sha256').update(this.input.venue + ':' + this.input.environment + ':' + this.input.kind + ':' + identity).digest('hex') : undefined,
      connectionId: this.id, balances, positions, orders,
      quoteTotals: balances.map(b => ({ currency: b.asset, amount: b.net })),
      estimate: estimateUsdt(balances, prices, now), fetchedAt: now, partial, warnings };
  }
  async close(): Promise<void> {
    if (this.exchange) { this.exchange.apiKey = ''; this.exchange.secret = ''; this.exchange.password = ''; await this.exchange.close(); }
  }
}
