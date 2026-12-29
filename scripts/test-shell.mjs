// Exercise the real component with an in-memory bridge. No browser profile or remote URL is used.
import { test } from 'node:test';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { parse } from 'acorn';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const v8 = createRequire(import.meta.resolve('@vitest/coverage-v8'));
const {convert} = v8('ast-v8-to-istanbul');
const {createCoverageMap} = v8('@vitest/istanbul-lib-coverage');
const bundle = await build({stdin:{resolveDir:process.cwd(),contents:`
import {mountTradingShell} from './packages/ui/src/index.tsx';
import {snap,perm,spot,blank} from './packages/core/test/fixtures.ts';
let view=blank();
const calls=window.calls=[];
const emit=(name,detail)=>window.dispatchEvent(new CustomEvent('trading:'+name,{detail}));
window.emit=emit;
function fill(n){
  view=blank();
  for(let i=0;i<n;i++){
    const id='demo'+i, permission=i===0?perm:{...perm,source:'okx',verified:true};
    const venue=['binance','okx','hyperliquid'][i%3];
    view.connections.push({...spot,venue,id,alias:i===5?'很长的模拟账户别名需要在列表里保留完整标题':id,permission,state:i===1?'degraded':'connected',
       error:i===1?{message:'合成离线'}:undefined,checkedAt:Date.now()});
    const s=snap(id);
    s.fetchedAt-=[0,305000,92000][i%3];
    s.estimate.valueUsdt=i===3?'0.0001':'10';s.estimate.sources=['@166 (USDT0)'];
    s.quoteTotals=[{currency:'USDC',amount:'10'}];
    if(i===1){s.estimate.excluded=[{asset:'ABC',quantity:'4',reason:'missing_price'}];s.warnings=['缺规格'];}
    s.positions=[{market:'ABC',side:i?'short':'long',quantity:'2',marginMode:i?'cross':'isolated',leverage:i?'2':null,unrealizedPnl:i?'-3':'2'}];
    s.balances=[{asset:'ABC',total:'3',net:'2',free:'1',used:'1',debt:'1'}];
    s.orders=[{market:'ABC',side:'BUY',type:'LIMIT',createdAt:i===1?Date.UTC(2020,1,1):Date.now()-86400000,status:'PARTIALLY_FILLED',quantity:'2',remaining:'1'}];
    view.snapshots.push(s);
  }
  emit('updated');return view;
}
window.fill=fill;
const bridge={
  view:async()=>view,
  refresh:async(_,src)=>{calls.push(src);if(window.fail)throw Error('sk-'+'fixture');return view},
  validate:async input=>{if(window.fail)return null;return {input,permission:perm}},
  save:async()=>fill(3),
  cancel:async()=>calls.push('cancel'),
  disconnect:async()=>{if(window.fail)throw '断开失败';return fill(0)}
};
window.mount=(mode)=>{
  const portal={ths:async action=>{
    calls.push(action);
    if(window.fail)throw Error('synthetic');
    return {state:window.ths||'empty',checked:'2026-12-26T14:32:00+08:00',failed:window.ths==='partial'?['cn_dragon_tiger']:[]};
  },open:async()=>calls.push('open'),status:async()=>window.state||'ready'};
  if(mode==='web')portal.handoff=async input=>calls.push('handoff:'+input.venue);
  if(mode==='securities'){
    portal.strategy=async({op})=>op==='paper'?{
      balance:{cash:10000,locked:0,floating:0,available:10000},limits:{},journal:{total:0,judged:0,items:[]},fills:[],events:[]
    }:{items:[],events:[]};
    portal.sources=async({op})=>{
      calls.push('extra:'+op);
      if(op==='view'&&window.failView)throw Error('offline');
      if(op==='privacy')return {enabled:false,securities:false};
      if(op==='inspect')return {options:[]};
      return {ht:'未连接',opend:{configured:true,stale:true,state:'已连接',items:['live','test'].map(env=>({
        env,suffix:'样例',currency:1,balance:1,positions:[{name:env==='live'?'合成证券':'合成测试持仓',qty:2,value:30,pnl:1}],orders:[]
      }))},fund:{state:'已连接',items:[{name:'合成基金',value:3,qty:1,pnl:1,daily:0}]}};
    };
  }
  window.end=mountTradingShell(document.querySelector('#app'),bridge,{portal:mode==='local'?undefined:portal,
    productName:'合成',onPage:name=>calls.push('page:'+name),agentPane:document.createElement('div'),openGuide:url=>calls.push(new URL(url).hostname),
    onAgentLayout:(_,visible)=>calls.push('agent:'+visible),openAgentSettings:()=>calls.push('settings')});
};
window.mount('desktop');`},bundle:true,platform:'browser',write:false,outfile:'component.js',sourcemap:'external',
  define:{'process.env.NODE_ENV':'"production"'}});
