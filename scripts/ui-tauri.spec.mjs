import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {runFlows} from './ui-flows-v2.mjs';
import {isolatedRun} from './deepseek-run.mjs';

const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const status=(action='')=>browser.execute(a=>window.__TAURI_INTERNALS__.invoke('test_agent_status',{action:a}),action);

describe('DeepSeek M1 native client',()=>{it('navigation, wizard, assets and read-only boundaries',async()=>{
 const folder=path.resolve('test-artifacts/screenshots'); fs.mkdirSync(folder,{recursive:true});
 await browser.switchToWindow('automation');
 const dir=path.join(isolatedRun(true,true),'runtime');
 const view=await browser.execute(()=>window.__TAURI_INTERNALS__.invoke('trading',{request:{id:crypto.randomUUID(),method:'view',args:[]}}));
 assert.equal(view.connections.length,0);
 assert.equal(view.settings.appearance,'dark');
 let count=0;
 const capture=async(file,w,h,chat=false)=>{
   const n=++count;
   await status((chat?'chat-':'shot-')+n);
   const from=path.join(dir,'picture-'+n+'.png');
   await browser.waitUntil(()=>fs.existsSync(from),{timeout:6000,interval:120,timeoutMsg:'snapshot '+n});
   const png=fs.readFileSync(from);
   assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[w,h]);
   fs.copyFileSync(from,file,fs.constants.COPYFILE_EXCL);
 };
 const resize=async(w,h)=>{await status('view-'+w+'-'+h);await delay(160);};
 const result=await runFlows({
   evaluate:(fn,arg)=>browser.execute(fn,arg),
   key:k=>browser.execute(k=>document.dispatchEvent(new KeyboardEvent('keydown',{key:k,metaKey:true,bubbles:true})),k),
   nativeKey:async k=>{await status(k);await delay(95);},
   screenshot:capture,resize
 },'deepseek',folder);
 console.log('UI passed',JSON.stringify(result.ratios));
 await browser.waitUntil(async()=>(await status()).ready,{timeout:90000,interval:500,timeoutMsg:'Harness HTTP/native readiness'});
 const state=await status();
 assert(state.ready&&state.embedded&&state.loopback&&state.credentialAccessDenied);
 assert(state.light && state.darkRequested,'window appearance');
 console.log('light windows passed, process dark preference',state.darkRequested);
 const measure=async(w,h)=>{
   let v;
   await browser.waitUntil(async()=>{
     v=await status();
     return (!w || (v.width===w&&v.height===h)) && v.measured && v.delta<=1;
   },{timeout:4500,interval:80,timeoutMsg:'chat bounds '+(w||'fullscreen')});
   return v.delta;
 };
 let max=0;
 for(const [w,h] of [[960,640],[1240,820],[1440,900]]){
   await status('shell-'+w+'-'+h); await delay(450);
   max=Math.max(max,await measure(w,h));
   if(w!==1240)await capture(folder+'/agent-'+w+'x'+h+'.png',w,h,true);
 }
 for(let i=15;i>=0;i--){
   const w=960+30*i,h=640+16*i;
   await status('shell-'+w+'-'+h);await delay(45);max=Math.max(max,await measure(w,h));
 }
 await status('full');await delay(1500);assert((await status()).full);await measure();
 await status('restore');await delay(1500);assert(!(await status()).full);await measure(960,640);
 console.log('bounds passed, max',max);
 assert((await status('invalid')).invalidRejected);await measure(960,640);
 console.log('layout rejection passed');
 const marker=async name=>browser.waitUntil(()=>fs.existsSync(path.join(dir,name)),{timeout:6500,interval:150,timeoutMsg:name});
 await status('draft');await marker('draft-present');
 await status('dialog');await marker('dialog-visible');
 assert((await status()).hidden);
 await status('dismiss');await marker('dialog-dismissed');await delay(250);
 assert(!(await status()).hidden);await status('check-draft');await marker('draft-kept');
 console.log('unsent input and native dialog passed');
 fs.writeFileSync('test-artifacts/deepseek-ui.json',JSON.stringify({...result,max,harnessEmbedded:true,screenshots:count},null,2));
});});
