import { randomUUID, createHash } from 'node:crypto';
import type { Connection, ConnectionInput, Credential, CredentialStore, Draft, ReadAdapter, Settings, TradingBridge, View } from './types.js';
import { CoreError, safeError } from './errors.js';
import { validateInput } from './permissions.js';
import type { Repository } from './storage.js';
type Factory = (input: ConnectionInput, id: string, secret?: Credential) => ReadAdapter;
type Pending = { view: Draft; credential?: Credential; controller: AbortController; epoch: number };
export class TradingService implements TradingBridge {
  private state: View; private drafts = new Map<string, Pending>(); private epoch = 0;
  private inflight = new Map<string, AbortController>(); private locked = new Set<string>();
  private identities = new Map<string, string>(); private closed = false;
  constructor(private repository: Repository, private credentials: CredentialStore, private factory: Factory) {
    this.state = repository.load();
    for (const c of this.state.connections) {
      const {venue, environment, kind, alias, region, address} = c;
      validateInput({venue, environment, kind, alias, region, address});
    }
  }
  async view(): Promise<View> { return structuredClone(this.state); }
  private persist(): void { this.repository.save(this.state); }
  async validate(raw: ConnectionInput): Promise<Draft | null> {
    if (this.closed) throw new CoreError('CANCELED');
    await this.cancel(); const input = validateInput(raw); const epoch = this.epoch;
    const id = randomUUID(); const controller = new AbortController();
    this.inflight.set(id, controller); let adapter: ReadAdapter | undefined;
    try {
      const secret = input.venue === 'hyperliquid' ? undefined : await this.credentials.collect(input);
      if (secret === null) return null;
      if (epoch !== this.epoch || this.closed) throw new CoreError('CANCELED');
      const identity = createHash('sha256').update([input.venue, input.environment, input.kind, input.region ?? '', input.address ?? secret?.apiKey].join(':')).digest('hex');
      if (this.state.connections.some(c => this.identities.get(c.id) === identity
        || input.venue === 'hyperliquid' && c.venue === input.venue && c.environment === input.environment && c.address === input.address)) throw new CoreError('DUPLICATE_ACCOUNT');
      adapter = this.factory(input, id, secret); const networkSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
      const permission = await adapter.permissions(networkSignal);
      const snapshot = await adapter.snapshot(networkSignal);
      if (this.state.connections.some(c => {
        if (c.venue !== input.venue || c.environment !== input.environment || c.kind !== input.kind) return false;
        const old = this.state.snapshots.find(s => s.connectionId === c.id);
        return !old?.accountIdentity || !snapshot.accountIdentity || old.accountIdentity === snapshot.accountIdentity;
      })) throw new CoreError('DUPLICATE_ACCOUNT');
      if (controller.signal.aborted || epoch !== this.epoch || this.closed) throw new CoreError('CANCELED');
      const view: Draft = { id, input, permission, snapshot, expiresAt: Date.now() + 120_000 };
      this.drafts.set(id, { view, credential: secret, controller, epoch });
      const expiry = setTimeout(() => { this.drafts.delete(id); this.identities.delete(id); }, 120_001); expiry.unref();
      this.identities.set(id, identity); this.repository.audit('validated', id);
      return structuredClone(view);
    } finally { await adapter?.close(); this.inflight.delete(id); }
  }
  async save(id: string): Promise<View> {
    const pending = this.drafts.get(id);
    if (!pending || this.locked.has(id) || pending.epoch !== this.epoch || pending.view.expiresAt < Date.now() || this.closed) throw new CoreError('CANCELED');
    this.locked.add(id); const { input, permission } = pending.view;
    const c: Connection = { ...input, id, state: pending.view.snapshot.partial ? 'degraded' : 'connected',
      permission, checkedAt: permission.checkedAt, createdAt: Date.now() };
    try {
      if (pending.credential) await this.credentials.put(c, pending.credential);
      if (pending.epoch !== this.epoch || pending.controller.signal.aborted || this.closed) {
        if (pending.credential) await this.credentials.remove(c); throw new CoreError('CANCELED');
      }
      this.state.connections.push(c); this.state.snapshots.push(pending.view.snapshot);
      try { this.persist(); }
      catch (e) { this.state.connections = this.state.connections.filter(x => x.id !== id); this.state.snapshots = this.state.snapshots.filter(x => x.connectionId !== id); if (pending.credential) await this.credentials.remove(c); throw e; }
      this.repository.audit('saved', id); return this.view();
    } finally { this.drafts.delete(id); this.locked.delete(id); }
  }
  async cancel(): Promise<void> {
    this.epoch++; for (const pending of this.drafts.values()) pending.controller.abort();
    this.drafts.clear(); for (const [id, controller] of this.inflight) if (!this.state.connections.some(c => c.id === id)) controller.abort();
    this.credentials.stop();
  }
  async disconnect(id: string): Promise<View> {
    const c = this.state.connections.find(c => c.id === id); if (!c) throw new CoreError('INVALID_INPUT');
    if (this.locked.has(id)) throw new CoreError('CANCELED'); this.locked.add(id);
    this.inflight.get(id)?.abort(); c.state = 'invalid';
    const before = structuredClone(this.state);
    let removed = false;
    try {
      if (c.venue !== 'hyperliquid') await this.credentials.remove(c);
      removed = true;
      this.state.connections = this.state.connections.filter(c => c.id !== id);
      this.state.snapshots = this.state.snapshots.filter(s => s.connectionId !== id);
      this.identities.delete(id); this.persist(); this.repository.audit('disconnected', id); return this.view();
    } catch {
      // 删除凭据后若元信息落盘失败，保留阻断记录，允许用户再次断开。
      this.state = before;
      const saved = this.state.connections.find(x => x.id === id)!;
      const error = new CoreError(removed ? 'LOCAL_STORAGE' : 'KEYCHAIN_UNAVAILABLE');
      saved.error = safeError(error);
      try { this.persist(); } catch {}
      throw error;
    }
    finally { this.locked.delete(id); }
  }
  async refresh(id?: string, source:'manual'|'timer'='manual'): Promise<View> {
    if (this.closed) throw new CoreError('CANCELED');
    if (id && !this.state.connections.some(c => c.id === id)) throw new CoreError('INVALID_INPUT');
    for (const c of this.state.connections.filter(c => !id || c.id === id)) {
      if (this.inflight.has(c.id) || this.locked.has(c.id) || (source==='timer' && (['invalid', 'permission_mismatch'].includes(c.state)
        || c.error?.retryAt && c.error.retryAt > Date.now()))) continue;
      const controller = new AbortController(); this.inflight.set(c.id, controller); let adapter: ReadAdapter | undefined;
      try {
        const secret = c.venue === 'hyperliquid' ? undefined : await this.credentials.get(c);
        if (c.venue !== 'hyperliquid' && !secret) throw new CoreError('AUTH_INVALID');
        adapter = this.factory(c, c.id, secret);
        // 每次手动/定时刷新均复核，保守于5分钟TTL；test只返回明确未校验标签。
        c.permission = await adapter.permissions(controller.signal); c.checkedAt = c.permission.checkedAt;
        const snapshot = await adapter.snapshot(controller.signal);
        if (controller.signal.aborted || this.closed || !this.state.connections.includes(c)) continue;
        this.state.snapshots = [...this.state.snapshots.filter(s => s.connectionId !== c.id), snapshot];
        c.state = snapshot.partial ? 'degraded' : 'connected'; delete c.error;
        this.repository.audit('refreshed', c.id);
      } catch (error) {
        if (controller.signal.aborted || this.closed || !this.state.connections.includes(c)) continue;
        c.error = safeError(error);
        if (['WITHDRAW_FORBIDDEN', 'WRITE_FORBIDDEN', 'PERMISSIONS_UNKNOWN', 'READ_MISSING'].includes(c.error.code)) {
          c.state = 'permission_mismatch';
          if (['WITHDRAW_FORBIDDEN', 'WRITE_FORBIDDEN'].includes(c.error.code)) {
            try { await this.credentials.remove(c); }
            catch { c.error = safeError(new CoreError('KEYCHAIN_UNAVAILABLE')); }
          }
          this.repository.audit('blocked', c.id);
        } else c.state = c.error.code === 'AUTH_INVALID' ? 'invalid' : 'degraded';
      } finally { await adapter?.close(); this.inflight.delete(c.id); }
    }
    this.persist(); return this.view();
  }
  async appearance(value: Settings['appearance']): Promise<View> {
    if (!['system', 'light', 'dark'].includes(value)) throw new CoreError('INVALID_INPUT');
    this.state.settings.appearance = value; this.persist(); return this.view();
  }
  async stop(): Promise<void> {
    this.closed = true; await this.cancel(); for (const c of this.inflight.values()) c.abort();
    this.inflight.clear(); this.credentials.stop();
  }
}
