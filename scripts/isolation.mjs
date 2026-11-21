import {build} from 'esbuild';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {execFileSync,spawnSync} from 'node:child_process';import {randomUUID} from 'node:crypto';
const root=path.resolve('.'),parent=path.dirname(root),dir=path.join(root,'.build/security');fs.mkdirSync(dir,{recursive:true});
const probe=path.join(dir,'keychain-probe'),account='m1-'+randomUUID();
execFileSync('/usr/bin/xcrun',['swiftc','-module-cache-path',path.join(root,'.build/clang'),path.join(root,'packages/core/test/keychain-probe.swift'),'-o',probe]);
await build({entryPoints:[path.join(parent,'claude-client/src/main/permissions.ts')],outfile:path.join(dir,'profile.mjs'),bundle:true,platform:'node',format:'esm'});
const {sandboxProfile}=await import(path.join(dir,'profile.mjs'));
const data=path.join(os.homedir(),'Library/Application Support/com.wenruiwei.tradingagent.claude/m1-validation');
fs.mkdirSync(path.join(data,'workspace'),{recursive:true});
const op=(operation)=>JSON.parse(execFileSync(probe,[operation,account],{encoding:'utf8'}));
let created=false;
try{
 if(!op('create').ok)throw new Error('synthetic Keychain setup failed');created=true;
 if(!op('read').ok)throw new Error('trusted harness could not verify synthetic item');
 const result=spawnSync('/usr/bin/sandbox-exec',['-p',sandboxProfile(data,probe),probe,'read',account],{encoding:'utf8'});
 if(result.status!==0||JSON.parse(result.stdout).ok!==false)throw new Error('Claude OS Keychain isolation failed');
 console.log('Claude OS Security.framework access: DENIED (PASS)');
 const desktop=path.join(parent,'deepseek-agent/desktop');
 const env={...process.env,CARGO_HOME:path.join(desktop,'.build/cargo'),CARGO_TARGET_DIR:path.join(desktop,'target'),CLANG_MODULE_CACHE_PATH:path.join(desktop,'.build/clang'),M1_KEYCHAIN_PROBE:probe,M1_KEYCHAIN_ACCOUNT:account};
 const check=spawnSync('cargo',['test','--manifest-path',path.join(desktop,'src-tauri/Cargo.toml'),'--target','aarch64-apple-darwin','harness_keychain_isolation','--','--ignored'],{cwd:desktop,env,encoding:'utf8'});
 if(check.status!==0){console.log(check.stdout.slice(-1800));console.log(check.stderr.slice(-1800));throw new Error('Harness OS Keychain isolation failed');}
 console.log('Harness OS Security.framework access: DENIED (PASS)');
 fs.writeFileSync(path.join(dir,'results.json'),JSON.stringify({claude:'passed',deepseek:'passed',syntheticOnly:true,at:new Date().toISOString()}));
}finally{if(created&&!op('delete').ok)throw new Error('synthetic Keychain cleanup failed');}
