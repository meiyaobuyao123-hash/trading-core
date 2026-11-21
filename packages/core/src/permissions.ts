import { CoreError } from './errors.js';
import type { ConnectionInput, Permission } from './types.js';
export const TEST_WARNING = '测试网无法校验权限（测试网无真实资金）';
export function validateInput(value: unknown): ConnectionInput {
  const i = value as ConnectionInput;
  if (!i || Object.keys(i).some(k => !['venue','environment','kind','alias','region','address'].includes(k))) throw new CoreError('INVALID_INPUT');
  const kinds = { binance: ['spot', 'usdm'], okx: ['trading'], hyperliquid: ['perpetual'] };
  if (!i || !Object.hasOwn(kinds, i.venue) || !['test', 'live'].includes(i.environment)
    || !kinds[i.venue].includes(i.kind) || typeof i.alias !== 'string'
    || !i.alias.trim() || i.alias.length > 40 || /[\u0000-\u001f]/.test(i.alias)) throw new CoreError('INVALID_INPUT');
  if (i.venue === 'hyperliquid' && (typeof i.address !== 'string' || !/^0x[a-fA-F0-9]{40}$/.test(i.address))) throw new CoreError('INVALID_INPUT');
  if (i.venue === 'okx' && !['global', 'us_au', 'eea'].includes(i.region ?? 'global')) throw new CoreError('INVALID_INPUT');
  // 只取白名单字段，忽略任何伪造权限、URL、私钥或环境更新属性。
  return { venue: i.venue, environment: i.environment, kind: i.kind, alias: i.alias.trim(),
    ...(i.venue === 'okx' ? { region: i.region ?? 'global' } : {}),
    ...(i.venue === 'hyperliquid' ? { address: i.address!.toLowerCase() } : {}) };
}
export function permission(input: ConnectionInput, response: any, now = Date.now()): Permission {
  if (input.venue === 'hyperliquid') return { source: 'public_only', verified: true, withdraw: 'not_applicable', checkedAt: now };
  if (input.venue === 'binance' && input.environment === 'test')
    return { source: 'binance_test_unverified', verified: false, withdraw: 'unknown', checkedAt: now };
  if (input.venue === 'binance') {
    if (response?.enableWithdrawals === true) throw new CoreError('WITHDRAW_FORBIDDEN');
    if (response?.enableWithdrawals !== false) throw new CoreError('PERMISSIONS_UNKNOWN');
    if (response.enableReading !== true) throw new CoreError('READ_MISSING');
    const write = ['enableInternalTransfer', 'permitsUniversalTransfer', 'enableMargin', 'enableFutures',
      'enableVanillaOptions', 'enableSpotAndMarginTrading', 'enablePortfolioMarginTrading', 'enableFixApiTrade'];
    if (write.some(k => response[k] === true)) throw new CoreError('WRITE_FORBIDDEN');
    if (write.some(k => typeof response[k] !== 'boolean')) throw new CoreError('PERMISSIONS_UNKNOWN');
    const known = new Set([...write, 'enableWithdrawals', 'enableReading', 'enableFixReadOnly', 'ipRestrict', 'createTime']);
    if (Object.keys(response).some(k => !known.has(k))) throw new CoreError('PERMISSIONS_UNKNOWN');
    return { source: 'binance_restrictions', verified: true, withdraw: false, checkedAt: now };
  }
  const perms = response?.data?.[0]?.perm;
  if (typeof perms !== 'string') throw new CoreError('PERMISSIONS_UNKNOWN');
  const scopes = perms.split(',').map((x: string) => x.trim());
  if (scopes.includes('withdraw')) throw new CoreError('WITHDRAW_FORBIDDEN');
  if (scopes.some((s: string) => ['trade', 'transfer', 'loan', 'earn'].includes(s))) throw new CoreError('WRITE_FORBIDDEN');
  if (scopes.some((s: string) => s !== 'read_only')) throw new CoreError('PERMISSIONS_UNKNOWN');
  if (!scopes.includes('read_only')) throw new CoreError('READ_MISSING');
  return { source: 'okx_config', verified: true, withdraw: false, checkedAt: now };
}
