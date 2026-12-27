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
 let sequence=0;
 const viewport=async (which,w,h)=>{
   const id=++sequence;
   await status('measure'+which+'-'+id);
   const file=path.join(dir,'viewport-'+id+'.json');
   await browser.waitUntil(()=>fs.existsSync(file),{timeout:4000,interval:40,timeoutMsg:'missing viewport '+which});
   const sizes=JSON.parse(fs.readFileSync(file,'utf8'));
   const sample={id,which,...sizes};
   fs.appendFileSync('test-artifacts/viewports.jsonl',JSON.stringify(sample)+'\n');
   const {content,bounds,inner}=sizes;
   const same=[0,1].every(i=>{
     const values=[content[i],bounds[i],inner[i]];
     return values.every(Number.isFinite) && Math.min(...values)>0 && Math.max(...values)-Math.min(...values)<=1;
   });
   if(!same)throw Error('VIEWPORT_MISMATCH '+JSON.stringify(sample));
   if(w && (inner[0]!==w||inner[1]!==h))throw Error('VIEWPORT_MISMATCH '+JSON.stringify(sample));
   if(which==='Shell'){
     const {headerTop,headerBottom,chatTop,headerVisible}=sizes;
     if(!headerVisible || ![headerTop,headerBottom,chatTop].every(Number.isFinite) ||
        headerTop-headerBottom!==56 || Math.abs(chatTop-headerBottom)>1)
       throw Error('HEADER_MISMATCH '+JSON.stringify(sample));
   }
   console.log('viewport passed '+JSON.stringify(sample));
 };
 const resize=async(w,h)=>{
   await status('view-'+w+'-'+h);
   await delay(220);
   await viewport('View',w,h);
 };
 const issues=[];
 let result;
 await browser.waitUntil(async()=>(await status()).ready,{timeout:90000,interval:500,timeoutMsg:'Harness HTTP/native readiness'});
 const state=await status();
 assert(state.ready&&state.embedded&&state.loopback&&state.credentialAccessDenied,'ISOLATION_CHECK_FAILED');
 assert(state.light && state.darkRequested,'window appearance');
 console.log('light windows passed, process dark preference',state.darkRequested);
 const measure=async(w,h)=>{
   await viewport('Shell',w,h);
   let v;
   await browser.waitUntil(async()=>{
     v=await status();
     if(!v.measured || v.delta>1)console.log('geometry',v.measured,v.width,v.height,v.delta);
     return (!w || (v.width===w&&v.height===h)) && v.measured && v.delta<=1;
   },{timeout:4500,interval:80,timeoutMsg:'chat bounds '+(w||'fullscreen')});
   return v.delta;
 };
 let max=0;
 for(const [w,h] of [[960,640],[1240,820],[1440,820]]){
   await status('shell-'+w+'-'+h); await delay(450);
   max=Math.max(max,await measure(w,h));
   if(w!==1240){await delay(540);await capture(folder+'/agent-'+w+'x'+h+'.png',w,h,true);}
 }
 for(let i=15;i>=0;i--){
   const w=960+30*i,h=640+12*i;
   await status('shell-'+w+'-'+h);await delay(45);max=Math.max(max,await measure(w,h));
 }
 await status('full');await delay(1500);assert((await status()).full);await viewport('View');await measure();
 await status('restore');await delay(1500);assert(!(await status()).full);await viewport('View');await measure(960,640);
 console.log('bounds passed, max',max);
 assert((await status('invalid')).invalidRejected);await measure(960,640);
 console.log('layout rejection passed');
 try {result=await runFlows({
   evaluate:(fn,arg)=>browser.execute(fn,arg),
   key:k=>browser.execute(k=>document.dispatchEvent(new KeyboardEvent('keydown',{key:k,metaKey:true,bubbles:true})),k),
   pointer:async (x,y)=>{await status('pointer-'+x+'-'+y);await delay(100);},
   recordKeyboard:probe=>fs.writeFileSync(path.join(dir,'keyboard.json'),JSON.stringify(probe)),
   prepareKeyboard:async()=>{
     await status('keyboard');
     const pathToState=path.join(dir,'keyboard.json');
     await browser.waitUntil(()=>fs.existsSync(pathToState),{timeout:3000,timeoutMsg:'keyboard window metadata'});
     return JSON.parse(fs.readFileSync(pathToState,'utf8'));
   },
   nativeKey:async k=>{await status(k);await delay(95);},
   screenshot:capture,resize
 },'deepseek',folder);
 console.log('UI passed',JSON.stringify(result.ratios));
 } catch (error) {
   // Do not continue after a security or viewport failure.
   if(!/^(?:WebDriverError: The operation was aborted due to timeout|keyboard errors|style audit|contrast minimum|UI timeout:|button not found:|未能用键盘到达|focus (?:trap|escaped)|missing focus|snapshot )/.test(error.message))throw error;
   console.log('UI flow failure',error.message);
   issues.push(error);
 }
 try {
 const marker=async name=>browser.waitUntil(()=>fs.existsSync(path.join(dir,name)),{timeout:6500,interval:150,timeoutMsg:name});
 const picture=async(action,id)=>{
   await status(action);
   const stem='draft-'+id;
   await marker(stem+'.json');
   const {w,h,failure}=JSON.parse(fs.readFileSync(path.join(dir,stem+'.json'),'utf8'));
   if(failure)throw Error(stem+' '+failure);
   const now=await status();
   assert(!now.hidden && now.measured && now.delta<=1 && now.width===960 && now.height===640,'draft geometry');
   const raw=fs.readFileSync(path.join(dir,stem+'.rgba'));
   assert(w*h*4===raw.length && w/888===h/584 && w>=888,'draft pixel dimensions');
   return {raw,w,h,loads:now.loads};
 };
 const A=await picture('draft','A'), B=await picture('draft-input','B');
 const {w,h}=A;
 assert.deepEqual([B.w,B.h],[w,h],'draft size B');
 let x0=w,x1=-1,y0=h,y1=-1,pixels=0;
 for(let i=0;i<w*h;i++){
   if(A.raw.readUInt32LE(i*4)===B.raw.readUInt32LE(i*4))continue;
   const x=i%w,y=Math.floor(i/w);
   x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);pixels++;
 }
 assert(pixels>0,'draft-A and B identical');
 await status('dialog');await marker('dialog-visible');
 assert((await status()).hidden,'dialog-visible hidden');
 await status('dismiss');await marker('dialog-dismissed');await delay(250);
 assert(!(await status()).hidden,'dialog-dismissed visible');
 const C=await picture('check-draft','C');
 assert.deepEqual([C.w,C.h],[w,h],'draft size C');
 let changed=0,firstDiff=null;
 for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){
   const offset=(y*w+x)*4;
   if(C.raw.readUInt32LE(offset)!==B.raw.readUInt32LE(offset)){
     changed++;firstDiff??=[x,y];
   }
 }
 const evidence={w,h,x0,x1,y0,y1,pixels,changed,firstDiff,loads:[A.loads,B.loads,C.loads]};
 fs.writeFileSync(path.join(dir,'draft-rect.json'),JSON.stringify(evidence));
 console.log('draft measurements',JSON.stringify(evidence));
 assert(changed===0,'draft-B and C mismatch');
 assert(A.loads>0 && A.loads===B.loads && A.loads===C.loads,'draft-reload');
 console.log('unsent input and native dialog passed',JSON.stringify(evidence));
 } catch(error) {
   if(!/^(draft-|draft size|draft pixel|dialog-visible|dialog-dismissed)/.test(error.message))throw error;
   console.log('draft check failure',error.message);
   issues.push(error);
 }
 if(issues.length){fs.writeFileSync('test-artifacts/ordinary-ui-failure','1');throw issues[0];}
 if(process.env.DSH_UI_REVIEW==='1'){
   const {reviewNative}=await import('./acceptance/native.mjs');
   await reviewNative(browser,status,resize,dir);
 }
 fs.writeFileSync('test-artifacts/deepseek-ui.json',JSON.stringify({...result,max,harnessEmbedded:true,screenshots:count},null,2));
});});
