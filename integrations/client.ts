import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { TradingBridge, ConnectionInput, View, Draft, Settings } from '../packages/core/src/types.js';
export class BrokerClient implements TradingBridge {
  private child: ChildProcessWithoutNullStreams;
  private pending = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  constructor(executable: string, broker: string, data: string, bundle: string, helper: string) {
    this.child = spawn(executable, [broker, data, bundle, helper], { env: { PATH: '/usr/bin:/bin', LANG: 'zh_CN.UTF-8', TMPDIR: path.join(data, 'tmp'),
      ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) }, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let buffer = '';
    this.child.stdout.on('data', chunk => {
      buffer += chunk.toString(); if (buffer.length > 16_000_000) { this.child.kill(); return; }
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
        let response: any; try { response = JSON.parse(line); } catch { continue; }
        const pending = this.pending.get(response.id); if (!pending) continue;
        clearTimeout(pending.timer); this.pending.delete(response.id);
        if (response.error) pending.reject(new Error(response.error.message)); else pending.resolve(response.result);
      }
    });
    this.child.stderr.resume();
    const fail = () => { for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('连接服务已停止，请重启客户端。')); } this.pending.clear(); };
    this.child.on('exit', fail); this.child.on('error', fail);
    this.child.stdin.on('error', fail);
  }
  request(method: string, args: unknown[]): Promise<any> {
    if (this.child.exitCode !== null || this.child.stdin.destroyed) return Promise.reject(new Error('连接服务已停止，请重启客户端。'));
    return new Promise((resolve, reject) => {
      const id = randomUUID(); const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('操作超时，请重试。')); }, 150_000);
      this.pending.set(id, { resolve, reject, timer }); this.child.stdin.write(JSON.stringify({ id, method, args }) + '\n');
    });
  }
  view(): Promise<View> { return this.request('view', []); }
  validate(input: ConnectionInput): Promise<Draft | null> { return this.request('validate', [input]); }
  save(id: string): Promise<View> { return this.request('save', [id]); }
  cancel(): Promise<void> { return this.request('cancel', []); }
  disconnect(id: string): Promise<View> { return this.request('disconnect', [id]); }
  refresh(id?: string): Promise<View> { return this.request('refresh', id ? [id] : []); }
  appearance(value: Settings['appearance']): Promise<View> { return this.request('appearance', [value]); }
  async stop(): Promise<void> {
    this.child.stdin.end();
    await new Promise<void>(resolve => {
      if (this.child.exitCode !== null) return resolve();
      const timer = setTimeout(() => {
        if (this.child.pid) { try { process.kill(-this.child.pid, 'SIGTERM'); } catch {} }
        const final = setTimeout(() => {
          if (this.child.pid) { try { process.kill(-this.child.pid, 'SIGKILL'); } catch {} }
          resolve();
        }, 1500);
        this.child.once('exit', () => { clearTimeout(final); resolve(); });
      }, 3000);
      this.child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    // Broker若先崩溃，原生安全输入面板仍可能属于它的进程组。
    const group = this.child.pid;
    const alive = () => { if (!group) return false; try { process.kill(-group, 0); return true; } catch { return false; } };
    if (alive()) { try { process.kill(-group!, 'SIGTERM'); } catch {} }
    const deadline = Date.now() + 1500;
    while (alive() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
    if (alive()) { try { process.kill(-group!, 'SIGKILL'); } catch {} }
  }
}
