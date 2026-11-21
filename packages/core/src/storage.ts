import fs from 'node:fs';
import path from 'node:path';
import type { Connection, Settings, Snapshot, View } from './types.js';
import { CoreError } from './errors.js';
export interface Repository {
  load(): View;
  save(view: View): void;
  audit(event: 'validated' | 'saved' | 'disconnected' | 'refreshed' | 'blocked', id: string): void;
}
export class FileRepository implements Repository {
  constructor(private directory: string) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (fs.lstatSync(directory).isSymbolicLink()) throw new CoreError('LOCAL_STORAGE');
    fs.chmodSync(directory, 0o700);
  }
  private read(name: string): any {
    try {
      const file = path.join(this.directory, name); const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 12_000_000) throw new CoreError('LOCAL_STORAGE');
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw new CoreError('LOCAL_STORAGE'); }
  }
  load(): View {
    const metadata = this.read('connections.json'); const cache = this.read('cache.json');
    const settings: Settings = ['system', 'light', 'dark'].includes(metadata?.settings?.appearance) ? metadata.settings : { appearance: 'system' };
    if (metadata && (!Array.isArray(metadata.connections) || metadata.schemaVersion !== 1)) throw new CoreError('LOCAL_STORAGE');
    const connections: Connection[] = metadata?.connections ?? [];
    if (cache && !Array.isArray(cache.snapshots)) throw new CoreError('LOCAL_STORAGE');
    const snapshots: Snapshot[] = (metadata?.snapshots ?? cache?.snapshots ?? []).filter((s: Snapshot) => Date.now() - s.fetchedAt < 86_400_000 && connections.some(c => c.id === s.connectionId));
    return { connections, snapshots, settings };
  }
  save(view: View): void {
    // 显式选取非秘密字段，不序列化调用者或第三方对象。
    const connections = view.connections.map(c => ({ id: c.id, venue: c.venue, environment: c.environment,
      kind: c.kind, alias: c.alias, region: c.region, address: c.address, state: c.state,
      createdAt: c.createdAt, checkedAt: c.checkedAt, permission: c.permission, error: c.error }));
    const write = (name: string, object: unknown) => {
      const file = path.join(this.directory, name); const temp = file + '.tmp';
      const descriptor = fs.openSync(temp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW, 0o600);
      try { fs.writeFileSync(descriptor, JSON.stringify(object)); fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
      fs.renameSync(temp, file);
    };
    try {
      // 一个原子rename同时提交元信息和资产缓存，避免两文件跨事务失败。
      write('connections.json', { schemaVersion: 1, connections, settings: { appearance: view.settings.appearance }, snapshots: view.snapshots });
    } catch { throw new CoreError('LOCAL_STORAGE'); }
  }
  audit(event: Parameters<Repository['audit']>[0], id: string): void {
    if (!['validated', 'saved', 'disconnected', 'refreshed', 'blocked'].includes(event) || !/^[a-f0-9-]{36}$/.test(id)) return;
    const file = path.join(this.directory, 'audit.log');
    if (fs.existsSync(file)) {
      const stat = fs.lstatSync(file); if (stat.isSymbolicLink()) throw new CoreError('LOCAL_STORAGE');
      if (stat.size > 512_000 || Date.now() - stat.birthtimeMs > 7 * 86_400_000) fs.unlinkSync(file);
    }
    const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, 0o600);
    try { fs.writeSync(fd, JSON.stringify({ at: Date.now(), event, id }) + '\n'); } finally { fs.closeSync(fd); }
  }
}
