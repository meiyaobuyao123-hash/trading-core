import type { ErrorCode, SafeError } from './types.js';
const copy: Record<ErrorCode, string> = {
  AUTH_OR_ACCESS: 'Key、Secret 或口令可能填错，也可能是 IP 限制或权限不对，请核对',
  TEMPORARY: '交易所暂时拒绝请求。请检查网络、环境和权限，稍后重新校验。',
  INVALID_INPUT: '请补全连接信息，并确认所选账户和环境。',
  AUTH_INVALID: '交易所未接受这组凭据。请核对环境和 API 口令，或创建新的只读 Key。',
  READ_MISSING: '这个 Key 没有必要的读取权限。请创建允许读取的新 Key。',
  WITHDRAW_FORBIDDEN: '为保护资产，不保存带提现权限的 Key。请在交易所创建不含提现权限的只读 Key。',
  WRITE_FORBIDDEN: '当前版本只查看资产，不保存带写入权限的实盘 Key。请使用专用只读 Key。',
  PERMISSIONS_UNKNOWN: '暂时无法确认此 Key 的完整权限，未保存。请核对权限或稍后重试。',
  RATE_LIMIT: '刷新过于频繁，交易所要求稍等。请稍后重试，现有数据仍保留。',
  TIMEOUT: '交易所响应超时。请检查网络后重试。',
  NETWORK: '暂时连不上交易所，已保留上次数据。请检查网络后重试。',
  REGION_OR_IP_DENIED: '交易所拒绝此网络或账户地区的访问。请核对 Key 的 IP 限制和注册站点。',
  CLOCK_SKEW: '电脑时间与交易所相差过大。请开启系统自动校时后重试。',
  VENUE_UNAVAILABLE: '交易所暂时不可用。请稍后重试。',
  SCHEMA_CHANGED: '交易所返回的数据格式发生变化。已停止更新这部分数据，请更新客户端。',
  KEYCHAIN_UNAVAILABLE: 'macOS 钥匙串未允许访问，连接未保存。请解锁或允许本 App 访问后重试。',
  CANCELED: '操作已取消，没有保存新连接。',
  DUPLICATE_ACCOUNT: '该环境的账户已经连接。请打开现有连接，避免重复计算。',
  LOCAL_STORAGE: '本机数据暂不可用，已暂停刷新。请检查可用空间或重启。',
  UNSUPPORTED_ACCOUNT: '此账户类型第一阶段暂不支持。',
  UNKNOWN: '连接遇到未识别的问题，已安全停止。请更新客户端或反馈。'
};
export class CoreError extends Error {
  constructor(public code: ErrorCode, public retryAt?: number) { super(copy[code]); this.name = 'CoreError'; }
}
export function safeError(error: unknown): SafeError {
  let code: ErrorCode = error instanceof CoreError ? error.code : 'UNKNOWN';
  if (!(error instanceof CoreError)) {
    const name = String((error as Error)?.name ?? '');
    // 只识别错误类型，绝不把第三方 message/请求对象送日志或界面。
    if (/InvalidNonce/.test(name)) code = 'CLOCK_SKEW';
    else if (/Authentication/.test(name)) code = 'AUTH_INVALID';
    else if (/PermissionDenied|RestrictedLocation/.test(name)) code = 'REGION_OR_IP_DENIED';
    else if (/RateLimit|DDoS/.test(name)) code = 'RATE_LIMIT';
    else if (/Timeout/.test(name)) code = 'TIMEOUT';
    else if (/Network/.test(name)) code = 'NETWORK';
    else if (/ExchangeNotAvailable|OnMaintenance/.test(name)) code = 'VENUE_UNAVAILABLE';
    else if (/Abort/.test(name)) code = 'CANCELED';
  }
  return { code, message: copy[code], retryable: ['TEMPORARY','AUTH_OR_ACCESS','REGION_OR_IP_DENIED','CLOCK_SKEW','RATE_LIMIT', 'TIMEOUT', 'NETWORK', 'VENUE_UNAVAILABLE'].includes(code),
    ...(error instanceof CoreError && error.retryAt ? { retryAt: error.retryAt } : {}) };
}
export function safeText(value: string): string {
  return value.replace(/sk-(?:ant-)?[\w-]+/gi, '[已过滤]')
    .replace(/(?:Bearer\s+)[\w.-]+/gi, '[已过滤]')
    .replace(/\b(?:0x)?[a-f0-9]{64}\b/gi, '[已过滤]')
    .replace(/https?:\/\/[^\s]+[?][^\s]+/g, '[已过滤链接]')
    .replace(/[\u0000-\u001f]/g, ' ').slice(0, 256);
}
