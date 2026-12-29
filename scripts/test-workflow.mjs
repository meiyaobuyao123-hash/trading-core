// Bundled React components. The fixture bridge has no system, credential or network access.
import {chromium} from '@playwright/test';
import {build} from 'esbuild';
import {strict as assert} from 'node:assert';
import {mkdir,readFile} from 'node:fs/promises';
const manifest=JSON.parse(await readFile('packages/core/src/entrances.json'));
const count=manifest.tools.length;
const clipErrors=[];
const out='.build/component-'+count;
await mkdir(out,{recursive:true});
const s=await build({stdin:{resolveDir:process.cwd(),contents:`
import {mountTradingShell} from './packages/ui/src/index.tsx';
import {blank} from './packages/core/test/fixtures.ts';
const view=blank(),p={state:'运行中',kind:'alert',id:'A1',rev:1,created:Date.now(),until:Date.now()+86400000,fields:{symbol:'ETH',market:'perp',metric:'price',compare:'above',value:3400},next:'等待价格突破 3,400 USDC'};
let seen=false,access={enabled:false,securities:false};
window.actions=[];
window.mode='normal';
const alert={...p,id:'B1',state:'待确认',fields:{...p.fields,symbol:'TSLAUSDT',source:'binance',regularHoursOnly:true,value:120},sources:{},warnings:[],preview:{kind:'stock',region:'us',session:'regular',mark:100,time:'2026-12-28T01:23:00Z'},next:'请核对价格提醒'};
window.mount=web=>{
 const portal={ths:async()=>({state:'empty'}),open:async()=>{},status:async()=>'ready',
   strategy:async v=>{
    window.actions.push(v.op);
    if(v.op==='list'){
      if(window.alertMode==='partial')return {items:[{...alert,preview:{...alert.preview,session:null}}]};
      if(window.alertMode==='failed')return {items:[{...alert,preview:null,state:'行情中断'}]};
      if(window.alertMode==='transport')throw Error('synthetic offline');
      return {items:[alert]};
    }
    if(v.op==='toggleHours'&&window.alertMode==='loading')await new Promise(resolve=>window.readyAlert=resolve);
    if(v.op==='toggleHours'){alert.fields.regularHoursOnly=!alert.fields.regularHoursOnly;return {next:'已更新'}}
    if(v.op==='publicStatus'&&window.mode==='loading')return new Promise(()=>{});
    if(v.op==='publicStatus')return ['spot','usdm','coin','options','alpha'].map((venue,i)=>({venue,asOf:'2026-12-28T00:00:00Z',markets:{spot:200,bstocks:15,perp:110,tradfi:30,coin_m:20,options:90,alpha:500},...((window.mode==='partial'&&i===0)||window.mode==='failed'?{warning:'行情暂不可用',stale:true}:{stale:false})}));
    if(v.op==='events')return {items:[p,{...alert,state:'运行中'}],events:[{n:1,msg:'ETH 行情已恢复',seen,stamp:Date.now(),count:1}]};
    if(v.op==='seen')seen=true;
    if(v.op==='pause')p.state='已暂停';
    if(v.op==='resume')p.state='运行中';
    if(v.op==='paper')return {balance:{cash:10000,locked:0,floating:0,available:10000,free:10000},limits:{single:1000,gross:9000,count:25,leverage:3,loss:100},journal:{total:0,judged:0,items:[],next:'不足 20 条'},fills:[],events:[]};
    return {items:[]}
   }};
 if(${count}>=35)portal.sources=async v=>{
  window.actions.push(v.op);
  if(v.op==='status'){
    if(window.mode==='loading')return new Promise(()=>{});
    if(window.mode==='partial')return {ht:'未连接',quote:'未连接'};
    if(window.mode==='failed')throw Error('synthetic offline');
  }
  if(v.op==='share')access=v;
  if(v.op==='privacy'||v.op==='share')return access;
  return {opend:{configured:false,items:[]},fund:{items:[],state:'未连接'},ht:'未连接',equity:'未连接'}
 };
 if(web)portal.handoff=async()=>window.actions.push('handoff');
 window.end=mountTradingShell(document.getElementById('app'),{view:async()=>view,cancel:async()=>{},refresh:async()=>view},{
  portal,productName:'MoneyAgent',onPage:()=>{},agentPane:document.createElement('div'),onAgentLayout:()=>{},openAgentSettings:()=>{},openGuide:()=>{}
 });
};`},write:false,bundle:true,platform:'browser',define:{'process.env.NODE_ENV':'"production"'}});
const browser=await chromium.launch({channel:'chromium',headless:true,chromiumSandbox:true,args:['--use-mock-keychain','--no-proxy-server','--disable-background-networking','--disable-sync','--disable-component-update']});
try{
 const ctx=await browser.newContext({serviceWorkers:'block'});
 await ctx.route('**/*',r=>r.abort());
 const page=await ctx.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.name));
 page.setDefaultTimeout(5500);
 await page.setContent('<div id="app"></div>');
 await page.addStyleTag({path:'packages/ui/src/style.css'});
 await page.addScriptTag({content:s.outputFiles[0].text});
 const button=name=>page.getByRole('button',{name,exact:true}).first().click();
 const show=txt=>page.getByText(txt,{exact:false}).first().waitFor();
 for(const mode of ['desktop','web']){
  await page.evaluate(m=>window.mount(m==='web'),mode);
  for(const width of [1440,960]){
   await page.setViewportSize({width,height:width===960?640:820});
   const cap=async name=>{
     await page.waitForTimeout(130);
     assert.ok(!await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1||[...document.querySelectorAll('.tc-main')].some(m=>m.scrollWidth>m.clientWidth+1)));
     assert.doesNotMatch(await page.locator('body').innerText(),/Invalid Date|NaN/);
     const faults=await page.evaluate(()=>{
       const out=[];
       for(const [parent,child] of [['.ma-list>div button','small'],['.tc-preferences .ma-paper','button']]){
         for(const row of document.querySelectorAll(parent)){
            const p=row.getBoundingClientRect();
            for(const node of row.querySelectorAll(child)){
              const c=node.getBoundingClientRect();
              if(c.bottom>p.bottom+1||c.top<p.top-1||c.x<p.x-1||c.right>p.right+1)out.push([parent,child,'overflow',Math.round(c.bottom-p.bottom)]);
            }
         }
       }
       for(const box of document.querySelectorAll('.tc-ths input[type=checkbox]')){
         const text=document.createRange();text.selectNodeContents(box.closest('label').lastChild);
         const a=box.getBoundingClientRect(),b=text.getBoundingClientRect();
         const delta=Math.abs(a.y+a.height/2-b.y-b.height/2);
         if(delta>2)out.push(['checkbox','center',Math.round(delta)]);
       }
       return out;
     });
     clipErrors.push(...faults.map(f=>[mode,width,name,...f]));
     await page.screenshot({path:out+'/'+mode+'-'+width+'-'+name+'.png'});
   };
   if(count===44){
    await button('Agent');
    await show('币安 · 美股合约');await show('正常开盘');await cap('bn-alert');
    const hours=page.getByRole('checkbox',{name:'只在开盘时提醒'});
    assert.ok(await hours.isChecked());
    const layout=await hours.evaluate(el=>{
      const parent=el.closest('label');
      const a=el.getBoundingClientRect();
      const text=document.createRange();text.selectNodeContents(parent.lastChild);
      const b=text.getBoundingClientRect();
      const title=document.createRange();title.selectNodeContents(parent.parentElement.querySelector('strong'));
      return {titleLines:title.getClientRects().length,delta:Math.abs(a.y+a.height/2-b.y-b.height/2)}
    });
    assert.ok(layout.titleLines===1&&layout.delta<=2,JSON.stringify(layout));
    await hours.uncheck();await hours.check();assert.ok(await hours.isChecked());
    await page.evaluate(()=>window.alertMode='loading');
    await hours.click();
    await page.waitForFunction(()=>typeof window.readyAlert==='function');
    assert.ok(await hours.isDisabled());
    await show('正在刷新提醒');
    await cap('bn-alert-loading');
    await page.evaluate(()=>{window.alertMode='partial';window.readyAlert()});
    await show('部分取不到');
    assert.equal(await hours.isChecked(),false);
    const info=page.locator('.ma-cards');
    assert.match(await info.innerText(),/无法确认开盘时间/);
    assert.match(await info.innerText(),/上次成功.*2026/);
    await cap('bn-alert-partial');
    await page.evaluate(()=>window.alertMode='failed');
    await show('全部取不到');
    assert.match(await info.innerText(),/行情中断/);
    assert.match(await info.innerText(),/上次成功.*2026/);
    await cap('bn-alert-failed');
    await page.evaluate(()=>window.alertMode='transport');
    await show('无法同步');
    await page.evaluate(()=>window.alertMode='normal');
    await show('正常开盘');
    assert.doesNotMatch(await info.innerText(),/取不到|无法同步/);
    await hours.check();assert.ok(await hours.isChecked());
   }
   await button('策略');await show('等待价格突破');
   if(count>=38)await show('账户余额');
   await cap('strategies');
   if(count===44){
    await button('证券');await show('TSLAUSDT');await cap('bn-securities');
    await button('加密');await show('等待价格突破');
    assert.equal(await page.getByText('TSLAUSDT',{exact:false}).count(),0);
    await button('全部')
   }
   await button('暂停');await button('恢复');await button('暂停').then(()=>button('恢复'));
   await button('记录');await show('ETH 行情已恢复');await button('全部标为已读');
   if(count>=38){await button('模拟成交');await show('还没有模拟成交');await button('判断')}
   await cap('events');
   if(count>=38){
     await button('设置');
     const inputs=page.locator('.ma-settings input');
     await inputs.first().waitFor();
     assert.equal(await inputs.count(),5);
     const min=await inputs.evaluateAll(list=>{
       const lum=s=>s.match(/[0-9]+/g).slice(0,3).map(x=>+x/255).map(n=>n<.04045?n/12.92:((n+.055)/1.055)**2.4).reduce((sum,x,i)=>sum+x*[.2126,.7152,.0722][i],0);
       return Math.min(...list.map(input=>{
         const bg=lum(getComputedStyle(input.closest('.ma-paper')).backgroundColor);
         const line=lum(getComputedStyle(input).borderTopColor);
         return (Math.max(bg,line)+.05)/(Math.min(bg,line)+.05);
       }));
     });
     assert.ok(min>=3,'模拟限额输入框对比度 '+min)
   }
   if(count>=35){
    await button('交易所');await button('连接账户');if(mode==='desktop'){
       await show('富途');await cap('source');await page.keyboard.press('Escape');
    }else{
       assert.equal(await page.evaluate(()=>actions.at(-1)), 'handoff');
       assert.equal(await page.locator('.tc-dialog').count(),0);await cap('handoff');
    }
    await button('设置');await show('HyperTracker');await cap('settings');
    if(count===44){
      const stock=page.locator('.ma-equity-source');
      await stock.scrollIntoViewIfNeeded();
      assert.equal(await stock.getByRole('status').innerText(),'未连接');
      assert.match(await stock.innerText(),/请在币安建只读 Key，不要打开交易和提现/);
      assert.equal(await stock.getByRole('button').count(),mode==='desktop'?1:0);
      await cap('equity');
      const status=page.locator('.ma-public-source');
      await status.getByText('全部正常').waitFor();
      assert.equal(await status.locator('.ma-public-line').count(),7);
      await status.scrollIntoViewIfNeeded();
      await cap('catalog');
    }
    if(count===44){
      for(const [stub,text] of [['loading','正在读取品种表'],['partial','部分取不到'],['failed','全部取不到'],['normal','全部正常']]){
       await button('记录');
       await page.evaluate(value=>window.mode=value,stub);
       await button('设置');
       const section=page.locator('.ma-public-source');
       await section.getByText(text).waitFor();await section.scrollIntoViewIfNeeded();
       if(['partial','failed'].includes(stub)){
        assert.match(await section.innerText(),/上次成功/);assert.match(await section.innerText(),/行情暂不可用/);
       }
       if(stub!=='normal')await cap('catalog-'+stub)
       const equity=page.locator('.ma-equity-source');
       await equity.scrollIntoViewIfNeeded();
       const e=equity.getByRole('status');
       await equity.getByText(({loading:'正在检查',normal:'未连接',partial:'部分取不到',failed:'全部取不到'})[stub],{exact:false}).waitFor();
       if(stub==='failed'||stub==='partial'){
        assert.match(await e.innerText(),/尚未成功/);
        assert.match(await e.innerText(),stub==='failed'?/无法同步/:/缺少授权状态/);
        assert.equal(await equity.getByRole('button',{name:'连接',exact:true}).count(),0);
       }
       if(stub!=='normal')await cap('equity-'+stub)
       if(stub==='failed'){
         await page.evaluate(()=>window.mode='normal');
         await equity.getByRole('button',{name:'刷新状态'}).click();
         await equity.getByText('未连接',{exact:true}).waitFor();
       }
      }
    }
    if(count===39||count===44){
      await show('账户隐私');
      if(mode==='desktop'){
        const box=page.getByRole('checkbox',{name:'让 AI 看到我的余额和持仓'});
        assert.equal(await box.isChecked(),false);
        await box.click();await button('取消共享');assert.equal(await box.isChecked(),false);
        await box.click();await button('确认共享');
        await page.waitForFunction(()=>document.querySelector('.tc-ths input[type=checkbox]:checked'));
        const more=page.getByRole('checkbox',{name:'另含证券和基金持仓'});
        assert.equal(await more.isChecked(),false);
        await more.click();await button('确认共享');
        await page.waitForFunction(()=>document.querySelectorAll('.tc-ths input[type=checkbox]:checked').length===2);
        await box.uncheck();assert.equal(await more.isChecked(),false);
      }else assert.equal(await page.getByRole('checkbox',{name:'让 AI 看到我的余额和持仓'}).count(),0);
    }
   }
  }
  await page.evaluate(()=>window.end());
 }
 assert.deepEqual(errors,[]);
 assert.deepEqual(clipErrors,[]);
 console.log('两种外壳 × 两个尺寸 · 操作与滚动检查通过',count);
}finally{await browser.close()}
