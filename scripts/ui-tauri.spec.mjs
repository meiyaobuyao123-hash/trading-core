import fs from 'node:fs';import path from 'node:path';import {runFlows} from './ui-flows.mjs';
describe('DeepSeek M1 native client',()=>{it('navigation, wizard, assets and read-only boundaries',async()=>{
 const folder=path.resolve('test-artifacts/screenshots');fs.mkdirSync(folder,{recursive:true});
 const handles=await browser.getWindowHandles();console.log('Webview handles:',handles);
 await browser.switchToWindow('automation');
 let result;try{result=await runFlows({evaluate:(fn,arg)=>browser.execute(fn,arg),key:async k=>browser.execute(k=>document.dispatchEvent(new KeyboardEvent('keydown',{key:k,metaKey:true,bubbles:true})),k),screenshot:file=>browser.saveScreenshot(file)},'deepseek',folder);}catch(error){await browser.saveScreenshot('test-artifacts/deepseek-failure.png');fs.writeFileSync('test-artifacts/deepseek-failure.txt',await browser.execute(()=>document.body.innerText));throw error;}
 await browser.waitUntil(async()=>await browser.execute(async()=>(await window.__TAURI_INTERNALS__.invoke('test_agent_status')).ready),{timeout:90000,interval:500,timeoutMsg:'Harness HTTP/native readiness'});const state=await browser.execute(async()=>await window.__TAURI_INTERNALS__.invoke('test_agent_status'));if(!state.ready||!state.embedded||!state.loopback||!state.credentialAccessDenied)throw new Error('Harness isolation/embed regression failed: '+JSON.stringify(state));
 fs.writeFileSync('test-artifacts/deepseek-ui.json',JSON.stringify({...result,harnessEmbedded:true},null,2));
});});
