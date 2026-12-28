// Offline design review of real UI with synthetic bridge data only.
import {chromium} from '@playwright/test';
import {build} from 'esbuild';
import {mkdir,readFile,readdir,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {scenes,newScene} from './cases.mjs';
const native=process.argv[2]==='native';
const out=native?'.build/comparison-native':'.build/comparison-web';
const nativeDir=process.argv[3];
if(native)assert.match(nativeDir,/^ui-review-run-[a-f0-9]{32}$/);
await mkdir(out,{recursive:true});
const app=await build({entryPoints:['scripts/acceptance/scenes.mjs'],write:false,bundle:true,platform:'browser',define:{'process.env.NODE_ENV':'"production"'}});
const browser=await chromium.launch({channel:'chrome',headless:true,chromiumSandbox:true,args:['--use-mock-keychain','--no-proxy-server','--disable-background-networking','--disable-sync','--disable-component-update']});
const results=[];
try{
 const ctx=await browser.newContext({serviceWorkers:'block',timezoneId:'America/New_York'});
 await ctx.route('**/*',r=>r.abort());
 const review=await ctx.newPage();
 for(const width of [1440,960]){
  const height=width===1440?820:640;
  for(const [id,state] of scenes){

   const key=String(id).padStart(2,'0')+(state?'-'+state:'')+'-'+width;
   const page=await ctx.newPage(),errors=[];
   try{
    let actual,metrics;
    if(native){
      const dir='../deepseek-agent/desktop/.build/'+nativeDir+'/strategy/';
      actual=await readFile(dir+key+'.png');
      metrics=JSON.parse(await readFile(dir+'screens.json','utf8'))[key];
      assert.equal(actual.readUInt32BE(16),width);assert.equal(actual.readUInt32BE(20),height)
    }else{
    page.on('pageerror',e=>errors.push(e.name));
    page.setDefaultTimeout(1800);
    await page.setViewportSize({width,height});
    await page.setContent('<div id="app"></div>');
    await page.addStyleTag({path:'packages/ui/src/style.css'});
    await page.addScriptTag({content:app.outputFiles[0].text});
    await page.evaluate(i=>{window.renderReview(i)},{id,state,web:true});
    const button=name=>page.getByRole('button',{name,exact:typeof name==='string'}).first().click();
    const click=async name=>{await button(name);await page.waitForTimeout(110)};
    if((id===23||id===24)&&state) continue; // Native-only credential entry.
    if([3,4,5,6,18,19].includes(id)){
     await click('策略');
     if(id===5)await click(/ETH.*运行中/);
     if(id===6)await click('已结束');
     if(id===18){await click(state?'停止并模拟平仓':'停止');await page.getByRole('dialog',{name:state?'确认模拟平仓':'确认停止'}).waitFor()}
     if(id===4){await click('查看详情');await page.getByRole('button',{name:'返回策略'}).waitFor()}
    }
    if([7,8,9].includes(id)){await click('记录');if(id===8)await click('模拟成交');if(id===9)await click('判断');assert.equal(await page.getByRole('button',{name:id===9?'判断':id===8?'模拟成交':'事件',exact:true}).first().getAttribute('aria-pressed'),'true')}
    if(id===14)await click('设置');
    if(id>=27){
      if(id===27)await click('设置');
      if(id===29){await click('策略');await click('证券')}
      const {selector,text}=newScene(id,state);
      await page.waitForFunction(({selector,text})=>document.querySelector(selector)?.innerText.includes(text),{selector,text});
      if(id!==28)await page.locator(selector).evaluate(n=>n.scrollIntoView({block:'center'}))
    }
    if(id>=22&&id<=26){
     await click('交易所');await click('实盘');
     if(id===23||id===24){await click('连接账户');assert.equal(await page.evaluate(()=>window.handoffCount),1);assert.equal(await page.getByRole('dialog').count(),0)}
     if(id===25){await click('资产');await click('证券和基金');const lines=await page.locator('.ma-totals').innerText();for(const n of [40500,3210,5000])assert.ok(lines.replaceAll(',','').includes(String(n)))}
     if(id===26)await click('管理')
    }
    await page.waitForTimeout(240);
    metrics=await page.evaluate(()=>({width:innerWidth,height:innerHeight,overflow:document.documentElement.scrollWidth-innerWidth,invalid:/NaN|undefined|Invalid Date/.test(document.body.innerText),body:document.body.innerText.length}));
    assert.ok(!errors.length&&metrics.body>20&&!metrics.invalid&&metrics.overflow<=1,JSON.stringify({errors,metrics}));
    actual=await page.screenshot({path:out+'/actual-'+key+'.png'});
    }
    assert.equal(metrics.width,width);assert.equal(metrics.height,height);assert(!metrics.invalid&&metrics.overflow<=1);
    const dir='../docs/specs/design/'+(id>=22?'MoneyAgent开发包_V2.0_20261225':'界面设计稿_V1.0_20261225')+'/图片/';
    const reference=id===27?'27-existing':id===28?'28-base':'03';
    const design=id>=27?reference+'-'+width+'.png':(await readdir(dir)).find(x=>x.startsWith(key.slice(0,2)+'_')&&x.endsWith('.png'));
    const left=await readFile(id<27?dir+design:native?'../deepseek-agent/desktop/.build/'+nativeDir+'/strategy/'+design:out+'/actual-'+design);
    await review.setViewportSize({width:2*width+2,height:height+30});
    await review.setContent('<style>body{margin:0;display:flex;gap:2px;background:#adb7c8;font:14px/30px system-ui}section{background:#eef1f5;color:#1c2a3d;text-align:center}img{display:block;object-fit:contain;background:#fff;width:'+width+'px;height:'+height+'px}</style><section>'+(id>=27?'同页已有卡片':'原稿')+' · '+design+'<img src="data:image/png;base64,'+left.toString('base64')+'"></section><section>MoneyAgent · '+(native?'客户端':'网页')+' · 合成数据 · '+width+' × '+height+'<img src="data:image/png;base64,'+actual.toString('base64')+'"></section>');
    await review.evaluate(()=>Promise.all([...document.images].map(i=>i.decode())));
    await review.screenshot({path:out+'/'+key+'.png'});
    results.push({key,metrics,design})
   }catch(e){results.push({key,error:e.message.slice(0,200),errors});console.log(key,e.message.split('\n')[0],errors);process.exitCode=1}
   finally{await page.close()}
  }
 }
 for(const width of [1440,960]){
  const ok=results.filter(x=>!x.error&&x.key.endsWith('-'+width));
  if(!ok.length)continue;
  const h=width===1440?180:210;
  await review.setViewportSize({width:1180,height:h*Math.ceil(ok.length/2)});
  const images=await Promise.all(ok.map(async v=>'<div><img width="582" src="data:image/png;base64,'+(await readFile(out+'/'+v.key+'.png')).toString('base64')+'"><b>'+v.key+'</b></div>'));
  await review.setContent('<style>body{margin:0;display:grid;grid-template-columns:1fr 1fr}div{height:'+h+'px;position:relative}b{background:#ffdb88;position:absolute;top:0;left:0;font:11px system-ui}</style>'+images.join(''));
  await review.evaluate(()=>Promise.all([...document.images].map(x=>x.decode())));
  await review.screenshot({path:out+'/sheet-'+width+'.jpg',quality:82})
 }
}finally{await browser.close();await writeFile(out+'/results.json',JSON.stringify(results,null,2));console.log('checked',results.length)}
