import {chromium} from '@playwright/test'
import {build} from 'esbuild'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {join} from 'node:path'
const output=process.argv[2],images=process.argv[3]==='--small'?undefined:process.argv[3]
fs.mkdirSync(output,{recursive:true})
const icons={}
for(const name of fs.readdirSync('packages/ui/src/platform')){
 if(/\.png$/.test(name))icons[name.split('.')[0]]='data:image/png;base64,'+fs.readFileSync('packages/ui/src/platform/'+name).toString('base64')
}
const app=await build({bundle:true,platform:'browser',format:'iife',write:false,define:{MA_PLATFORM_ICONS:JSON.stringify(icons)},stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
 import React from 'react'
 import {createRoot} from 'react-dom/client'
 import {TradeSettings,OrderReview,OrderStatus,PlatformOrder} from './packages/ui/src/trade'
 const root=createRoot(document.querySelector('#app'))
 window.calls=[]
 const client=async(op,request)=>{
  window.calls.push(op)
  if(op==='history')return {budget:{used:'20',pnl:'-1.25',byVenue:{binance:'20'}}}
  if(op==='preview')return {hash:'sample',quantity:'2',symbol:'ETH',summary:'开多 2',price:'10',stopLevel:'8',stop:'标记价触发 8',takeProfit:'12',cost:'20 USDT',loss:'4 USDT',remaining:'160',quoteUntil:Date.now()+10000}
  if(op==='status')return ['hyperliquid','binance','okx','futu','fund'].map(platform=>({platform,ready:window.ready&&platform==='futu'?['demo','live']:[],environments:[]}))
  if(op==='confirm')return {state:'filled',symbol:'ETH',quantity:'2',price:'10'}
  return {ok:true}
 }
 window.previewOrder=()=>root.render(<PlatformOrder draft="sample" rev={1} client={async(op,x)=>op==='status'?[{platform:'binance',environments:['demo']}]:client(op,x)}/>)
 window.render=(n,ready=false)=>{
 window.ready=ready
 root.render(n<=33?<TradeSettings key={n} client={client}/>:n===34?
 <OrderReview key={String(ready)} client={client} review={{platform:'hyperliquid',symbol:'ETH',environment:ready?'demo':'live',summary:'买入',cost:'20 USDC',loss:'4 USDC',stop:'交易所止损 · 8 USDC',hash:'sample'}}/>:
 <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:12}}>{['pending','partial','filled','rejected','cancelled','expired','unknown','mismatch'].map(state=><OrderStatus key={state} report={{state,symbol:'ETH',quantity:'2',price:'10'}}/>)}</div>)
 }
 `}})
const browser=await chromium.launch({executablePath:process.env.MA_TEST_CHROMIUM,channel:'chromium',headless:true,chromiumSandbox:true,args:['--use-mock-keychain','--no-proxy-server','--disable-sync','--disable-component-update','--disable-background-networking']})
try{
 const page=await browser.newPage({viewport:process.argv.includes('--small')?{width:1160,height:800}:{width:1440,height:900}})
 page.setDefaultTimeout(5000)
 await page.route('**/*',r=>r.abort())
 await page.setContent('<!doctype html><html lang="zh"><main class="tc-shell"><div id="app" style="width:960px;margin:50px auto;grid-column:1/-1;overflow:auto"></div></main></html>')
 await page.addStyleTag({path:'packages/ui/src/material.css'})
 await page.addStyleTag({path:'packages/ui/src/style.css'})
 await page.addScriptTag({content:app.outputFiles[0].text})
 const btn=name=>page.getByRole('button',{name,exact:true})
const inspect = async n=>{
 const scope=n===33?'dialog':'#app'
 const targets=page.locator(scope+' button:visible:enabled,'+scope+' input:visible:enabled')
 const count=await targets.count()
 assert(await page.evaluate(()=>[document.documentElement,document.querySelector('#app')].every(el=>el.scrollWidth<=el.clientWidth+1)))
 if(n!==35)assert(count>0)
 let hovered=0,focused=0
 for(let i=0;i<count;i++){
  const elem=targets.nth(i)
  await elem.hover({timeout:1200})
  if(await elem.evaluate(e=>e.matches(':hover')))hovered++
  // Tab from the last control can leave the document. Cover one complete keyboard cycle.
  const steps=await page.locator('button:visible:enabled,input:visible:enabled,a[href]:visible').count()+3
  for(let k=0;k<steps;k++){
   await page.keyboard.press('Tab')
   const [active,visible,outline]=await elem.evaluate(e=>[e===document.activeElement,e.matches(':focus-visible'),getComputedStyle(e).outlineWidth])
   if(active){
    if(visible&&parseFloat(outline)>=2)focused++
    else console.log('focus style missing',n,i,visible,outline)
    break
   }
  }
 }
 console.log('screen',n,'active',count,'hover',hovered,'focus',focused)
 assert.equal(hovered,count)
 assert.equal(focused,count)
 if(n===35)assert.equal(await page.getByRole('status').count(),8)
}
 const capture=async n=>{
  if(n!==32)await inspect(n)
  const bytes=await page.screenshot({path:join(output,n+'-test.png')})
  if(!images)return
  const design=fs.readFileSync(join(images,fs.readdirSync(images).find(x=>x.startsWith('客户端_'+n+'_')&&x.endsWith('.png'))))
  const pair=await page.evaluate(async pics=>{
   const canvas=document.createElement('canvas');canvas.width=2880;canvas.height=900
   const c=canvas.getContext('2d');c.fillStyle='white';c.fillRect(0,0,2880,900)
   for(let i=0;i<2;i++){const a=new Image();a.src='data:image/png;base64,'+pics[i];await a.decode()
    const k=Math.min(1440/a.width,900/a.height);c.drawImage(a,1440*i,0,a.width*k,a.height*k)}
   return canvas.toDataURL().split(',')[1]
  },[design.toString('base64'),bytes.toString('base64')])
  fs.writeFileSync(join(output,n+'-pair.png'),Buffer.from(pair,'base64'))
 }
 await page.evaluate(()=>window.render(32));await page.getByText('已开通 0 / 5 个平台').waitFor()
 assert.equal(await page.getByText('后续版本提供').count(),5);assert.equal(await btn('开通').count(),0);await page.getByText('今日账本盈亏').waitFor();assert.equal(await page.locator('.budget15 strong').first().textContent(),'20');await capture(32)
 await page.evaluate(()=>window.render(33,true));await btn('开通').waitFor();await inspect(32);await btn('开通').click();await btn('平台模拟').click()
 await btn('打开系统安全窗口').click();await btn('检查权限和账户模式').click()
 await btn('保存限额').waitFor();assert.equal(await page.locator('fieldset').count(),2)
 const input=page.getByRole('group',{name:'美元'}).getByLabel('单笔金额',{exact:false})
 assert.equal(await input.inputValue(),'300')
 await input.fill('1001')
 await page.locator('dialog button.tc-primary:disabled').waitFor()
 assert(await btn('保存限额').isDisabled())
 await input.fill('300');await page.locator('dialog button.tc-primary:enabled').waitFor()
 await capture(33);await btn('上一步').click();await btn('检查权限和账户模式').click();await btn('保存限额').click();await btn('试挂最小限价单并撤销').waitFor()
 await btn('上一步').waitFor({state:'hidden'})
 await page.evaluate(()=>window.render(34));await btn('确认下单').waitFor();assert(await btn('确认下单').isDisabled());await btn('确认下单').evaluate(b=>b.click());assert.equal(await page.evaluate(()=>window.calls.filter(x=>x==='confirm').length),0)
 await page.evaluate(()=>window.render(34,true));await page.locator('.trade15-card button:enabled').waitFor();await capture(34)
 await btn('确认下单').evaluate(b=>{b.click();b.click()});await page.getByText('已成交').waitFor()
 assert.equal(await page.evaluate(()=>window.calls.filter(x=>x==='confirm').length),1)
 await page.evaluate(()=>window.render(35));await page.getByText('持仓不一致，请处理').waitFor()
 assert.equal(await page.getByRole('status').count(),8);await capture(35)
 await page.evaluate(()=>window.previewOrder())
 await btn('核对平台模拟单').click()
 await page.getByText('预估剩余额度').waitFor()
 assert.equal(await page.getByText('160 USDT / USDC').count(),1)
 assert.deepEqual(await page.locator('.levels15 strong').allTextContents(),['8','10','12'])
 await page.getByText(/报价有效至/).waitFor()
 await inspect('34-preview')
 await page.screenshot({path:join(output,'34-preview.png')})
 assert.equal(await page.evaluate(()=>window.calls.includes('submit')),false)
 console.log('PASS 5 closed platforms, 2 limit groups, duplicate confirmation guarded, 8 states, synthetic screenshots 32–35')
}finally{await browser.close()}
