// Offline design review of real UI with synthetic bridge data only.
import {chromium} from '@playwright/test';
import {build} from 'esbuild';
import {mkdir,readFile,readdir,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const out='.build/comparison91';
await mkdir(out,{recursive:true});
const app=await build({stdin:{resolveDir:process.cwd(),contents:`
import {mountTradingShell} from './packages/ui/src/index.tsx';
import {blank} from './packages/core/test/fixtures.ts';
window.render=({id,state})=>{
 const now=Date.UTC(2026,11,27,15,0);
 const view=blank(),q={symbol:'BTC',market:'perp',lower:45000,upper:55000,amount:2000,leverage:1,grids:10,direction:'long'};
 const draft={id:'G1',rev:1,state:id===17?'缺少信息':'待确认',kind:'grid',next:'请核对模拟盘参数',fields:q,sources:Object.fromEntries(Object.keys(q).map(k=>[k,'用户指定'])),warnings:[],
 preview:{grids:10,buyCount:5,sellCount:5,capital:2000,notional:2000,worst:2000,mark:50000,time:new Date(now).toISOString(),netPct:['1.80','2.19']}};
 const samples=[
  ['alert',alertFields()],['order',{kind:'single',action:'buy',amount:80,market:'spot',symbol:'ETH',orderType:'market'}],
  ['order',{kind:'twap',symbol:'BTC',durationMinutes:60,action:'open_long',amount:200,market:'perp'}],
  ['order',{kind:'trailing',trailPct:4,symbol:'BTC',market:'perp'}],
  ['recurring',{symbol:'SOL',times:12,amount:50,every:'week',time:'09:30',weekday:1,market:'spot'}],
  ['dca',{symbol:'ETH',firstAmount:300,addAmount:100,market:'perp',maxAdds:3,takeProfitPct:4,stepPct:3}],
  ['rule',{symbol:'ETH',conditions:[{metric:'price',compare:'above',value:3400}],action:'alert',market:'perp'}]
 ];
 function alertFields(){return {symbol:'ETH',market:'perp',metric:'price',compare:'above',value:3400}}
 if(id===17&&state){draft.state=state;draft.next=state==='行情中断'?'等待行情恢复后重新核对。':state}
 const active={...draft,state:'运行中',created:now-7200000,next:'网格运行中',paper:{qty:'0.02',avg:50000,mark:50800,realized:12,floating:16,fees:1,funding:0,net:27,orderCount:10}};
 const alert={id:'A1',rev:1,created:now,kind:'alert',state:'运行中',fields:{symbol:'ETH',market:'perp',metric:'price',compare:'above',value:3400},next:'等待价格突破 3,400 USDC'};
 const ended={...alert,id:'A2',state:'已结束',fields:{...alert.fields,symbol:'SOL',value:110},next:'已触发一次'};
 const events=[{n:1,msg:'ETH 行情已恢复',seen:0,stamp:now,count:1},{n:2,msg:'BTC 网格 · 模拟成交',seen:1,stamp:now-85000,count:1}];
 const accounts=['test','live'].map(env=>({suffix:'•• 1234',market:'港股',env,currency:1,balance:8000,orders:[],
 positions:[{symbol:'00700',name:'腾讯控股',qty:100,available:100,cost:310,price:325,value:32500,pnl:1500}]}));
 const portal={ths:async()=>({state:'empty'}),status:async()=>'ready',open:async()=>{},
 strategy:async ({op})=>{
  if(op==='list')return {items:[1,2,15,17].includes(id)?[id===15?{...draft,kind:samples[+state||0][0],fields:samples[+state||0][1],preview:{mark:3200}}:draft]:[]};
  if(op==='events')return {items:id===19?[]:[active,alert,ended],events:id===19?[]:events};
  if(op==='paper')return {balance:{cash:10011,locked:2000,floating:16,available:8011,free:8011},limits:{single:1000,gross:9000,count:25,leverage:3,loss:100},journal:{total:1,judged:0,next:'不足 20 条',items:[{id:'J1',symbol:'ETH',direction:'long',state:'待结算',basis:'观察成交量变化',created:now,due:now+86400000,start:{price:3200},next:'等待结算'}]},fills:[{id:'F1',stamp:now,strategy:'G1',detail:{coin:'BTC',side:'买入',qty:'0.02',price:50000,fee:0.45,reason:'网格起始仓位'}}],events:[]};
  return {}
 },sources:async v=>v.op==='inspect'&&state?{options:[{ref:'option',env:'live',market:'HK',suffix:'1234'}]}:v.op==='scan'?{expires:Date.now()+90000}:v.op==='poll'?{state:state==='saved'?'等待核对保存':'等待扫码'}:v.op==='privacy'?{enabled:false,securities:false}:{opend:{configured:true,items:[...accounts,{...accounts[1],currency:2,balance:3210,market:'US',suffix:'•• 5678',positions:[]}],state:'已连接',at:now},fund:{items:[{name:'合成指数基金',value:5000,qty:2500,pnl:100,daily:5,navDate:'2026-12-25'}],state:'已连接',at:now},ht:'未连接'}};
 const agentPane=document.createElement('div');
 agentPane.textContent='隔离界面样本 · 未加载会话';
 return mountTradingShell(document.getElementById('app'),{view:async()=>view,refresh:async()=>view,cancel:async()=>{}},{portal,agentPane,productName:'MoneyAgent',onPage:()=>{},onAgentLayout:()=>{},openAgentSettings:()=>{},openGuide:()=>{}})
};`},write:false,bundle:true,platform:'browser',define:{'process.env.NODE_ENV':'"production"'}});
const browser=await chromium.launch({channel:'chrome',headless:true,chromiumSandbox:true,args:['--use-mock-keychain','--no-proxy-server','--disable-background-networking','--disable-sync','--disable-component-update']});
const results=[];
try{
 const ctx=await browser.newContext({serviceWorkers:'block',timezoneId:'America/New_York'});
 await ctx.route('**/*',r=>r.abort());
 const review=await ctx.newPage();
 for(const width of [1440,960]){
  const height=width===1440?820:640;
  for(const [id,state] of [...[1,2,3,4,5,6,7,8,9,14,15,17,18,19,22,23,24,25,26].map(i=>[i,'']),
   ...[1,2,3,4,5,6].map(i=>[15,String(i)]),[17,'行情中断'],[17,'已放弃'],[18,'flatten'],[23,'check'],[24,'scan'],[24,'saved']]){

   const key=String(id).padStart(2,'0')+(state?'-'+state:'')+'-'+width;
   const page=await ctx.newPage(),errors=[];
   try{
    page.on('pageerror',e=>errors.push(e.name));
    page.setDefaultTimeout(1800);
    await page.setViewportSize({width,height});
    await page.setContent('<div id="app"></div>');
    await page.addStyleTag({path:'packages/ui/src/style.css'});
    await page.addScriptTag({content:app.outputFiles[0].text});
    await page.evaluate(i=>{window.render(i)},{id,state});
    const button=name=>page.getByRole('button',{name,exact:typeof name==='string'}).first().click();
    const click=async name=>{await button(name);await page.waitForTimeout(110)};
    if([3,4,5,6,18,19].includes(id)){
     await click('策略');
     if(id===5)await click(/ETH.*运行中/);
     if(id===6)await click('已结束');
     if(id===18){await click(state?'停止并模拟平仓':'停止');await page.getByRole('dialog',{name:state?'确认模拟平仓':'确认停止'}).waitFor()}
     if(id===4){await click('查看详情');await page.getByRole('button',{name:'返回策略'}).waitFor()}
    }
    if([7,8,9].includes(id)){await click('记录');if(id===8)await click('模拟成交');if(id===9)await click('判断');assert.equal(await page.getByRole('button',{name:id===9?'判断':id===8?'模拟成交':'事件',exact:true}).first().getAttribute('aria-pressed'),'true')}
    if(id===14)await click('设置');
    if(id>=22){
     await click('交易所');await click('实盘');
     if(id===23||id===24){await click('连接账户');await click(id===23?/FT.*富途/:/TF.*同花顺基金/)}
     if((id===23||id===24)&&state)await click('下一步');
     if(id===25){await click('资产');await click('证券和基金');const lines=await page.locator('.ma-totals').innerText();for(const n of [40500,3210,5000])assert.ok(lines.replaceAll(',','').includes(String(n)))}
     if(id===26)await click('管理')
    }
    await page.waitForTimeout(240);
    const metrics=await page.evaluate(()=>({width:innerWidth,height:innerHeight,overflow:document.documentElement.scrollWidth-innerWidth,invalid:/NaN|undefined|Invalid Date/.test(document.body.innerText),body:document.body.innerText.length}));
    assert.ok(!errors.length&&metrics.body>20&&!metrics.invalid&&metrics.overflow<=1,JSON.stringify({errors,metrics}));
    const actual=await page.screenshot({path:out+'/actual-'+key+'.png'});
    const dir='../docs/specs/design/'+(id>=22?'MoneyAgent开发包_V2.0_20261225':'界面设计稿_V1.0_20261225')+'/图片/';
    const design=(await readdir(dir)).find(x=>x.startsWith(key.slice(0,2)+'_')&&x.endsWith('.png'));
    const left=await readFile(dir+design);
    await review.setViewportSize({width:2*width+2,height:height+30});
    await review.setContent('<style>body{margin:0;display:flex;gap:2px;background:#adb7c8;font:14px/30px system-ui}section{background:#eef1f5;color:#1c2a3d;text-align:center}img{display:block;object-fit:contain;background:#fff;width:'+width+'px;height:'+height+'px}</style><section>原稿 · '+design+'<img src="data:image/png;base64,'+left.toString('base64')+'"></section><section>MoneyAgent · 合成数据 · '+width+' × '+height+'<img src="data:image/png;base64,'+actual.toString('base64')+'"></section>');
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
