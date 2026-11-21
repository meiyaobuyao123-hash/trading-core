import { spawn, type ChildProcess } from 'node:child_process';
import type { Connection, ConnectionInput, Credential, CredentialStore } from './types.js';
import { CoreError } from './errors.js';
export class NativeCredentials implements CredentialStore {
  private children = new Set<ChildProcess>();
  constructor(private helper: string, private bundle: string) {
    if (!['com.wenruiwei.tradingagent.claude', 'com.wenruiwei.tradingagent.deepseek'].includes(bundle)) throw new CoreError('INVALID_INPUT');
  }
  private async invoke(operation: string, input: ConnectionInput, id = 'draft', credential?: Credential): Promise<any> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.helper, [operation, this.bundle, input.venue + '.' + input.environment + '.' + id],
        { env: { PATH: '/usr/bin:/bin', LANG: 'zh_CN.UTF-8' }, stdio: ['pipe', 'pipe', 'pipe'] });
      this.children.add(child); let output = ''; let settled = false;
      const finish = (code?: number | null) => {
        if (settled) return; settled = true; clearTimeout(timeout); this.children.delete(child);
        try { if (code !== 0) throw new Error(); resolve(JSON.parse(output)); }
        catch { reject(new CoreError('KEYCHAIN_UNAVAILABLE')); } finally { output = ''; }
      };
      const timeout = setTimeout(() => { child.kill('SIGTERM'); finish(1); }, 120_000);
      child.stdout?.on('data', (chunk: Buffer) => { output += chunk.toString(); if (output.length > 20_000) { child.kill('SIGTERM'); finish(1); } });
      child.stderr?.resume(); child.once('error', () => finish(1)); child.once('exit', finish);
      child.stdin?.end(JSON.stringify(credential ?? { venue: input.venue, environment: input.environment, alias: input.alias }));
    });
  }
  async collect(input: ConnectionInput): Promise<Credential | null> {
    const result = await this.invoke('collect', input);
    if (result.canceled) return null;
    const c = result.credential;
    if (!c || typeof c.apiKey !== 'string' || typeof c.secret !== 'string'
      || [c.apiKey, c.secret, ...(input.venue === 'okx' ? [c.passphrase] : [])].some(s => typeof s !== 'string' || !s || s.length > 4096 || /\s/.test(s))) throw new CoreError('INVALID_INPUT');
    return { apiKey: c.apiKey, secret: c.secret, ...(input.venue === 'okx' ? { passphrase: c.passphrase } : {}) };
  }
  async get(c: Connection): Promise<Credential | undefined> { return (await this.invoke('get', c, c.id)).credential; }
  async put(c: Connection, secret: Credential): Promise<void> { await this.invoke('put', c, c.id, secret); }
  async remove(c: Connection): Promise<void> { await this.invoke('delete', c, c.id); }
  stop(): void { for (const c of this.children) c.kill('SIGTERM'); this.children.clear(); }
}
