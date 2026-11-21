import {it,expect,vi,afterEach} from 'vitest';
import {EventEmitter} from 'node:events';
import {spot,okx,synthetic,perm} from './fixtures.js';
const mocks=vi.hoisted(()=>({spawn:vi.fn()}));
vi.mock('node:child_process',()=>({spawn:mocks.spawn}));
import {NativeCredentials} from '../src/native.js';
function setup(result:unknown,code=0,behavior='normal'){
 const child:any=new EventEmitter();child.stdout=new EventEmitter();child.stderr={resume:vi.fn()};
 child.kill=vi.fn(()=>{child.emit('exit',1);return true;});
 child.stdin={end:vi.fn(()=>{queueMicrotask(()=>{if(behavior==='hang')return;if(behavior==='error'){child.emit('error',new Error());return;}child.stdout.emit('data',Buffer.from(behavior==='large'?'x'.repeat(20001):behavior==='bad'?'not json':JSON.stringify(result)));child.emit('exit',code);});})};
 mocks.spawn.mockReturnValue(child);return child;
}
afterEach(()=>{vi.useRealTimers();mocks.spawn.mockReset();});
it('原生凭据只通过匿名管道，bundle与环境隔离，取消不存',async()=>{
 expect(()=>new NativeCredentials('/synthetic','other.app')).toThrow();
 const c=new NativeCredentials('/synthetic','com.wenruiwei.tradingagent.claude');
 let child=setup({credential:synthetic});expect(await c.collect(okx)).toEqual(synthetic);
 expect(mocks.spawn.mock.calls[0][1]).toEqual(['collect','com.wenruiwei.tradingagent.claude','okx.test.draft']);
 expect(JSON.stringify(mocks.spawn.mock.calls[0][1])).not.toContain(synthetic.secret);
 setup({canceled:true});expect(await c.collect(spot)).toBeNull();
 const connection:any={...spot,id:'synthetic',permission:perm};
 setup({credential:synthetic});expect(await c.get(connection)).toEqual(synthetic);
 setup({ok:true});await c.put(connection,synthetic);setup({ok:true});await c.remove(connection);
 setup({});expect(await c.get(connection)).toBeUndefined();
 for(const result of [{},{credential:{apiKey:'',secret:'x'}},{credential:{apiKey:'synthetic',secret:'contains space'}}]){setup(result);await expect(c.collect(spot)).rejects.toMatchObject({code:'INVALID_INPUT'});}
 c.stop();
});
it('超时、输出异常、spawn失败和停止都安全失败，不返回输出',async()=>{
 const c=new NativeCredentials('/synthetic','com.wenruiwei.tradingagent.deepseek');
 for(const behavior of ['bad','large','error']){setup({},0,behavior);await expect(c.collect(spot)).rejects.toMatchObject({code:'KEYCHAIN_UNAVAILABLE'});}
 setup({},1);await expect(c.collect(spot)).rejects.toThrow();
 vi.useFakeTimers();setup({},0,'hang');const pending=c.collect(spot);const assertion=expect(pending).rejects.toThrow();await vi.advanceTimersByTimeAsync(120001);await assertion;
 setup({},0,'hang');const stopped=c.collect(spot);c.stop();await expect(stopped).rejects.toThrow();
});
