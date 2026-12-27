import { CoreError } from './errors.js';
import type { ConnectionInput } from './types.js';
export const ORIGINS = {
  binance: { spot: { test: 'https://testnet.binance.vision', live: 'https://api.binance.com' },
    usdm: { test: 'https://demo-fapi.binance.com', live: 'https://fapi.binance.com' } },
  okx: { global: 'https://openapi.okx.com', us_au: 'https://us.okx.com', eea: 'https://eea.okx.com' },
  hyperliquid: { test: 'https://api.hyperliquid-testnet.xyz', live: 'https://api.hyperliquid.xyz' }
} as const;
const reads: Record<string, number> = {
  '/sapi/v1/account/apiRestrictions': 1,
  '/api/v3/account': 20, '/api/v3/openOrders': 80, '/api/v3/time': 1,
  '/api/v3/exchangeInfo': 20, '/api/v3/ticker/price': 4,
  '/fapi/v3/account': 5, '/fapi/v3/positionRisk': 5, '/fapi/v1/symbolConfig': 5, '/fapi/v1/openOrders': 40,
  '/fapi/v1/time': 1, '/fapi/v1/exchangeInfo': 1, '/fapi/v2/ticker/price': 2,
  '/api/v5/account/config': 1, '/api/v5/account/balance': 1,
  '/api/v5/account/positions': 1, '/api/v5/trade/orders-pending': 1,
  '/api/v5/public/time': 1, '/api/v5/public/instruments': 1, '/api/v5/market/tickers': 1
};
const info = new Set(['meta', 'spotMeta', 'allMids', 'clearinghouseState', 'frontendOpenOrders', 'userAbstraction', 'spotClearinghouseState']);
const query = new Set(['timestamp', 'recvWindow', 'signature', 'symbol', 'instType', 'limit', 'after', 'before', 'omitZeroBalances']);
export function assertReadRequest(input: ConnectionInput, url: string, method: string, body?: string): number {
  let u: URL; try { u = new URL(url); } catch { throw new CoreError('INVALID_INPUT'); }
  if (u.username || u.password || u.hash || u.protocol !== 'https:') throw new CoreError('INVALID_INPUT');
  if (input.venue === 'hyperliquid') {
    if (u.origin !== ORIGINS.hyperliquid[input.environment] || u.pathname !== '/info' || u.search || method !== 'POST') throw new CoreError('INVALID_INPUT');
    let data: any; try { data = JSON.parse(body ?? ''); } catch { throw new CoreError('INVALID_INPUT'); }
    if (!info.has(data.type) || Object.keys(data).some(k => !['type', 'user', 'dex'].includes(k))
      || ('user' in data && data.user !== input.address) || (data.dex !== undefined && data.dex !== '')) throw new CoreError('INVALID_INPUT');
    if (['clearinghouseState', 'frontendOpenOrders', 'userAbstraction', 'spotClearinghouseState'].includes(data.type) && data.user !== input.address) throw new CoreError('INVALID_INPUT');
    return ['allMids', 'clearinghouseState'].includes(data.type) ? 2 : 20;
  }
  if (method !== 'GET' || body || !Object.hasOwn(reads, u.pathname) || [...u.searchParams.keys()].some(k => !query.has(k))) throw new CoreError('INVALID_INPUT');
  if (input.venue === 'okx') {
    if (u.origin !== ORIGINS.okx[input.region ?? 'global'] || !u.pathname.startsWith('/api/v5/')) throw new CoreError('INVALID_INPUT');
  } else {
    const kind = input.kind as 'spot' | 'usdm';
    if (u.pathname.startsWith('/sapi/')) {
      if (input.environment !== 'live' || u.origin !== ORIGINS.binance.spot.live) throw new CoreError('INVALID_INPUT');
    } else if (u.origin !== ORIGINS.binance[kind][input.environment]
      || (kind === 'spot' ? !u.pathname.startsWith('/api/v3/') : !u.pathname.startsWith('/fapi/'))) throw new CoreError('INVALID_INPUT');
  }
  if (u.searchParams.has('symbol')) {
    if (u.pathname.endsWith('/openOrders')) return input.kind === 'spot' ? 6 : 1;
    if (u.pathname.endsWith('/ticker/price')) return input.kind === 'spot' ? 2 : 1;
  }
  return reads[u.pathname];
}
export class Limiter {
  private buckets = new Map<string, { used: number; until: number }>();
  take(key: string, cost: number, limit: number, windowMs: number, now = Date.now()): void {
    let bucket = this.buckets.get(key);
    if (!bucket || now >= bucket.until) { bucket = { used: 0, until: now + windowMs }; this.buckets.set(key, bucket); }
    if (bucket.used + cost > limit) throw new CoreError('RATE_LIMIT');
    bucket.used += cost;
  }
}
const sharedLimiter = new Limiter();
export function parseJson(text: string): any {
  try {
    return (JSON.parse as any)(text, (_: string, v: any, context?: { source: string }) =>
      typeof v === 'number' && !Number.isSafeInteger(v) && Number.isInteger(v) && context?.source ? context.source : v);
  } catch { throw new CoreError('SCHEMA_CHANGED'); }
}
export class Network {
  private minuteBudget = 600;
  constructor(private input: ConnectionInput, readonly fetcher: typeof fetch = fetch,
    private limiter: Limiter = sharedLimiter) {}
  async request(url: string, method: string, headers: Record<string, string> = {}, body?: string, signal?: AbortSignal): Promise<any> {
    for (let attempt = 0; ; attempt++) {
      try { return await this.once(url, method, headers, body, signal); }
      catch (error) {
        if (signal?.aborted || attempt >= 2 || !(error instanceof CoreError) || !['NETWORK','TIMEOUT','VENUE_UNAVAILABLE'].includes(error.code)) throw error;
        await new Promise<void>((resolve, reject) => {
          if (signal?.aborted) return reject(new CoreError('CANCELED'));
          const aborted = () => { clearTimeout(timer); reject(new CoreError('CANCELED')); };
          const timer = setTimeout(() => { signal?.removeEventListener('abort', aborted); resolve(); }, 250 * 2 ** attempt + Math.random() * 200);
          signal?.addEventListener('abort', aborted, {once:true});
        });
      }
    }
  }
  private async once(url: string, method: string, headers: Record<string, string>, body?: string, signal?: AbortSignal): Promise<any> {
    const cost = assertReadRequest(this.input, url, method, body); const u = new URL(url);
    this.limiter.take(u.origin, cost, this.input.venue === 'okx' ? 60 : this.minuteBudget, 60_000);
    if (this.input.venue === 'okx') this.limiter.take(u.origin + u.pathname, 1,
      u.pathname.endsWith('/config') ? 2 : u.pathname.endsWith('/time') ? 5 : 5, 2000);
    let response: Response;
    try { response = await this.fetcher(url, { method, headers, body, redirect: 'error',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000) }); }
    catch (error) {
      if (signal?.aborted) throw new CoreError(signal.reason?.name === 'TimeoutError' ? 'TIMEOUT' : 'CANCELED');
      if ((error as Error)?.name === 'TimeoutError') throw new CoreError('TIMEOUT');
      throw new CoreError('NETWORK');
    }
    if ([429, 418].includes(response.status)) {
      const retry = response.headers.get('retry-after');
      const milliseconds = retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : retry ? Date.parse(retry) - Date.now() : 60_000;
      throw new CoreError('RATE_LIMIT', Date.now() + Math.max(1000, Math.min(Number.isFinite(milliseconds) ? milliseconds : 60_000, 86_400_000)));
    }
    const fallback = response.status === 403 ? 'REGION_OR_IP_DENIED' : 'TEMPORARY';
    if (response.status === 451) throw new CoreError('REGION_OR_IP_DENIED');
    if (response.status >= 500) throw new CoreError('VENUE_UNAVAILABLE');
    const temporary = !response.ok && response.status>=400 && response.status<500;
    // 流式限制大小，不让异常交易所响应耗尽内存。
    const reader = response.body?.getReader(); if (!reader) throw new CoreError(temporary?fallback:'SCHEMA_CHANGED');
    const chunks: Uint8Array[] = []; let size = 0;
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength; if (size > 12_000_000) { await reader.cancel(); throw new CoreError('SCHEMA_CHANGED'); }
      chunks.push(value);
    }
    let object;
    try { object=parseJson(Buffer.concat(chunks).toString('utf8')); }
    catch(e){ if(temporary)throw new CoreError(fallback); throw e; }
    if (u.pathname.endsWith('/exchangeInfo') && Array.isArray(object?.rateLimits)) {
      for (const limit of object.rateLimits) if (limit.rateLimitType === 'REQUEST_WEIGHT' && limit.interval === 'MINUTE'
        && Number.isFinite(Number(limit.limit)) && Number(limit.limit) > 0) this.minuteBudget = Math.min(this.minuteBudget, Math.max(1, Math.floor(Number(limit.limit) / 2)));
    }
    const code = String(object?.code ?? '0');
    if ((this.input.venue==='binance' && ['-2015','-1022'].includes(code))
        || (this.input.venue==='okx' && ['50101','50105','50113','50114'].includes(code)))
      throw new CoreError('AUTH_OR_ACCESS');
    if (response.status===403) throw new CoreError(fallback);
    if (['50011', '-1003', '-1015'].includes(code)) throw new CoreError('RATE_LIMIT');
    if (code === '-1021' || code === '50102') throw new CoreError('CLOCK_SKEW');
    if (code==='50110') throw new CoreError('REGION_OR_IP_DENIED');
    if ((this.input.venue==='okx' && ['50111','50119'].includes(code))
        || (this.input.venue==='binance' && code==='-2014')) throw new CoreError('AUTH_INVALID');
    if (!response.ok || !['0','200'].includes(code)) throw new CoreError('TEMPORARY');
    return object;
  }
}
