import path from 'node:path';import os from 'node:os';import fs from 'node:fs';
const root=process.cwd(),binary=path.resolve('../deepseek-agent/desktop/target/aarch64-apple-darwin/debug/bundle/macos/DeepSeek Trading Agent.app/Contents/MacOS/deepseek-harness-desktop');
const data=path.join(os.homedir(),'Library/Application Support/com.wenruiwei.tradingagent.deepseek/m1-validation');

export const config={onPrepare:()=>{fs.mkdirSync(data,{recursive:true});fs.rmSync(path.join(data,'trading'),{recursive:true,force:true});},runner:'local',specs:[path.join(root,'scripts/ui-tauri.spec.mjs')],maxInstances:1,logLevel:'error',framework:'mocha',reporters:['spec'],
 mochaOpts:{timeout:180000},connectionRetryTimeout:30000,connectionRetryCount:0,
 services:[['@wdio/tauri-service',{appBinaryPath:binary,driverProvider:'embedded',appArgs:['--m1-test-broker='+path.join(root,'.build/test-broker.mjs')],captureBackendLogs:false,captureFrontendLogs:false}]],
 capabilities:[{browserName:'tauri','tauri:options':{application:binary}}]};
