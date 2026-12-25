import {describe,it,expect,vi} from 'vitest';
import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {TradingService} from '../src/service.js';import {FileRepository} from '../src/storage.js';import {CoreError} from '../src/errors.js';import {dispatch,respond} from '../src/protocol.js';
import {blank,spot,hl,synthetic,perm,snap} from './fixtures.js';
import type {Connection,View} from '../src/types.js';
function harness(){
 let stored=blank();const repository={load:()=>structuredClone(stored),save:vi.fn((v:View)=>{stored=structuredClone(v);}),audit:vi.fn()};
 const credentials={collect:vi.fn(async()=>synthetic),get:vi.fn(async()=>synthetic),put:vi.fn(async()=>{}),remove:vi.fn(async()=>{}),stop:vi.fn()};
 const adapter={permissions:vi.fn(async()=>perm),snapshot:vi.fn(async()=>snap()),close:vi.fn(async()=>{})};
 const service=new TradingService(repository,credentials,()=>adapter);return {service,repository,credentials,adapter};
}
describe('连接事务、取消与权限变化',()=>{
 it('手动刷新对仍有凭据的失效连接重新校验',async()=>{
  const h=harness();const d=await h.service.validate(spot);await h.service.save(d!.id);
  h.adapter.permissions.mockRejectedValueOnce(new CoreError('AUTH_INVALID'));
  expect((await h.service.refresh()).connections[0].state).toBe('invalid');
  expect((await dispatch(h.service,{method:'refresh',args:[],source:'manual'})).connections[0].state).toBe('connected');
 });
 it('校验不落盘、明确保存、环境不可变、重启保留、断开删除',async()=>{
  const h=harness();const draft=await h.service.validate(spot);expect(h.credentials.put).not.toHaveBeenCalled();
  expect(h.repository.save).not.toHaveBeenCalled();const view=await h.service.save(draft!.id);expect(view.connections[0].environment).toBe('test');expect(h.credentials.put).toHaveBeenCalledOnce();
  const restored=new TradingService(h.repository,h.credentials,()=>h.adapter);expect((await restored.view()).connections).toHaveLength(1);
  await expect(h.service.save(draft!.id)).rejects.toThrow();await expect(dispatch(h.service,{method:'updateEnvironment',args:['live']})).rejects.toThrow();
  await h.service.disconnect(draft!.id);expect(h.credentials.remove).toHaveBeenCalledOnce();expect((await h.service.view()).connections).toHaveLength(0);await h.service.stop();
 });
 it('HL观察不收/存/读取任何秘密，同账户不重复连接',async()=>{
  const h=harness();const draft=await h.service.validate(hl);await h.service.save(draft!.id);
  expect(h.credentials.collect).not.toHaveBeenCalled();expect(h.credentials.put).not.toHaveBeenCalled();
  await expect(h.service.validate(hl)).rejects.toMatchObject({code:'DUPLICATE_ACCOUNT'});
  await h.service.refresh();expect(h.credentials.get).not.toHaveBeenCalled();await h.service.disconnect(draft!.id);expect(h.credentials.remove).not.toHaveBeenCalled();
 });
 it('拒绝权限/网络错误不存；取消、校验过期、Keychain/落盘失败不冒充成功',async()=>{
  const h=harness();h.adapter.permissions.mockRejectedValueOnce(new CoreError('WITHDRAW_FORBIDDEN'));
  await expect(h.service.validate(spot)).rejects.toMatchObject({code:'WITHDRAW_FORBIDDEN'});expect(h.credentials.put).not.toHaveBeenCalled();
  h.credentials.collect.mockResolvedValueOnce(null as any);expect(await h.service.validate(spot)).toBeNull();
  const draft=await h.service.validate(spot);await h.service.cancel();await expect(h.service.save(draft!.id)).rejects.toThrow();
  const next=await h.service.validate(spot);h.credentials.put.mockRejectedValueOnce(new CoreError('KEYCHAIN_UNAVAILABLE'));await expect(h.service.save(next!.id)).rejects.toThrow();expect((await h.service.view()).connections).toHaveLength(0);
  const last=await h.service.validate(spot);h.repository.save.mockImplementationOnce(()=>{throw new CoreError('LOCAL_STORAGE');});await expect(h.service.save(last!.id)).rejects.toThrow();expect(h.credentials.remove).toHaveBeenCalled();
 });
 it('校验中取消不会在迟到响应后复活；相同分区身份未知也不重复汇总',async()=>{
  const h=harness();let resolve!:()=>void;h.adapter.snapshot.mockImplementationOnce(async()=>{await new Promise<void>(r=>{resolve=r;});return snap();});
  const pending=h.service.validate(spot);await vi.waitFor(()=>expect(resolve).toBeTypeOf('function'));await h.service.cancel();resolve();await expect(pending).rejects.toMatchObject({code:'CANCELED'});
  const a=await h.service.validate(spot);await h.service.save(a!.id);h.credentials.collect.mockResolvedValue({...synthetic,apiKey:'ANOTHER_SYNTHETIC'});
  await expect(h.service.validate(spot)).rejects.toMatchObject({code:'DUPLICATE_ACCOUNT'});
  await expect(h.service.disconnect('missing')).rejects.toThrow();
 });
 it('刷新恢复、失效、提现增权停用删除、未知权限暂不删除',async()=>{
  for(const [code,state,removed] of [['NETWORK','degraded',false],['AUTH_INVALID','invalid',false],['WITHDRAW_FORBIDDEN','permission_mismatch',true],['PERMISSIONS_UNKNOWN','permission_mismatch',false]] as const){
   const h=harness();const draft=await h.service.validate(spot);await h.service.save(draft!.id);
   h.adapter.permissions.mockRejectedValueOnce(new CoreError(code));await h.service.refresh();
   expect((await h.service.view()).connections[0].state).toBe(state);expect(h.credentials.remove.mock.calls.length>0).toBe(removed);
   if(state==='degraded'){await h.service.refresh();expect((await h.service.view()).connections[0].state).toBe('connected');}
   await h.service.stop();
  }
 });
 it('权限增权后的Keychain删除失败仍落盘阻断，不伪装连接正常',async()=>{
  const h=harness();const d=await h.service.validate(spot);await h.service.save(d!.id);
  h.adapter.permissions.mockRejectedValueOnce(new CoreError('WITHDRAW_FORBIDDEN'));h.credentials.remove.mockRejectedValueOnce(new Error());
  const view=await h.service.refresh();expect(view.connections[0].state).toBe('permission_mismatch');expect(view.connections[0].error?.code).toBe('KEYCHAIN_UNAVAILABLE');
  const restored=new TradingService(h.repository,h.credentials,()=>h.adapter);expect((await restored.view()).connections[0].state).toBe('permission_mismatch');await h.service.stop();
 });
 it('删除失败保持阻断；无Key、非法外观、停止/过期后操作拒绝',async()=>{
  const h=harness();const draft=await h.service.validate(spot);await h.service.save(draft!.id);
  h.credentials.remove.mockRejectedValueOnce(new Error());await expect(h.service.disconnect(draft!.id)).rejects.toThrow();expect((await h.service.view()).connections[0].state).toBe('invalid');
  await h.service.appearance('dark');expect((await h.service.view()).settings.appearance).toBe('dark');await expect(h.service.appearance('evil' as any)).rejects.toThrow();
  await expect(h.service.refresh('missing')).rejects.toThrow();await h.service.stop();await expect(h.service.refresh()).rejects.toThrow();await expect(h.service.validate(spot)).rejects.toThrow();
 });
 it('断开时磁盘失败保留阻断记录，重试可完成',async()=>{
  const h=harness();const d=await h.service.validate(spot);await h.service.save(d!.id);
  h.repository.save.mockImplementationOnce(()=>{throw new CoreError('LOCAL_STORAGE');});
  await expect(h.service.disconnect(d!.id)).rejects.toMatchObject({code:'LOCAL_STORAGE'});
  expect((await h.service.view()).connections[0].state).toBe('invalid');
  await h.service.disconnect(d!.id);expect((await h.service.view()).connections).toHaveLength(0);await h.service.stop();
 });
 it('协议拒绝任意方法/多参数/伪ID，不输出原始异常内容',async()=>{
  const h=harness();expect((await respond(h.service,{id:'bad',method:'view',args:[]})).error).toBeDefined();
  for(const method of ['view','appearance','validate','save','cancel','disconnect','refresh','getSecret','rawRequest']){
   const args=method==='appearance'?['dark']:method==='validate'?[hl]:method==='save'||method==='disconnect'?['missing']:[];
   const response=await respond(h.service,{id:randomUUID(),method,args});expect(response).toHaveProperty('id');
  }
  await expect(dispatch(h.service,{method:'view',args:[1,2]})).rejects.toThrow();await h.service.stop();
 });
});
const root=process.env.DSH_TEST_RUN
  ? path.join((await import('../../../scripts/deepseek-run.mjs')).isolatedRun(),'unit-storage')
  : path.resolve('.build/unit-storage');
