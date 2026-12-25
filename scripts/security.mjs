// Scan tracked source/history and isolated test data; report paths/rules only, never matched values.
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {execFileSync} from 'node:child_process';import {parse} from 'acorn';import {transformSync} from 'esbuild';
import {isolatedRun,testID} from './deepseek-run.mjs';
const onlyDeepSeek=process.argv.includes('--deepseek-only');
const root=process.cwd(),parent=path.dirname(root),findings=[];let blobs=0,knownRuntimeAuthRecords=0;
const patterns=[['web-auth-url',/http:\/\/127\.0\.0\.1:\d+\/[^\s"']*[?&](?:token|access_token|auth)=[A-Za-z0-9_+\/=-]{16,}/],['key-prefix',/\bsk-(?:ant-)?[A-Za-z0-9_-]{24,}\b/],['private-key',/-----BEGIN (?:EC |RSA |OPENSSH )?PRIVATE KEY-----/],['embedded-credential',/(?:apiKey|api_key|secret|passphrase)\s*[:=]\s*["'][A-Za-z0-9+/_=-]{32,}["']/i]];
const scan=(value,label,loginFile=false)=>{
 for(const [rule,re] of patterns)if(re.test(value)){
  if(rule==='web-auth-url' && loginFile){knownRuntimeAuthRecords++;continue;}
  findings.push({path:label,rule});
 }
};
for(const name of ['.','trading-core','deepseek-agent','claude-client']){
 if(onlyDeepSeek && name==='claude-client')continue;
 const repo=name==='.'?parent:path.join(parent,name);const git=args=>execFileSync('git',['-C',repo,...args],{encoding:'utf8',maxBuffer:32e6});
 const objects=new Map();
 for(const line of git(['rev-list','--objects','--all']).trim().split('\n')){
   const space=line.indexOf(' ');if(space<0)continue;
   const hash=line.slice(0,space);if(!objects.has(hash))objects.set(hash,line.slice(space+1));
 }
 // Read git blobs in bounded batches without decoding binary data as file names.
 function batch(args,ids){
   return execFileSync('git',['-C',repo,'cat-file',...args],{input:ids.join('\n')+'\n',maxBuffer:64e6});
 }
 const ids=[...objects.keys()];
 const metadata=batch(['--batch-check'],ids).toString().trim().split('\n');
 if(metadata.length!==ids.length)throw Error('history truncated');
 const queue=[];
 for(const [i,line] of metadata.entries()){
   const [id,type,n]=line.split(' ');
   if(ids[i]!==id||!n)throw Error('history lookup');
   if(type!=='blob')continue;
   if(Number(n)>5e6)findings.push({path:name+':'+objects.get(id),rule:'large-history-blob'});
   else queue.push(id);
 }
 for(let i=0;i<queue.length;i+=10){
   const group=queue.slice(i,i+10),raw=batch(['--batch'],group);
   let pos=0;
   for(const id of group){
     const end=raw.indexOf(10,pos),[hash,kind,n]=raw.toString('ascii',pos,end).split(' ');
     if(hash!==id||kind!=='blob'||raw[end+1+Number(n)]!==10)throw Error('invalid git batch');
     const value=raw.subarray(end+1,end+1+Number(n));pos=end+2+Number(n);
     if(!value.includes(0)){scan(value.toString(),name+':history:'+objects.get(id));blobs++;}
   }
   if(pos!==raw.length)throw Error('incomplete scan');
 }
 for(const file of git(['diff','--cached','--name-only','--diff-filter=ACMR','-z']).split('\0').filter(Boolean)){const value=git(['show',':'+file]);if(!value.includes('\0'))scan(value,name+':staged:'+file);}
 for(const file of git(['ls-files','--cached','--modified','--others','--exclude-standard','-z']).split('\0').filter(Boolean)){const full=path.join(repo,file);if(!fs.existsSync(full)||!fs.statSync(full).isFile())continue;if(fs.statSync(full).size>5e6){findings.push({path:name+':'+file,rule:'large-worktree-file'});continue;}scan(fs.readFileSync(full,'utf8'),name+':worktree:'+file);}
}
const forbidden=/^(?:createOrder|createOrders|cancelOrder|cancelOrders|cancelAllOrders|editOrder|withdraw|transfer|setLeverage|setMarginMode|setPositionMode|signL1Action|exchange)$/;
for(const dir of ['packages/core/src','integrations'])for(const file of fs.readdirSync(dir,{recursive:true}).filter(x=>/\.ts$/.test(x))){const full=path.join(dir,file),source=fs.readFileSync(full,'utf8'),tree=parse(transformSync(source,{loader:'ts',target:'esnext'}).code,{ecmaVersion:'latest',sourceType:'module'});
 const walk=node=>{if(!node||typeof node!=='object')return;if(node.type==='CallExpression'){const e=node.callee;const name=e.type==='MemberExpression'?(e.computed?e.property.value:e.property.name):e.name??'';if(forbidden.test(name))findings.push({path:full,rule:'write-call'});}for(const [key,value]of Object.entries(node))if(key!=='parent'){if(Array.isArray(value))value.forEach(walk);else if(value&&typeof value==='object')walk(value);}};walk(tree);
}
const runs=[isolatedRun(false,true),isolatedRun(true,true)];
if(runs[0]===runs[1])throw Error('需要两个不同的测试目录');
const filesScanned=[0,0];
for(const [index,data] of runs.entries()){
 const walk=dir=>{
  for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
   const file=path.join(dir,entry.name);
   if(entry.isSymbolicLink())continue;
   if(entry.isDirectory()){walk(file);continue;}
   if(!entry.isFile())continue;
   const rel=path.relative(data,file);
   const label=testID+':testdata:'+index+':'+rel;
   // Only the exact launcher files produced by this suite may carry a local URL.
   const loginFile=index===0
    ? /^network-boundary\/packaged\/runtime\/launch-[a-f0-9]{32}\.json$/.test(rel)
    : /^(?:logs\/harness-\d+-\d+\.log|runtime\/launch-\d+-\d+\.json)$/.test(rel);
   const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
   try{
    if(fs.fstatSync(fd).nlink!==1)throw Error('拒绝测试根内硬链接');
    const text=fs.readFileSync(fd,'utf8');
    scan(text,label,loginFile);
    if(/SYNTHETIC_/.test(text))findings.push({path:label,rule:'canary-leak'});
    filesScanned[index]++;
   }finally{fs.closeSync(fd);}
  }
 };
 walk(data);
}
if(!onlyDeepSeek){
 const bundle='com.wenruiwei.tradingagent.claude';
 const dirs=['m1-validation','diagnostics'].map(testMode=>path.join(os.homedir(),'Library/Application Support',bundle,testMode));
 for(const data of dirs){
 const walk=dir=>{if(!fs.existsSync(dir))return;for(const e of fs.readdirSync(dir,{withFileTypes:true})){if(e.isSymbolicLink())continue;const file=path.join(dir,e.name);if(e.name.includes('credentials'))continue;if(e.isDirectory())walk(file);else if(/\.(json|jsonl|log|yaml)$/.test(e.name)&&fs.statSync(file).size<5e6){const text=fs.readFileSync(file,'utf8');scan(text,bundle+':testdata:'+path.relative(data,file));if(/SYNTHETIC_/.test(text))findings.push({path:bundle+':'+path.relative(data,file),rule:'canary-leak'});}}};walk(data);}
}
const result={filesScanned,historyBlobs:blobs,knownPrivateHarnessRuntimeAuthRecords:knownRuntimeAuthRecords,findings,passed:findings.length===0,at:new Date().toISOString()};if(!onlyDeepSeek){fs.mkdirSync('test-artifacts',{recursive:true});fs.writeFileSync('test-artifacts/security.json',JSON.stringify(result,null,2));}console.log(JSON.stringify(result));if(findings.length)process.exitCode=1;
