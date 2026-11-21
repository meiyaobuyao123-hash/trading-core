import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {createRequire} from 'node:module';import {runFlows} from './ui-flows.mjs';import {regression} from './claude-regression.mjs';
const require=createRequire(import.meta.url),pw=createRequire(require.resolve('@playwright/test/package.json'))('playwright');
const root=process.cwd(),client=path.resolve('../claude-client'),folder=path.join(root,'test-artifacts/screenshots');fs.mkdirSync(folder,{recursive:true});
const data=path.join(os.homedir(),'Library/Application Support/com.wenruiwei.tradingagent.claude/m1-validation');
fs.mkdirSync(path.join(data,'tmp'),{recursive:true});fs.rmSync(path.join(data,'trading'),{recursive:true,force:true});
const before=fs.existsSync(path.join(os.homedir(),'.claude'))?fs.statSync(path.join(os.homedir(),'.claude')).mtimeMs:null;
let app;
try{
 app=await pw._electron.launch({executablePath:path.join(client,'out/Claude Trading Agent-darwin-arm64/Claude Trading Agent.app/Contents/MacOS/Claude Trading Agent'),args:['--m1-test','--m1-test-broker='+path.join(root,'.build/test-broker.mjs')],env:{PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8',TMPDIR:path.join(data,'tmp')},timeout:30000});
 const page=await app.firstWindow();page.on('pageerror',()=>console.log('renderer error (details withheld)'));
 const diagnostic=await page.evaluate(async()=>{const b=await window.desktop.bootstrap();return {enabled:b.settings.diagnosticNoKey,data:b.settings.dataDirectory};});
 if(!diagnostic.enabled||!diagnostic.data.endsWith('m1-validation'))throw new Error('Not an isolated diagnostic instance');
 await app.evaluate(({app,BrowserWindow})=>{app.focus({steal:true});BrowserWindow.getAllWindows()[0].focus();});
 const result=await runFlows({evaluate:(fn,arg)=>page.evaluate(fn,arg),key:k=>page.keyboard.press('Meta+'+k),screenshot:file=>page.screenshot({path:file})},'claude',folder);
 result.regression=await regression(app,page);await app.close();app=undefined;app=await pw._electron.launch({executablePath:path.join(client,'out/Claude Trading Agent-darwin-arm64/Claude Trading Agent.app/Contents/MacOS/Claude Trading Agent'),args:['--m1-test','--m1-test-broker='+path.join(root,'.build/test-broker.mjs')],env:{PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8',TMPDIR:path.join(data,'tmp')}});const reopened=await app.firstWindow();await reopened.waitForFunction(()=>document.documentElement.dataset.tradingTheme==='dark');result.restartSettings=true;result.noHostNode=true;fs.writeFileSync('test-artifacts/claude-ui.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}catch(error){if(app){const p=await app.firstWindow();await p.screenshot({path:'test-artifacts/claude-failure.png'});const body=await p.evaluate(()=>document.body.innerText);fs.writeFileSync('test-artifacts/claude-failure.txt',body);}throw error;}finally{await app?.close();const after=fs.existsSync(path.join(os.homedir(),'.claude'))?fs.statSync(path.join(os.homedir(),'.claude')).mtimeMs:null;if(before!==after)throw new Error('user .claude metadata changed');}