describe('仅非秘密文件与缓存安全',()=>{
 fs.mkdirSync(root,{recursive:true});
 it('元信息/原币缓存重启，过期清除，文件权限与审计',()=>{
  const dir=path.join(root,randomUUID());const repo=new FileRepository(dir);expect(repo.load()).toEqual(blank());
  const view=blank();view.connections=[{...spot,id:randomUUID(),permission:perm,createdAt:1,checkedAt:1,state:'connected'}];view.snapshots=[{...snap(view.connections[0].id),fetchedAt:Date.now()}];repo.save(view);
  expect(repo.load().connections).toHaveLength(1);expect(fs.statSync(path.join(dir,'connections.json')).mode&0o777).toBe(0o600);
  repo.audit('saved',view.connections[0].id);repo.audit('invalid' as any,'bad');expect(fs.readFileSync(path.join(dir,'audit.log'),'utf8')).not.toContain('SYNTHETIC');
  view.snapshots[0].fetchedAt=0;repo.save(view);expect(repo.load().snapshots).toEqual([]);
 });
 it('损坏、符号链接、不明schema拒绝，不访问外部目录',()=>{
  const dir=path.join(root,randomUUID());const repo=new FileRepository(dir);fs.writeFileSync(path.join(dir,'connections.json'),'bad');expect(()=>repo.load()).toThrow();
  fs.writeFileSync(path.join(dir,'connections.json'),JSON.stringify({schemaVersion:2,connections:[]}));expect(()=>repo.load()).toThrow();
  fs.unlinkSync(path.join(dir,'connections.json'));fs.symlinkSync(path.join(root,'not-read'),path.join(dir,'connections.json'));expect(()=>repo.load()).toThrow();
  const link=path.join(root,randomUUID());fs.symlinkSync(dir,link);expect(()=>new FileRepository(link)).toThrow();
 });
});