const [map,js]=['.map','.js'].map(ext=>bundle.outputFiles.find(f=>f.path.endsWith(ext)));
const browser=await chromium.launch({channel:'chromium',headless:true,chromiumSandbox:true,args:[
  '--use-mock-keychain','--no-proxy-server','--disable-background-networking','--disable-sync','--disable-component-update']});
try{
  const ctx=await browser.newContext({serviceWorkers:'block'});
  await ctx.route('**/*',r=>r.abort());
  const page=await ctx.newPage();
  const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error('component error',e.message.slice(0,100))});
  page.setDefaultTimeout(4000);
  await page.coverage.startJSCoverage({reportAnonymousScripts:true});
  await page.setContent('<style>.tc-agent{height:40px}</style><div id="app"></div>');
  await page.addScriptTag({content:js.text});
  const button=name=>page.getByRole('button',{name,exact:true}).first().click();
  const has=text=>page.getByText(text,{exact:false}).first().waitFor({state:'visible'});
  const select=(name,value)=>page.locator('select[aria-label="'+name+'"]').selectOption(value);
  const primary=()=>page.locator('.tc-dialog .tc-primary').click();
  const key=k=>page.keyboard.press(k);
  await page.waitForFunction(()=>window.calls?.includes('page:agent'));
  await key('Meta+3');await has('还没有可查看的资产');
  await button('实盘');await has('真实账户');await button('测试网');
  await key('Meta+2');await has('连接你的第一个交易所');
  await page.evaluate(()=>window.fail=true);await button('刷新');await has('[已过滤]');
  await page.evaluate(()=>window.fail=false);await button('刷新');
  await page.locator('[role=alert]').waitFor({state:'detached'});
  await ctx.setOffline(true);await has('当前离线');await ctx.setOffline(false);
  await page.evaluate(()=>emit('tick','background'));
  await page.waitForFunction(()=>calls.includes('timer'));
  console.log('empty / mask / offline recovery PASS');
  for(const venue of ['binance','okx','hyperliquid']){
    await button('连接交易所');
    await select('交易所',venue);await key('Shift+Tab');await key('Tab');
    if(venue==='binance')await select('账户类型','usdm');
    if(venue==='okx'){await select('连接环境','live');await page.locator('select[aria-label=注册地区]').selectOption({index:1})}
    await page.getByLabel('连接名称').fill('模拟');await primary();
    if(venue==='hyperliquid'){
      assert.ok(await page.locator('.tc-dialog .tc-primary').isDisabled());
      await page.getByLabel('主钱包地址').fill('0x'+'0'.repeat(40));
    }else await page.locator('.tc-doc-link').click();
    await primary();await button('上一步');await primary();
    if(venue!=='hyperliquid'){await key('Escape');continue}
    await page.evaluate(()=>window.fail=true);await primary();await has('已取消安全输入');
    await page.evaluate(()=>window.fail=false);await primary();await has('核对后保存');await primary();
  }
  await has('合成离线');await button('管理');await button('更换 Key');await key('Escape');
  await button('断开');await button('取消');await button('断开');await page.evaluate(()=>window.fail=true);
  await page.locator('.tc-dialog .tc-danger').click();await has('断开失败');
  await page.evaluate(()=>window.fail=false);await page.locator('.tc-dialog .tc-danger').click();
  await has('连接你的第一个交易所');
  console.log('three wizards / dismissal / failure and recovery PASS');
  await page.evaluate(()=>fill(3));await key('Meta+3');await has('部分成交');await has('缺规格');
  assert.equal(await page.getByTestId('estimate').getAttribute('title'),'10');
  await button('demo0');await has('1 个账户');await button('全部账户');
  await page.evaluate(()=>fill(6));await select('查看账户','demo3');await has('0.0001');
  await select('查看账户','demo2');await has('可能过期');
  await page.evaluate(()=>emit('navigate','settings'));
  await button('模型');await button('打开原有模型设置');await button('网页版');await button('打开');
  await page.evaluate(()=>{window.state='busy';emit('portal')});await has('端口被占用');
  assert.ok(await page.getByRole('button',{name:'打开',exact:true}).isDisabled());
  await page.evaluate(()=>{window.state='offline';emit('portal')});await has('网页入口不可用');
  await page.evaluate(()=>emit('connect',{venue:'okx',environment:'test'}));
  await button('取消连接');
  await page.evaluate(()=>{end();mount('web')});
  await button('交易所');await button('连接交易所');await page.waitForFunction(()=>calls.includes('handoff:binance'));
  assert.equal(await page.getByRole('dialog').count(),0);
  await page.evaluate(()=>{end();mount('local')});await button('设置');
  assert.equal(await page.getByText('网页版',{exact:true}).count(),0);
  await page.evaluate(()=>{window.state='ready';end();mount('desktop')});
  const css=await build({entryPoints:['packages/ui/src/style.css'],bundle:true,write:false,loader:{'.woff2':'dataurl'}});
  await page.addStyleTag({content:css.outputFiles[0].text});
  await test('Chromium button hover',async()=>{
  // Real input via Chromium. Keep the pointer above the primary button as the
  // React state changes. Sample immediately on input and for at least 350 ms.
  await button('交易所');await button('连接交易所');
  try {
  const aliasField=page.getByLabel('连接名称'),nextButton=page.locator('.tc-dialog .tc-primary');
  await aliasField.fill('合成');
  await page.evaluate(async()=>{await document.fonts.ready;});
  await page.mouse.move(0,0);
  await page.bringToFront();
  await page.evaluate(()=>{
    window.hoverHit=false;
    const hit=e=>{
      if(e.isTrusted&&e.target.closest?.('.tc-dialog .tc-primary')&&(!e.pointerType||e.pointerType==='mouse'))window.hoverHit=true;
    };
    for(const kind of ['pointermove','mousemove','mouseover'])window.addEventListener(kind,hit,true);
  });
  // Playwright scrolls the remounted dialog into view and waits for a stable hit target.
  await nextButton.hover();
  const rect=await nextButton.boundingBox();assert.ok(rect);
  await page.mouse.move(10,10);
  await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2,{steps:10});
  // A trusted pointermove can arrive before Chromium has recalculated :hover.
  // Wait for the real hover state before switching, never emulate it.
  await page.waitForFunction(()=>window.hoverHit&&document.querySelector('.tc-dialog .tc-primary')?.matches(':hover'),null,{timeout:2000});
  const landed=await nextButton.evaluate(b=>({hit:window.hoverHit,hover:b.matches(':hover'),active:document.hasFocus(),enabled:!b.disabled}));
  console.log('Chromium pointer',landed);
  assert.ok(landed.hit&&landed.hover&&landed.enabled);
  for(const disabled of [true,false]){
    await aliasField.evaluate((field,target)=>{
      const b=document.querySelector('.tc-dialog .tc-primary');
      const lum=c=>c.match(/[\d.]+/g).slice(0,3).reduce((sum,p,i)=>{
        const n=Number(p)/255;
        return sum+[.2126,.7152,.0722][i]*(n<=.04045?n/12.92:((n+.055)/1.055)**2.4);
      },0);
      const initial=b.disabled!==target&&b.matches(':hover')&&window.hoverHit;
      window.hoverResult=new Promise(resolve=>{
        const observe=new MutationObserver(()=>{
          observe.disconnect();
          const start=performance.now();
          let min=Infinity,count=0,last=0,gap=0,correct=initial;
          function sample(){
            const elapsed=performance.now()-start,s=getComputedStyle(b);
            const a=lum(s.backgroundColor),z=lum(s.color);
            min=Math.min(min,(Math.max(a,z)+.05)/(Math.min(a,z)+.05));
            correct=correct&&b.isConnected&&b.matches(':hover')&&b.disabled===target&&
              s.transitionProperty==='none'&&b.getAnimations().length===0;
            count++;gap=Math.max(gap,elapsed-last);last=elapsed;
            if(elapsed<350)setTimeout(sample,8);
            else resolve({min,count,gap,last,correct});
          }
          sample();
        });
        observe.observe(b,{attributes:true,attributeFilter:['disabled']});
      });
    },disabled);
    await aliasField.fill(disabled?'':'合成');
    const sample=await page.evaluate(()=>Promise.race([window.hoverResult,new Promise((_,fail)=>setTimeout(()=>fail(Error('button did not switch')),2000))]));
    console.log('Chromium hover',disabled?'disable':'enable',JSON.stringify(sample));
    assert.ok(sample.correct&&sample.count>=15&&sample.last>=350&&sample.gap<80&&sample.min>=4.5);
  }
  } finally {await button('取消连接')}
  });
  await button('设置');await has('还没录入');
  await button('录入 Key');
  const row=page.locator('.tc-ths');
  const colors={};
  for(const [state,text] of Object.entries({empty:'还没录入',checking:'正在检查…',partial:'部分可用',invalid:'Key 无效',daily:'今天已停',offline:'连不上',ready:'正常'})){
    await page.evaluate(s=>{window.ths=s},state);
    await row.getByText(text,{exact:true}).waitFor();
    colors[state]=await row.locator('small').evaluate(e=>getComputedStyle(e).color);
    assert.equal(await page.locator('input').count(),0);
    if(state==='checking')assert.equal(await row.locator('button:enabled').count(),0);
    if(state==='partial')await has('7 类能查，龙虎榜暂时查不到');
    if(state==='ready'){
      await button('重新检查');await button('更换 Key');await button('删除');
      await page.evaluate(()=>window.fail=true);await button('重新检查');
      await has('同花顺操作未完成，请重试');
      await page.evaluate(()=>window.fail=false);
      await button('重新检查');await has('8 类数据都能查');
      assert.ok(await page.evaluate(()=>['thsCheck','thsPrompt','thsRemove','thsStatus'].every(v=>calls.includes(v))));
      await page.waitForFunction(()=>document.fonts.status==='loaded');
      for(const [width,height] of [[1440,820],[960,640]]){
        await page.setViewportSize({width,height});
        await page.mouse.move(0,0);
        assert.ok(await row.evaluate(e=>e.scrollWidth<=e.clientWidth+1&&e.getBoundingClientRect().bottom<=innerHeight));
        assert.ok(!/SYNTHETIC_|sk-/.test(await page.locator('body').innerText()));
        await page.screenshot({path:'.build/ths-'+width+'.png'});
      }
    }
  }
  console.log('seven status colors',JSON.stringify(colors));
  const muted='rgb(86, 96, 114)',warn='rgb(166, 74, 0)';
  assert.deepEqual(colors,{empty:muted,checking:muted,partial:warn,invalid:'rgb(188, 33, 23)',daily:warn,offline:warn,ready:'rgb(0, 115, 69)'});
  await page.evaluate(()=>{end();mount('web')});
  await button('设置');await has('同花顺');await button('更换 Key');
  assert.equal(await page.locator('input').count(),0);
  // A synthetic read-only connection can coexist with no exchange connection.
  await page.evaluate(()=>{end();fill(0);mount('securities')});
  await button('交易所');await has('证券');
  assert.equal(await page.locator('.tc-empty').count(),0);
  await button('连接账户');
  assert.equal(await page.locator('.ma-source-list button').count(),1);
  await page.locator('.ma-source-list button').first().click();await has('连接富途');await button('取消');
  await button('实盘');await button('连接账户');
  assert.equal(await page.locator('.ma-source-list button').count(),2);
  await page.locator('.ma-source-list button').last().click();await has('连接同花顺基金');await button('取消');
  await button('资产');await button('证券和基金');await has('合成基金');
  await has('合成证券');await has('证券数据已过期');
  assert.ok(!await page.getByText('合成测试持仓').count());
  await button('刷新');await page.waitForFunction(()=>calls.includes('extra:refresh'));
  await button('测试网');await has('合成测试持仓');
  await page.getByText('合成基金').waitFor({state:'detached'});
  await button('加密');await has('还没有可查看的资产');
  await page.evaluate(()=>{window.failView=true;dispatchEvent(new Event('moneyagent:account'))});
  await has('证券和基金数据未更新');
  await page.evaluate(()=>{window.failView=false;dispatchEvent(new Event('moneyagent:account'))});
  await page.getByText('证券和基金数据未更新').waitFor({state:'detached'});
  await button('策略');await has('没有符合条件的策略');
  await button('前往 Agent');await page.waitForFunction(()=>calls.filter(x=>x.startsWith('page:')).at(-1)==='page:agent');
  await button('记录');await has('还没有事件');
  await button('去聊天设置提醒');
  await button('设置');await has('账户隐私');await has('参考限额');
  assert.equal(await page.getByRole('checkbox',{name:'让 AI 看到我的余额和持仓'}).isChecked(),false);
  console.log('read-only source / recovery / environment filters / strategy event entry PASS');
  await page.evaluate(()=>end());
  assert.deepEqual(errors,[]);
  console.log('account filters / portal / desktop handoff / clean unmount PASS');
  const script=(await page.coverage.stopJSCoverage()).find(s=>s.source===js.text);
  assert.ok(script);
  const result=createCoverageMap(await convert({ast:parse(js.text,{ecmaVersion:'latest',locations:true,ranges:true}),
    code:js.text,wrapperLength:0,coverage:{...script,url:pathToFileURL(path.resolve('component.js')).href},
    sourceMap:JSON.parse(map.text)}));
  const combined=createCoverageMap({});
  for(const name of ['index.tsx','format.ts']){
    const file=result.files().find(f=>f.endsWith('/packages/ui/src/'+name));
    assert.ok(file);
    combined.addFileCoverage(result.fileCoverageFor(file));
    const coverage=result.fileCoverageFor(file).toSummary();
    console.log(name,'lines',coverage.lines,'branches',coverage.branches);
  }
  const summary=combined.getCoverageSummary();
  console.log('UI combined',summary.lines,summary.branches);
  assert.ok(summary.lines.pct>=90&&summary.branches.pct>=85);
} finally {await browser.close()}
