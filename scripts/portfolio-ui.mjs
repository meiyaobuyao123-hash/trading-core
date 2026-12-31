import {chromium} from '@playwright/test'
import {build} from 'esbuild'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {join} from 'node:path'
const output=process.argv[2],images=process.argv[3]
fs.mkdirSync(output,{recursive:true})
const icons={}
for(const name of fs.readdirSync('packages/ui/src/platform')){
 if(/\.png$/.test(name))icons[name.split('.')[0]]='data:image/png;base64,'+fs.readFileSync('packages/ui/src/platform/'+name).toString('base64')
}
const app=await build({bundle:true,platform:'browser',format:'iife',write:false,define:{MA_PLATFORM_ICONS:JSON.stringify(icons)},stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
 import {mountTradingShell} from './packages/ui/src/index'
 const now=Date.now()
 const items=['BTC','ETH','SOL','XRP','DOGE','HYPE','BTC','ETH','SOL'].map((symbol,i)=>{
 const mark=[95412,2905,188.27,2.7,0.12,8,95412,2905,188.27][i]
 const net=[8.92,-4.18,14.2][i%3],watch=i>=3&&i<=5
 return {id:'qa'+i,rev:1,kind:watch?'alert':['grid','dca','recurring'][i%3],state:i>=6?'已结束':'运行中',fields:{symbol,source:i%2?'binance':'hyperliquid',market:'perp',lower:mark*.95,upper:mark*1.04,amount:200,metric:watch?'price':undefined,value:mark*.86,compare:'below',times:12},preview:{kind:'crypto',tick:.01},observation:{price:mark,last:now},paper:watch?undefined:{net,mark,qty:.001,realized:net,floating:0,avg:mark,stop:mark*.90,fees:0,levels:[{price:mark*.98}]},next:i>=6?'已停止，模拟仓位已平':'按确认的策略条件执行。'}
 })
 const events=items.slice(0,6).map((r,n)=>({n,stamp:now-18000000*n,id:r.id,msg:r.fields.symbol+(n%2?' 条件已满足，仅发出提醒':' 模拟成交，已设置保护'),seen:false,count:1}))
 const call=async({op})=>op==='events'?(window.empty?{items:[],events:[]}:{items,events:window.singleNote?events.slice(0,1):events}):op==='paper'?{
 balance:{cash:10018.94,floating:0,locked:2800,available:7218.94},positions:items.slice(0,3).map(r=>({id:r.id,...r.fields,qty:.001,value:r.paper.mark*.001,floating:r.paper.floating})),
 curve:Array.from({length:40},(_,i)=>({stamp:now-i*60000,total:String(19-i/4+Math.cos(i))})),journal:{items:[]},events:[],fills:[]}: {items:[]}
 const view=async()=>({connections:[],snapshots:[],settings:{appearance:'system'}})
 mountTradingShell(document.getElementById('app'),{view,refresh:view},{portal:{strategy:call,status:async()=>'ready',open:async()=>{}},trade:async op=>op==='status'?[]:{strategies:window.archive?[{id:'demo123',symbol:'ETH',platform:'okx',state:'已结束',market:'perp',orders:[]}]:[]},productName:'MoneyAgent'})
 `}})
const browser=await chromium.launch({executablePath:process.env.MA_TEST_CHROMIUM,channel:'chromium',headless:true,chromiumSandbox:true,args:['--use-mock-keychain','--no-proxy-server','--disable-sync','--disable-component-update','--disable-background-networking']})
try{
 const page=await browser.newPage({viewport:{width:1160,height:800}})
 page.setDefaultTimeout(6500)
 await page.route('**/*',r=>r.abort())
 page.on('pageerror',e=>console.log(e.message.slice(0,160)))
 await page.route('https://qa.invalid/',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><html lang="zh"><div id="app"></div></html>'}))
 await page.goto('https://qa.invalid/')
 await page.addStyleTag({path:'packages/ui/src/material.css'})
 await page.addStyleTag({path:'packages/ui/src/style.css'})
 await page.addScriptTag({content:app.outputFiles[0].text})
 const btn=name=>page.getByRole('button',{name,exact:true})
 const capture=async n=>{
  const bytes=await page.screenshot({path:join(output,n+'-test.png')})
  if(!images)return
  const design=fs.readFileSync(join(images,fs.readdirSync(images).find(x=>x.startsWith('客户端_'+n+'_')&&x.endsWith('.png'))))
  const pair=await page.evaluate(async pics=>{
   const canvas=document.createElement('canvas');canvas.width=2320;canvas.height=800
   const c=canvas.getContext('2d');c.fillStyle='white';c.fillRect(0,0,2320,800)
   for(let i=0;i<2;i++){const a=new Image();a.src='data:image/png;base64,'+pics[i];await a.decode()
    const k=Math.min(1160/a.width,800/a.height);c.drawImage(a,1160*i,0,a.width*k,a.height*k)}
   return canvas.toDataURL().split(',')[1]
  },[design.toString('base64'),bytes.toString('base64')])
  fs.writeFileSync(join(output,n+'-pair.png'),Buffer.from(pair,'base64'))
 }
 const nav=async title=>page.locator('.tc-rail').getByRole('button',{name:title,exact:true}).click()
 const errors=[]
 page.on('pageerror',e=>errors.push(e.message))
 await nav('策略')
 await page.locator('.entry15').first().waitFor()
 assert(await btn('实盘').isDisabled()&&await btn('平台模拟').isDisabled())
 for(const [n,tab] of [['06','交易策略'],['08','盯盘提醒'],['09','已结束'],['17','资产'],['10','记录']]){
  if(['17','10'].includes(n))await nav(tab);else await btn(tab).click()
  if(n==='17'){await page.locator('.holdings15').waitFor();assert.equal(await page.locator('.holdings15 tbody tr').count(),3)}
  else{
   const list=page.locator('.ma-list>div').first(),detail=page.locator('.ma-list>section').first()
   await list.waitFor();await detail.waitFor()
   const l=await list.boundingBox(),d=await detail.boundingBox()
   console.log(n,[l.x,l.y,l.width,l.height,d.x,d.y,d.width,d.height])
   assert(l.x+l.width<=d.x&&l.y<600&&d.y<600)
   const selected=page.locator('.entry15[aria-pressed=true]')
   const style=await selected.evaluate(el=>[getComputedStyle(el).boxShadow,getComputedStyle(el).borderRadius])
   assert(style[0].includes('3px')&&style[1]==='0px',JSON.stringify(style))
   if(n!=='10')assert.equal(await page.locator('.scale15').count(),3)
   if(n==='08')assert((await list.innerText()).includes('还差'))
   if(n==='09')assert((await detail.innerText()).includes('已结束策略合计'))
   if(n==='10')assert((await detail.innerText()).includes('是否需要处理'))
   assert.equal(await page.locator('.v7-performance').count(),n==='06'?1:0)
  }
  assert.equal(await page.locator('.tc-main').evaluate(e=>e.scrollWidth-e.clientWidth),0)
  await capture(n)
 }
 await page.locator('.v73-bell').click()
 assert.equal(await page.locator('.v73-notes>button').first().locator('strong+span+small').count(),1)
 await page.screenshot({path:join(output,'notifications.png')})
 await page.keyboard.press('Escape')
 await page.evaluate(()=>{window.empty=true})
 await page.getByText('还没有事件',{exact:true}).waitFor()
 await page.locator('.v73-health').getByText('暂无订阅').or(page.getByText('暂无订阅',{exact:true})).first().waitFor()
 await capture('26')
 const inbox=page.locator('.v73-bell')
 await page.locator('.v73-bell[aria-label="通知，未读 0"]').waitFor()
 await page.evaluate(()=>{window.empty=false;window.archive=true;window.singleNote=true})
 await page.locator('.v73-bell[aria-label="通知，未读 1"]').waitFor()
 const notify=detail=>page.evaluate(detail=>window.dispatchEvent(new CustomEvent('ma-notice',{detail})),detail)
 await nav('策略')
 await page.locator('#order-demo123').waitFor()
 await notify('qa4')
 await page.locator('.entry15[aria-pressed=true]').filter({hasText:'DOGE'}).waitFor()
 await notify('order-demo123')
 await page.locator('#order-demo123').waitFor()
 assert.equal(await inbox.getAttribute('aria-label'),'通知，未读 1')
 console.log('PASS badge 0 to 1, paper alert from platform page and platform order from paper page')
 assert.deepEqual(errors,[])
 console.log('PASS 1160 × 800 strategy, alerts, ended, paper holdings, timeline, notifications, empty and disabled environments')
}finally{await browser.close()}
