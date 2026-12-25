import Decimal from 'decimal.js';
import { CoreError } from './errors.js';
import { decimal, add, sub } from './valuation.js';
import type { Balance, OpenOrder, Position, Price } from './types.js';
export function array(x: any): any[] { if (!Array.isArray(x) || x.length > 100_000) throw new CoreError('SCHEMA_CHANGED'); return x; }
export function label(x: any): string {
  if (!['string', 'number'].includes(typeof x) || !/^[\p{L}\p{M}\p{N}_@./:-]{1,90}$/u.test(String(x))) throw new CoreError('SCHEMA_CHANGED');
  if (typeof x === 'number' && !Number.isSafeInteger(x)) throw new CoreError('SCHEMA_CHANGED'); return String(x);
}
const optional = (v: any): string | undefined => v === undefined || v === null || v === '' ? undefined : decimal(v);
export function binanceBalances(data: any, kind: string, now: number): Balance[] {
  return array(kind === 'spot' ? data.balances : data.assets).map(b => {
    const total = decimal(kind === 'spot' ? add(decimal(b.free), decimal(b.locked)) : b.walletBalance);
    return { asset: label(b.asset), total, free: decimal(kind === 'spot' ? b.free : b.availableBalance),
      used: kind === 'spot' ? decimal(b.locked) : undefined,
      net: kind === 'spot' ? total : b.marginBalance !== undefined ? decimal(b.marginBalance) : add(total, decimal(b.unrealizedProfit)), fetchedAt: now };
  }).filter(b => b.net !== '0' || b.total !== '0');
}
export function binancePositions(data: any): Position[] {
  return array(data).filter(p => decimal(p.positionAmt) !== '0').map(p => ({ market: label(p.symbol),
    side: new Decimal(decimal(p.positionAmt)).lt(0) || p.positionSide === 'SHORT' ? 'short' : 'long',
    quantity: new Decimal(decimal(p.positionAmt)).abs().toFixed(), entryPrice: optional(p.entryPrice),
    markPrice: optional(p.markPrice), unrealizedPnl: optional(p.unRealizedProfit),
    liquidationPrice: optional(p.liquidationPrice), leverage: optional(p.leverage),
    marginMode: p.marginType === 'isolated' ? 'isolated' : p.marginType === 'cross' ? 'cross' : undefined }));
}
export function binanceOrders(data: any): OpenOrder[] {
  return array(data).map(o => ({ id: label(o.orderId), market: label(o.symbol), side: label(o.side), type: label(o.type),
    price: optional(o.price), quantity: decimal(o.origQty), remaining: sub(decimal(o.origQty), decimal(o.executedQty)),
    status: label(o.status), createdAt: typeof o.time === 'number' ? o.time : undefined }));
}
function quotes(rows:any[],convert:(tick:any)=>Price):Price[]{
  const valid:Price[]=[];
  for(const row of rows){try{const q=convert(row);if(new Decimal(q.price).gt(0))valid.push(q);}catch{ /* a malformed quote cannot invalidate unrelated assets */ }}
  return valid;
}
export function binancePrices(markets: any, ticks: any, now: number): Price[] {
  const entries = new Map(array(markets.symbols).filter(m=>typeof m?.symbol==='string').map(m=>[m.symbol,m]));
  return quotes(array(ticks), t=>{
    const m=entries.get(t.symbol);
    return {base:label(m.baseAsset),quote:label(m.quoteAsset),price:decimal(t.price),at:now,source:label(t.symbol)};
  });
}
export function okxBalances(data: any, now: number): Balance[] {
  const account = array(data.data)[0]; if (!account) throw new CoreError('SCHEMA_CHANGED');
  return array(account.details).map(b => ({ asset: label(b.ccy), net: decimal(b.eq), total: decimal(b.cashBal ?? b.eq),
    free: optional(b.availBal), used: optional(b.frozenBal), debt: optional(b.liab), fetchedAt: now })).filter(b => b.net !== '0');
}
export function okxPositions(data: any, markets: any): Position[] {
  const instruments = new Map(array(markets.data).map(m => [label(m.instId), m]));
  return array(data.data).filter(p => p.instType === 'SWAP' && p.instId?.endsWith('-USDT-SWAP') && decimal(p.pos) !== '0').map(p => {
    const m: any = instruments.get(p.instId); if (!m || m.ctType !== 'linear') throw new CoreError('SCHEMA_CHANGED');
    const contracts = new Decimal(decimal(p.pos)); const size = new Decimal(decimal(m.ctVal)).mul(decimal(m.ctMult || '1'));
    if (m.ctValCcy !== p.instId.split('-')[0]) throw new CoreError('SCHEMA_CHANGED');
    return { market: label(p.instId), side: p.posSide === 'short' || contracts.lt(0) ? 'short' : 'long',
      contracts: contracts.abs().toFixed(), quantity: contracts.abs().mul(size).toFixed(),
      entryPrice: optional(p.avgPx), markPrice: optional(p.markPx), unrealizedPnl: optional(p.upl),
      liquidationPrice: optional(p.liqPx), leverage: optional(p.lever), marginMode: label(p.mgnMode) };
  });
}
export function okxOrders(data: any): OpenOrder[] {
  return array(data.data).filter(o => o.instType === 'SPOT' || o.instType === 'SWAP' && o.instId?.endsWith('-USDT-SWAP')).map(o => ({
    id: label(o.ordId), market: label(o.instId), side: label(o.side), type: label(o.ordType), price: optional(o.px),
    quantity: decimal(o.sz), remaining: sub(decimal(o.sz), decimal(o.accFillSz)), status: label(o.state),
    createdAt: Number.isFinite(Number(o.cTime)) ? Number(o.cTime) : undefined }));
}
export function okxPrices(data: any, now: number): Price[] {
  return quotes(array(data.data),t=>{
    const [base,quote,extra]=label(t.instId).split('-');
    if(extra!==undefined)throw new CoreError('SCHEMA_CHANGED');
    return {base:label(base),quote:label(quote),price:decimal(t.last),at:Number(t.ts)||now,source:label(t.instId)};
  });
}
export function hlBalances(data: any, now: number): Balance[] {
  const net = decimal(data?.marginSummary?.accountValue);
  return net === '0' ? [] : [{ asset: 'USDC', total: net, net, free: optional(data.withdrawable), fetchedAt: now }];
}
export function hlPositions(data: any): Position[] {
  return array(data.assetPositions).map(x => x.position).filter(p => !String(p.coin).includes(':') && decimal(p.szi) !== '0').map(p => ({
    market: label(p.coin), side: new Decimal(decimal(p.szi)).lt(0) ? 'short' : 'long', quantity: new Decimal(decimal(p.szi)).abs().toFixed(),
    entryPrice: optional(p.entryPx), unrealizedPnl: optional(p.unrealizedPnl), liquidationPrice: optional(p.liquidationPx),
    leverage: optional(p.leverage?.value), marginMode: p.leverage?.type === 'cross' ? 'cross' : 'isolated' }));
}
export function hlOrders(data: any): OpenOrder[] {
  return array(data).filter(o => !String(o.coin).startsWith('@') && !String(o.coin).includes(':')).map(o => ({
    id: label(o.oid), market: label(o.coin), side: o.side === 'B' ? 'buy' : 'sell', type: label(o.orderType),
    price: optional(o.limitPx), quantity: decimal(o.origSz), remaining: decimal(o.sz), status: decimal(o.origSz) === decimal(o.sz) ? 'open' : 'partially_filled', createdAt: o.timestamp }));
}
export function hlPrices(meta: any, mids: any, now: number): Price[] {
  const tokens = new Map(array(meta.tokens).filter(t=>Number.isInteger(t?.index)).map(t=>[t.index,t.name]));
  if(!tokens.size && array(meta.universe).length)throw new CoreError('SCHEMA_CHANGED');
  const name=(i:number)=>tokens.get(i)==='USDT0'?'USDT':label(tokens.get(i));
  return quotes(array(meta.universe), m=>({base:name(m.tokens[0]),quote:name(m.tokens[1]),price:decimal(mids[m.name]),at:now,
    source:label(m.name)+(m.tokens.some((i:number)=>tokens.get(i)==='USDT0')?' (USDT0)':'')}));
}
