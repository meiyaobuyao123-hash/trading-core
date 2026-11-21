import Decimal from 'decimal.js';
import type { Balance, Estimate, Price } from './types.js';
import { CoreError } from './errors.js';
Decimal.set({ precision: 48, toExpNeg: -40, toExpPos: 40 });
export function decimal(value: unknown): string {
  if (typeof value !== 'string' && typeof value !== 'number') throw new CoreError('SCHEMA_CHANGED');
  if (!/^-?\d+(?:\.\d+)?$/.test(String(value)) || String(value).replace(/[-.]/g,'').length > 40) throw new CoreError('SCHEMA_CHANGED');
  const n = new Decimal(value); if (!n.isFinite()) throw new CoreError('SCHEMA_CHANGED'); return n.toFixed();
}
export const add = (a: string, b: string) => new Decimal(decimal(a)).add(decimal(b)).toFixed();
export const sub = (a: string, b: string) => new Decimal(decimal(a)).sub(decimal(b)).toFixed();
export function estimateUsdt(balances: Balance[], prices: Price[], now = Date.now()): Estimate {
  type Edge = { to: string; rate: Decimal; source: string };
  const graph = new Map<string, Edge[]>(); const stale = new Set<string>(); const invalid = new Set<string>();
  for (const p of prices) {
    let n: Decimal;
    try { n = new Decimal(decimal(p.price)); } catch { invalid.add(p.base); invalid.add(p.quote); continue; }
    if (n.lte(0)) { invalid.add(p.base); invalid.add(p.quote); continue; }
    if (now - p.at > 90_000 || p.at > now + 10_000) { stale.add(p.base); stale.add(p.quote); continue; }
    const push = (from: string, to: string, rate: Decimal) => graph.set(from, [...(graph.get(from) ?? []), { to, rate, source: p.source }]);
    push(p.base, p.quote, n); push(p.quote, p.base, new Decimal(1).div(n));
  }
  const result: Estimate = { valueUsdt: null, excluded: [], pricedAssets: 0, sources: [], at: now };
  let total = new Decimal(0);
  for (const b of balances) {
    const quantity = new Decimal(decimal(b.net));
    if (quantity.isZero()) continue;
    const edges = graph.get(b.asset) ?? [];
    let route: Edge[] | undefined = b.asset === 'USDT' ? [] : undefined;
    const direct = edges.find(e => e.to === 'USDT'); if (direct) route = [direct];
    if (!route) for (const e of edges) {
      if (!['BTC', 'ETH', 'USDC', 'USDT'].includes(e.to)) continue;
      const next = graph.get(e.to)?.find(n => n.to === 'USDT'); if (next) { route = [e, next]; break; }
    }
    if (route) {
      total = total.add(route.reduce((n, e) => n.mul(e.rate), quantity)); result.pricedAssets++;
      for (const e of route) if (!result.sources.includes(e.source)) result.sources.push(e.source);
    } else result.excluded.push({ asset: b.asset, quantity: quantity.toFixed(), reason: stale.has(b.asset) ? 'stale_price' : invalid.has(b.asset) ? 'invalid_price' : 'missing_price' });
  }
  if (result.pricedAssets) result.valueUsdt = total.toFixed();
  return result;
}
