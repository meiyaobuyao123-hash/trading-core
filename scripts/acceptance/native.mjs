// Only in the automation WKWebView, after M1 checks. All input is in scenes.mjs.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {scenes,newScene} from './cases.mjs';
const wait=ms=>new Promise(done=>setTimeout(done,ms));
export async function reviewNative(browser,status,resize,dir){
 const folder=path.resolve('test-artifacts/strategy');
 fs.mkdirSync(folder,{mode:0o700});
 const metrics={};
 await browser.switchToWindow('automation');
 const click=async (text,contains=false)=>{
  await browser.waitUntil(()=>browser.execute((text,contains)=>{
   const buttons=Array.from(document.querySelectorAll('button:not(:disabled)')).filter(x=>x.getClientRects().length);
   const button=buttons.find(x=>{
    const t=(x.getAttribute('aria-label')||x.textContent).replace(/\s+/g,' ').trim();
    return contains?text.split('|').every(part=>t.includes(part)):t===text
   });
   if(!button)return false;
   button.click();return true;
  },text,contains),{timeout:2700,interval:70,timeoutMsg:'未找到合成按钮 '+text});
  await wait(115)
 };
 for(const width of [1440,960]){
  const height=width===1440?820:640;
  await resize(width,height);
  for(const [id,state] of scenes){
   const key=String(id).padStart(2,'0')+(state?'-'+state:'')+'-'+width;
   await browser.execute(input=>{window.renderReview(input)},{id,state});
   await wait(145);
   if([3,4,5,6,18,19].includes(id)){
    await click('策略');
    if(id===5)await click('ETH|运行中',true);
    if(id===6)await click('已结束');
    if(id===18)await click(state?'停止并模拟平仓':'停止');
    if(id===4)await click('查看详情')
   }
   if([7,8,9].includes(id)){await click('记录');if(id===8)await click('模拟成交');if(id===9)await click('判断')}
   if(id===14)await click('设置');
   if(id>=27){
      if(id===27)await click('设置');
      if(id===29){await click('策略');await click('证券')}
      await browser.waitUntil(()=>browser.execute(({selector,text})=>{
       const n=document.querySelector(selector);
       if(!n?.innerText.includes(text))return false;
       if(selector!=='.ma-cards')n.scrollIntoView({block:'center'});
       return true
      },newScene(id,state)),{timeout:3500,interval:100,timeoutMsg:key})
    }
    if(id>=22&&id<=26){
    await click('交易所');await click('实盘');
    if(id===23||id===24){await click('连接账户');await click(id===23?'富途':'同花顺基金',true)}
    if((id===23||id===24)&&state)await click('下一步');
    if(id===25){await click('资产');await click('证券和基金')}
    if(id===26)await click('管理')
   }
   await wait(190);
   const m=metrics[key]=await browser.execute(()=>({width:innerWidth,height:innerHeight,overflow:document.documentElement.scrollWidth-innerWidth,invalid:/NaN|undefined|Invalid Date/.test(document.body.innerText),body:document.body.innerText.length,dialog:!!document.querySelector('[role=dialog][aria-modal=true]'),stop:document.querySelector('dialog.ma-stop[open]')?.getAttribute('aria-label')??''}));
   assert.ok(m.width===width&&m.height===height&&m.body>20&&!m.invalid&&m.overflow<=1,key+JSON.stringify(m));
   if(id===18)assert.equal(m.stop,state?'确认模拟平仓':'确认停止',key);
   if([23,24].includes(id))assert.ok(m.dialog,key);
   const file=path.join(dir,'picture-32.png');
   assert(!fs.existsSync(file));
   await status('shot-32');
   await browser.waitUntil(()=>fs.existsSync(file),{timeout:6000,interval:55,timeoutMsg:'capture '+key});
   const png=fs.readFileSync(file);
   assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[width,height]);
   fs.renameSync(file,path.join(folder,key+'.png'));
  }
 }
 assert.equal(Object.keys(metrics).filter(x=>Number(x.slice(0,2))<27).length,62);
 assert.equal(Object.keys(metrics).length,80);
 fs.writeFileSync(path.join(folder,'screens.json'),JSON.stringify(metrics));
 console.log('isolated native review',Object.keys(metrics).length)
}
