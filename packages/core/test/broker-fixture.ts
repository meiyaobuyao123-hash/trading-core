// 仅编译进测试专用Broker，发行包files清单不包含此文件。
import {createInterface} from 'node:readline';
import {TradingService} from '../src/service.js';import {FileRepository} from '../src/storage.js';import {NativeCredentials} from '../src/native.js';import {Adapter} from '../src/adapters.js';import {Network,Limiter} from '../src/network.js';import {respond} from '../src/protocol.js';import {fixture,synthetic,restrictions} from './fixtures.js';
import type {Connection,ConnectionInput,Credential} from '../src/types.js';
import path from 'node:path';
const [data,bundle]=process.argv.slice(2);

// 打包后import.meta位于.build；由构建脚本替换为测试辅助程序的绝对路径。
const helper=process.env.M1_TEST_HELPER??'__TEST_HELPER__';
const collect=new NativeCredentials(helper,bundle);
const memory=new Map<string,Credential>();
const credentials={collect:async(i:ConnectionInput)=>{const value=await collect.collect(i);return value?{...value,apiKey:'SYNTHETIC_'+Buffer.from(i.alias).toString('hex')}:null;},get:async(c:Connection)=>memory.get(c.id),put:async(c:Connection,v:Credential)=>{memory.set(c.id,v);},remove:async(c:Connection)=>{memory.delete(c.id);},stop:()=>collect.stop()};
const service=new TradingService(new FileRepository(path.join(data,'trading')),credentials,(input,id,secret)=>new Adapter(input,id,secret,new Network(input,(async(url:string,options?:RequestInit)=>{
 if(input.alias==='凭据错误')return new Response('{}',{status:401});
 if(input.alias==='网络中断')throw new Error('synthetic offline');
 const d=url.includes('apiRestrictions')&&input.alias==='提现权限'?{...restrictions,enableWithdrawals:true}:fixture(url,options);
 return new Response(JSON.stringify(d),{status:200});
}) as any,new Limiter())));
const stop=async()=>{await service.stop();process.exit(0);};process.on('SIGTERM',stop);process.stdin.on('end',stop);
createInterface({input:process.stdin}).on('line',line=>{let req;try{req=JSON.parse(line);}catch{return;}void respond(service,req).then(result=>process.stdout.write(JSON.stringify(result)+'\n'));});
