// Build input only. No npm install, no package scripts, no vendor SDK at runtime.
import {mkdirSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {resolve} from 'node:path';
import {createRequire} from 'node:module';
const base=resolve('.build/readonly');mkdirSync(base,{recursive:true});
const sha=(b)=>createHash('sha256').update(b).digest('hex');
const save=(path,b)=>writeFileSync(resolve(base,path),b);
function extract(name,version,digest){
 const dir=resolve(base,name+'-'+version+'.tgz');
 if(!existsSync(dir)){
   if(!process.argv.includes('--prepare-protocols'))throw Error('请先运行 node scripts/protocols.mjs --prepare-protocols');
   const b=execFileSync('/usr/bin/curl',['-q','--fail','--noproxy','*','--max-time','60','-sS','https://registry.npmjs.org/'+name+'/-/'+name+'-'+version+'.tgz'],{maxBuffer:8000000});
   if(sha(b)!==digest)throw Error('协议包指纹不匹配');
   writeFileSync(dir,b,{flag:'wx'});
 }
 if(sha(readFileSync(dir))!==digest)throw Error('协议包指纹不匹配');
 return path=>execFileSync('/usr/bin/tar',['-xOf',dir,'package/'+path],{maxBuffer:3000000});
}
const ft=extract('futu-api','10.14.7408','55096e7e2a6df9f440782bdd14f74b8704e719e66d7c86d4f6d0bbcc916dd274');
const pb=extract('protobufjs','8.8.1','1e32c0bc7535f2d5e82b56e59b40be340d08a1eeb751db6cb8b8f8db9e5b345a');
const lng=extract('long','5.3.2','68033e466773df7d52c9e59341bb729d83716cd920c56460395724456d646b26');
save('pb.cjs',pb('dist/protobuf.js'));save('light.cjs',pb('dist/light/protobuf.js'));save('long.cjs',lng('umd/index.js'));
const protobuf=createRequire(import.meta.url)(resolve(base,'pb.cjs')),root=new protobuf.Root();
const names='Common Qot_Common Trd_Common InitConnect GetGlobalState Notify KeepAlive Trd_GetAccList Trd_GetFunds Trd_GetPositionList Trd_GetOrderList Qot_RequestHistoryKL Qot_RequestHistoryKLQuota Qot_GetStaticInfo Qot_GetSecuritySnapshot Qot_RequestTradeDate Qot_GetMarketState Qot_GetSearchQuote'.split(' ');
for(const m of names)protobuf.parse(ft('proto/'+m+'.proto').toString(),root,{keepCase:true});
root.resolveAll();
const data=JSON.stringify(root.toJSON());
if(sha(data)!=='3a96ef8ac9eef6e6c0618e21012c0d57092b4949c22728aa158325226ec2a5f8')throw Error('只读协议清单发生变化');
save('readonly.json',data);
save('codec.cjs',"const pb=require('./light.cjs'); pb.util.Long=require('./long.cjs'); pb.configure(); module.exports=pb.Root.fromJSON(require('./readonly.json'));");
save('codec.d.cts','declare const root:{lookupType(name:string):any}; export = root;');
save('NOTICE.txt','futu-api 10.14.7408 · ISC · Futu OpenAPI\nPermission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies. The software is provided as is without warranty.\n'+pb('LICENSE')+'\n'+lng('LICENSE'));

// The read-only client's root remains immutable. This separate dictionary must never be imported there.
const orders=new protobuf.Root()
for(const name of ['Common','Qot_Common','Trd_Common','InitConnect','KeepAlive','GetGlobalState','Trd_GetAccList','Trd_GetFunds','Trd_GetPositionList','Trd_GetOrderList','Trd_PlaceOrder','Trd_ModifyOrder']){
 protobuf.parse(ft('proto/'+name+'.proto').toString(),orders,{keepCase:true})
}
orders.resolveAll()
const orderData=JSON.stringify(orders.toJSON())
if(sha(orderData)!=='bc82df65f7f6b360e949de5b0241a2fa8076f87164d950e19f82053eb272bf3b')throw Error('交易协议清单发生变化')
save('order.json',orderData)
save('order.cjs',"const pb=require('./light.cjs'); pb.util.Long=require('./long.cjs'); pb.configure(); module.exports=pb.Root.fromJSON(require('./order.json'));")
save('order.d.cts','declare const root:{lookupType(name:string):any}; export = root;')
