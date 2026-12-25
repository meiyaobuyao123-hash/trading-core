// 仅编译进测试专用Broker，发行包files清单不包含此文件。
import {createInterface} from 'node:readline';
import {TradingService} from '../src/service.js';import {FileRepository} from '../src/storage.js';import {NativeCredentials} from '../src/native.js';import {Adapter} from '../src/adapters.js';import {Network,Limiter} from '../src/network.js';import {respond} from '../src/protocol.js';import {fixture,synthetic,restrictions} from './fixtures.js';
import {CoreError} from '../src/errors.js';
import type {Connection,ConnectionInput,Credential} from '../src/types.js';
import path from 'node:path';
const [data,bundle]=process.argv.slice(2);

// 打包后import.meta位于.build；由构建脚本替换为测试辅助程序的绝对路径。
const helper=process.env.M1_TEST_HELPER??'__TEST_HELPER__';
const collect=new NativeCredentials(helper,bundle);
const memory=new Map<string,Credential>();const failedDelete=new Set<string>();
const credentials={collect:async(i:ConnectionInput)=>{const value=await collect.collect(i);return value?{...value,apiKey:'SYNTHETIC_'+Buffer.from(i.alias).toString('hex')}:null;},get:async(c:Connection)=>memory.get(c.id),put:async(c:Connection,v:Credential)=>{memory.set(c.id,v);},remove:async(c:Connection)=>{if(c.alias==='断开失败'&&!failedDelete.has(c.id)){failedDelete.add(c.id);throw new CoreError('KEYCHAIN_UNAVAILABLE');}memory.delete(c.id);},stop:()=>collect.stop()};
const factory=(input:ConnectionInput,id:string,secret?:Credential)=>{if(input.alias.startsWith('ERROR:'))throw new CoreError(input.alias.slice(6) as any);const adapter=new Adapter(input,id,secret,new Network(input,(async(url:string,options?:RequestInit)=>{
 if(input.alias==='凭据错误')return Response.json({code:-2014},{status:400});
 const d=url.includes('apiRestrictions')&&input.alias==='提现权限'?{...restrictions,enableWithdrawals:true}:fixture(url,options);return new Response(JSON.stringify(d),{status:200});}) as any,new Limiter()));const original=adapter.snapshot.bind(adapter);adapter.snapshot=async signal=>{const s=await original(signal);if(input.alias==='过期资产'){s.fetchedAt-=400_000;s.partial=true;}if(input.alias==='空资产'){s.balances=[];s.positions=[];s.orders=[];s.estimate={valueUsdt:'0',excluded:[],pricedAt:Date.now()} as any;}return s;};return adapter;};
const service=new TradingService(new FileRepository(path.join(data,'trading')),credentials,factory);
const stop=async()=>{await service.stop();process.exit(0);};process.on('SIGTERM',stop);process.stdin.on('end',stop);
createInterface({input:process.stdin}).on('line',line=>{let req;try{req=JSON.parse(line);}catch{return;}void respond(service,req).then(result=>process.stdout.write(JSON.stringify(result)+'\n'));});
