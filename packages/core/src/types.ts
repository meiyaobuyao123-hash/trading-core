export type Venue = 'binance' | 'okx' | 'hyperliquid';
export type Environment = 'test' | 'live';
export type AccountKind = 'spot' | 'usdm' | 'trading' | 'perpetual';
export type State = 'disconnected' | 'validating' | 'connected' | 'degraded' | 'invalid' | 'permission_mismatch';
export interface ConnectionInput {
  venue: Venue; environment: Environment; kind: AccountKind;
  alias: string; region?: 'global' | 'us_au' | 'eea'; address?: string;
}
export interface Connection extends ConnectionInput {
  id: string; state: State; createdAt: number; checkedAt: number;
  permission: Permission; error?: SafeError;
}
export interface Credential { apiKey: string; secret: string; passphrase?: string }
export interface Permission {
  source: 'binance_restrictions' | 'binance_test_unverified' | 'okx_config' | 'public_only';
  verified: boolean; withdraw: false | 'unknown' | 'not_applicable'; checkedAt: number;
}
export type ErrorCode = 'INVALID_INPUT' | 'TEMPORARY' | 'AUTH_OR_ACCESS' | 'AUTH_INVALID' | 'READ_MISSING' | 'WITHDRAW_FORBIDDEN'
  | 'WRITE_FORBIDDEN' | 'PERMISSIONS_UNKNOWN' | 'RATE_LIMIT' | 'TIMEOUT' | 'NETWORK'
  | 'REGION_OR_IP_DENIED' | 'CLOCK_SKEW' | 'VENUE_UNAVAILABLE' | 'SCHEMA_CHANGED'
  | 'KEYCHAIN_UNAVAILABLE' | 'CANCELED' | 'DUPLICATE_ACCOUNT' | 'LOCAL_STORAGE'
  | 'UNSUPPORTED_ACCOUNT' | 'UNKNOWN';
export interface SafeError { code: ErrorCode; message: string; retryable: boolean; retryAt?: number }
export interface Balance {
  asset: string; net: string; total: string; free?: string; used?: string;
  debt?: string; fetchedAt: number;
}
export interface Position {
  market: string; side: 'long' | 'short'; quantity: string; contracts?: string;
  entryPrice?: string; markPrice?: string; unrealizedPnl?: string;
  liquidationPrice?: string; leverage?: string; marginMode?: string;
}
export interface OpenOrder {
  id: string; market: string; side: string; type: string;
  price?: string; quantity: string; remaining: string; status: string; createdAt?: number;
}
export interface Price { base: string; quote: string; price: string; at: number; source: string }
export interface ExcludedAsset { asset: string; quantity: string; reason: 'missing_price' | 'stale_price' | 'invalid_price' }
export interface Estimate {
  valueUsdt: string | null; excluded: ExcludedAsset[]; pricedAssets: number;
  sources: string[]; at: number;
}
export interface Snapshot {
  accountIdentity?: string;
  connectionId: string; balances: Balance[]; positions: Position[]; orders: OpenOrder[];
  quoteTotals: { currency: string; amount: string }[];
  planValues?: Record<string,string>; estimate: Estimate; fetchedAt: number; partial: boolean; warnings: string[];
}
export interface Settings { appearance: 'system' | 'light' | 'dark' }
export interface View { connections: Connection[]; snapshots: Snapshot[]; settings: Settings }
export interface Draft { id: string; input: ConnectionInput; permission: Permission; snapshot: Snapshot; expiresAt: number }
export interface TradingBridge {
  view(): Promise<View>;
  validate(input: ConnectionInput): Promise<Draft | null>;
  save(draftId: string): Promise<View>;
  cancel(): Promise<void>;
  disconnect(id: string): Promise<View>;
  refresh(id?: string,source?: 'timer'|'manual'): Promise<View>;
  /** DeepSeek 产品不再使用，保留其他客户端兼容性。 */
  appearance(value: Settings['appearance']): Promise<View>;
}
export interface ReadAdapter {
  permissions(signal: AbortSignal): Promise<Permission>;
  snapshot(signal: AbortSignal): Promise<Snapshot>;
  close(): Promise<void>;
}
export interface CredentialStore {
  collect(input: ConnectionInput): Promise<Credential | null>;
  get(connection: Connection): Promise<Credential | undefined>;
  put(connection: Connection, secret: Credential): Promise<void>;
  remove(connection: Connection): Promise<void>;
  stop(): void;
}
