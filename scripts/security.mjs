// Scan tracked source/history and isolated test data; report paths/rules only, never matched values.
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {execFileSync} from 'node:child_process';import {parse} from 'acorn';import {transformSync} from 'esbuild';
const root=process.cwd(),parent=path.dirname(root),findings=[];let blobs=0,knownRuntimeAuthRecords=0;
const patterns=[['web-auth-url',/http:\/\/127\.0\.0\.1:\d+\/[^\s"']*[?&](?:token|access_token|auth)=[A-Za-z0-9_+\/=-]{16,}/],['key-prefix',/\bsk-(?:ant-)?[A-Za-z0-9_-]{24,}\b/],['private-key',/-----BEGIN (?:EC |RSA |OPENSSH )?PRIVATE KEY-----/],['embedded-credential',/(?:apiKey|api_key|secret|passphrase)\s*[:=]\s*["'][A-Za-z0-9+/_=-]{32,}["']/i]];
const scan=(value,label)=>{for(const [rule,re]of patterns)if(re.test(value)){if(rule==='web-auth-url'&&label.startsWith('com.wenruiwei.tradingagent.deepseek:testdata:')&&(/:logs\/harness-/.test(label)||/:runtime\/launch-/.test(label))){knownRuntimeAuthRecords++;continue;}findings.push({path:label,rule});}};
for(const name of ['.','trading-core','deepseek-agent','claude-client']){
 const repo=name==='.'?parent:path.join(parent,name);const git=args=>execFileSync('git',['-C',repo,...args],{encoding:'utf8',maxBuffer:32e6});
 const objects=git(['rev-list','--objects','--all']).trim().split('\n');const seen=new Set();
 for(const line of objects){const [hash,...parts]=line.split(' ');if(!parts.length||seen.has(hash))continue;seen.add(hash);const file=parts.join(' ');
  const kind=git(['cat-file','-t',hash]).trim();if(kind!=='blob')continue;const size=Number(git(['cat-file','-s',hash]));if(size>5e6){findings.push({path:name+':'+file,rule:'large-history-blob'});continue;}
  const text=git(['cat-file','blob',hash]);if(!text.includes('\0')){scan(text,name+':history:'+file);blobs++;}
 }
 for(const file of git(['diff','--cached','--name-only','--diff-filter=ACMR']).trim().split('\n').filter(Boolean)){const value=git(['show',':'+file]);if(!value.includes('\0'))scan(value,name+':staged:'+file);}
 for(const file of git(['ls-files','--cached','--modified','--others','--exclude-standard']).trim().split('\n')){const full=path.join(repo,file);if(!fs.existsSync(full)||!fs.statSync(full).isFile())continue;if(fs.statSync(full).size>5e6){findings.push({path:name+':'+file,rule:'large-worktree-file'});continue;}scan(fs.readFileSync(full,'utf8'),name+':worktree:'+file);}
}
const forbidden=/^(?:createOrder|createOrders|cancelOrder|cancelOrders|cancelAllOrders|editOrder|withdraw|transfer|setLeverage|setMarginMode|setPositionMode|signL1Action|exchange)$/;
for(const dir of ['packages/core/src','integrations'])for(const file of fs.readdirSync(dir).filter(x=>/\.ts$/.test(x))){const full=path.join(dir,file),source=fs.readFileSync(full,'utf8'),tree=parse(transformSync(source,{loader:'ts',target:'esnext'}).code,{ecmaVersion:'latest',sourceType:'module'});
 const walk=node=>{if(!node||typeof node!=='object')return;if(node.type==='CallExpression'){const e=node.callee;const name=e.type==='MemberExpression'?(e.computed?e.property.value:e.property.name):e.name??'';if(forbidden.test(name))findings.push({path:full,rule:'write-call'});}for(const [key,value]of Object.entries(node))if(key!=='parent'){if(Array.isArray(value))value.forEach(walk);else if(value&&typeof value==='object')walk(value);}};walk(tree);
}
for(const bundle of ['com.wenruiwei.tradingagent.claude','com.wenruiwei.tradingagent.deepseek']){
 for(const testMode of ['m1-validation','diagnostics']){const data=path.join(os.homedir(),'Library/Application Support',bundle,testMode);
 const walk=dir=>{if(!fs.existsSync(dir))return;for(const e of fs.readdirSync(dir,{withFileTypes:true})){if(e.isSymbolicLink())continue;const file=path.join(dir,e.name);if(e.name.includes('credentials'))continue;if(e.isDirectory())walk(file);else if(/\.(json|jsonl|log|yaml)$/.test(e.name)&&fs.statSync(file).size<5e6){const text=fs.readFileSync(file,'utf8');scan(text,bundle+':testdata:'+path.relative(data,file));if(/SYNTHETIC_/.test(text))findings.push({path:bundle+':'+path.relative(data,file),rule:'canary-leak'});}}};walk(data);}
}
const result={historyBlobs:blobs,knownPrivateHarnessRuntimeAuthRecords:knownRuntimeAuthRecords,findings,passed:findings.length===0,at:new Date().toISOString()};fs.mkdirSync('test-artifacts',{recursive:true});fs.writeFileSync('test-artifacts/security.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result));if(findings.length)process.exitCode=1;
