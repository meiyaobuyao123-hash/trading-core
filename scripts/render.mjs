// 把客户端每一页渲染出来，和设计稿左右并排，并检查文字、同行、左右排布。
// 只用样例数据，不连网，不读本机的账户、Key 和数据库。
//
// 用法（在任意目录）：
//   node render.mjs --core <trading-core目录> --client <trading-agent-deepseek目录> --design <设计稿的“图片”目录> --out <输出目录> [--only 06,07]
// 可以用环境变量 CHROME 指定浏览器文件，不指定就用 Playwright 自带的或本机 Chrome。
//
// 界面改版后，样例数据的字段或打开步骤可以跟着改；CHECKS 和 look 里的检查项不能删、不能放宽。
// look 只查肉眼能直接发现的错误：按钮没有样式、系统自带控件、文字重叠、看不清、贴边、被裁掉。设计稿自己的 35 页用同一套规则检查，结果是 0 处。
import {createRequire} from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const arg=n=>{const i=process.argv.indexOf('--'+n);return i<0?undefined:process.argv[i+1]}
const core=path.resolve(arg('core')),client=path.resolve(arg('client')),design=path.resolve(arg('design')),out=path.resolve(arg('out')),only=arg('only')?.split(',')
const require=createRequire(core+'/package.json')
const {chromium}=require('@playwright/test'),{build}=require('esbuild')
const base=client+'/desktop/frontend',tmp=fs.mkdtempSync(path.join(os.tmpdir(),'ma-ui-'))
fs.mkdirSync(out,{recursive:true})
const icons={},iconDir=core+'/packages/ui/src/platform'
for(const f of fs.readdirSync(iconDir))if(/^[a-z]+\.(png|ico)$/.test(f))icons[f.split('.')[0]]='data:image/'+(f.endsWith('.ico')?'x-icon':'png')+';base64,'+fs.readFileSync(path.join(iconDir,f)).toString('base64')
fs.writeFileSync(tmp+'/core.js','export const invoke=(n,p)=>window.__TAURI_INTERNALS__.invoke(n,p)')
await build({bundle:true,format:'esm',loader:{'.woff2':'dataurl','.png':'dataurl'},define:{MA_PLATFORM_ICONS:JSON.stringify(icons),'process.env.NODE_ENV':'"production"'},entryPoints:[core+'/packages/ui/src/index.tsx'],outfile:tmp+'/ui.js',platform:'browser',logLevel:'error'})
await build({entryPoints:[base+'/entitlement.ts'],outfile:tmp+'/gate.js',alias:{'@tauri-apps/api/core':tmp+'/core.js'},format:'iife',globalName:'gate',bundle:true,platform:'browser',logLevel:'error'})
fs.writeFileSync(tmp+'/style.css',['material','style'].map(n=>core+'/packages/ui/src/'+n+'.css').filter(f=>fs.existsSync(f)).map(f=>fs.readFileSync(f,'utf8')).join('\n'))
function mock(mountTradingShell){
 const q=new URLSearchParams(location.search),stamp=Date.now(),D=86400000,ago=stamp-6*D
 window.mode=q.get('lic')||'ACTIVE'
 const lic=()=>({state:window.mode,activatedAt:stamp-65*D,deadline:q.has('perm')?null:stamp+(+q.get('left')||300)*D,offlineUntil:stamp+28*D,online:true,versions:['0.14.1','0.14.0']})
 window.__TAURI_INTERNALS__={invoke:async(n,p)=>{if(n==='trading'&&p?.request?.input?.op==='history')return {strategies:[],orders:[]};if(n==='trading'&&p?.request?.input?.op==='events')return {items:[]};if(n==='authorization')return p?.op==='pendingActivation'?null:lic();throw Error('x')}}
 const conn=(id,alias,venue,kind)=>({id,alias,venue,kind,environment:'live',state:'connected',permission:{source:venue==='hyperliquid'?'address':'api',withdraw:venue==='hyperliquid'?'not_applicable':false,verified:true},checkedAt:stamp-60000})
 const connected=q.has('conn')
 const records=connected?[conn('HL1','Hyperliquid 主账户','hyperliquid','perpetual'),conn('BN1','币安现货','binance','spot')]:[]
 const snaps=connected?[{connectionId:'HL1',fetchedAt:stamp-20000,balances:[{asset:'USDC',total:'12400',net:'12400',free:'8730',used:'3670',debt:'0'}],quoteTotals:[{currency:'USDC',amount:'12400'}],estimate:{valueUsdt:'12396.6',excluded:[],sources:[]},warnings:[],
  positions:[{market:'ETH',side:'long',markPrice:'3318',quantity:'1.8',entryPrice:'3300',liquidationPrice:'2760',marginMode:'isolated',leverage:'5',unrealizedPnl:'32.4'},{market:'BTC',side:'short',markPrice:'97200',quantity:'0.05',entryPrice:'98000',liquidationPrice:'121000',marginMode:'cross',leverage:'3',unrealizedPnl:'40'}],
  orders:[{market:'ETH',price:'3190',quantity:'0.2',remaining:'0.2',type:'LIMIT',side:'BUY',status:'OPEN',createdAt:stamp-3600000}]},
  {connectionId:'BN1',fetchedAt:stamp-20000,balances:[{asset:'BTC',total:'0.12',net:'0.12',free:'0.12',used:'0',debt:'0'},{asset:'USDT',total:'3100',net:'3100',free:'3100',used:'0',debt:'0'}],quoteTotals:[],estimate:{valueUsdt:'14764',excluded:[],sources:[]},warnings:[],positions:[],orders:[]}]:[]
 const view=async()=>({settings:{appearance:'system'},connections:structuredClone(records),snapshots:snaps})
 const fields={source:'hyperliquid',symbol:'ETH',market:'perp',direction:'long',lower:3000,upper:3600,grids:15,amount:1200,leverage:2,lowerStop:2880}
 const src=f=>Object.fromEntries(Object.keys(f).map((k,i)=>[k,['用户原话','AI 建议','默认'][i%3]]))
 const preview={notional:2400,capital:1200,mark:'3318',worst:'211.70',netPct:[.3,.6],liquidation:1890,monthlyFunding:4.2}
 const lv=[3040,3080,3120,3160,3200,3240,3280].map(price=>({price,side:1})).concat([3360,3400,3440,3480,3520,3560].map(price=>({price,side:-1})))
 const strategy={id:'grid-001',rev:1,kind:'grid',state:'运行中',fields,sources:src(fields),created:ago,preview,warnings:[],next:'等待价格穿过下一格',paper:{avg:3300,mark:3318,qty:.72,stop:2880,realized:52,floating:18,net:66,funding:-1,fees:3,orderCount:13,levels:lv}}
 const f2={source:'hyperliquid',symbol:'SOL',market:'spot',amount:50,every:'week',weekday:1,time:'09:30',times:12}
 const s2={id:'rec-002',rev:1,kind:'recurring',state:'运行中',fields:f2,sources:src(f2),created:ago,preview:{},warnings:[],next:'下次周一 09:30 买入 50 USDC',paper:{index:3,avg:188,mark:192.4,qty:.8,realized:0,floating:3.5,net:3.2,funding:0,fees:.3,orderCount:0,levels:[]}}
 const f3={source:'binance',symbol:'BTC',market:'perp',trailPct:4,leverage:1}
 const s3={id:'tr-003',rev:1,kind:'trailing',state:'已暂停',fields:f3,sources:src(f3),created:ago,preview:{kind:'crypto'},warnings:[],next:'已暂停，保护止损仍在',paper:{avg:98000,mark:97200,qty:.02,stop:94080,realized:0,floating:-16,net:-17.5,funding:0,fees:1.5,orderCount:0,levels:[]}}
 const al=(id,f,obs,next)=>({id,rev:1,state:'运行中',kind:'alert',created:ago,fields:{market:'perp',...f},sources:{},preview:f.source==='binance'?{kind:'crypto'}:{},observation:obs,next,warnings:[]})
 const a1=al('alert-001',{source:'hyperliquid',compare:'above',symbol:'BTC',metric:'price',value:100000},{price:97200,last:stamp-3000},'价格超过 100,000 USDC 时提醒')
 const a2=al('alert-002',{source:'同花顺',compare:'below',symbol:'600519',metric:'price',value:1400,market:'cn_stock'},{price:1462.5,last:stamp-60000},'跌破 1,400 元时提醒')
 const a3=al('alert-003',{source:'binance',compare:'above',symbol:'ETHUSDT',metric:'change_24h',value:5},null,'24 小时涨幅超过 5% 时提醒')
 const end=[{...strategy,state:'已结束',id:'fin-1',ended:stamp-D,next:'达到止盈，自动结束',paper:{...strategy.paper,qty:0,orderCount:0,levels:[]}},{...a1,id:'fin-2',state:'已结束',fields:{...a1.fields,symbol:'SOL',value:210},next:'已触发一次',lastTrigger:stamp-D}]
 const items=q.has('empty')?[]:[strategy,s2,s3,a1,a2,a3,...end]
 const f4=q.has('single')?{source:'binance',kind:'single',action:'open_long',symbol:'ETH',market:'perp',amount:98.6,leverage:1,orderType:'limit',limitPrice:2900,stopLossPrice:2750}:{source:'hyperliquid',symbol:'ETH',market:'perp',direction:'long',lower:3000,upper:3600,grids:15,amount:1200,leverage:2,lowerStop:2880}
 const draft={...strategy,id:'draft',paper:null,...(q.has('single')?{kind:'order',executionPlatform:'binance',preview:{capital:98.6,notional:98.6,mark:2905,worst:'5.66',stopPrice:2750,kind:'crypto'}}:{}),state:'待确认',fields:f4,sources:src(f4),next:'确认后只在模拟盘运行。'}
 const events=q.has('empty')?[]:[['alert-001','BTC 条件已满足，没有下单',.5,0],['grid-001','模拟成交 · ETH 买入 0.024',1.2,0],['tr-003','币安行情中断',3,0],['tr-003','币安行情已恢复',2.8,1],['rec-002','模拟成交 · SOL 买入 0.26',26,1],['grid-001','模拟成交 · ETH 卖出 0.024',28,1]].map(([id,msg,h,seen],n)=>({n:n+1,id,msg,stamp:stamp-h*3600000,seen:!!seen,count:n===0?3:1}))
 const fills=q.has('empty')?[]:Array.from({length:9},(_,i)=>({id:'f'+i,stamp:stamp-i*2.6*3600000,strategy:i%4===3?'rec-002':'grid-001',detail:{coin:i%4===3?'SOL':'ETH',side:i%2?'卖出':'买入',qty:i%4===3?.26:.024,price:i%4===3?191.2:3280+i*12,fee:.03,reason:i%4===3?'定投第 '+(3-i%3)+' 次':'网格',source:'hyperliquid'}}))
 const jr=q.has('empty')?[]:[['BTC','long','待判定','价格上穿 98,000 且资金费率转正',98800],['ETH','long','正确','4 小时回踩均线后放量',3240],['SOL','short','错误','未平仓量下降',196]].map(([symbol,direction,state,basis,p],i)=>({id:'j'+i,symbol,direction,state,basis,confidence:'medium',days:3,invalidation:'跌破前低',start:{price:p,ratePct:'0.0012',oi:28400},last:state==='待判定'?undefined:{price:p*(state==='正确'?1.03:1.02)},created:stamp-(i+1)*D,due:stamp+(1-i)*D,next:state==='待判定'?'明天核对':'已核对'}))
 const paper={balance:{cash:10066,locked:1200,floating:18,available:8866},journal:{total:jr.length,judged:q.has('empty')?0:2,next:'判定满 20 条后显示正确率',items:jr},limits:{single:500,gross:4000,leverage:3,loss:200,count:8},events:q.has('empty')?[]:[{seq:1,stamp:stamp-3600000,kind:'网格',detail:'买入成交，挂出上一格卖单'}],fills,curve:q.has('empty')?[]:Array.from({length:900},(_,n)=>({stamp:stamp-(899-n)*1200000,total:String(Math.round(Math.sin(n/60)*20+n*84/899))}))}
 const card=q.get('card')
 const call=async({op})=>{
  if(op==='planView'||op==='planReview'){
   const sample={months:24,targets:[40,35,25],origins:['自定','自定','自定'],threshold:5,frequency:'每月',frequencySource:'自定',thresholdSource:'自定',drawdown:20,nextReview:Date.now()+86400000}
   const n=q.get('plan')
   if(n==='view')return {current:{...sample,estimated:11.8},reviews:[{at:stamp,total:'13420.60',actual:['51.2','40.1','8.7'],due:true}],evaluation:{at:stamp,available:true,total:'13420.60',over:[0,2],diff:['832.08','13.42','-845.50'],actual:['46.2','35.1','18.7'],rows:[{name:'BTC',value:'6200.32',id:'b',category:0},{name:'USDT',value:'4710.63',id:'u',category:1},{name:'网格',value:'2509.65',id:'s',category:2}]}}
   return n==='draft'?{draft:sample}:!n||n==='empty'?{}:{current:sample,reviews:[],evaluation:{available:false,missing:['缺少估价'],rows:n==='missing'?[{name:'待估值资产',id:'p',category:1}]:[]}}
  }
  if(q.has('offline')&&op==='events')throw Error('offline')
  if(op==='events')return {items:structuredClone(items),events}
  if(op==='list')return {items:q.has('draft')?[q.has('missing')?{...draft,state:'缺少信息',next:'请补充本金和止损',fields:{...f4,amount:undefined,lowerStop:undefined},preview:null}:draft,...items.filter(x=>x.paper&&x.state!=='已结束')]:[],cards:card?[{id:'p',source:card,name:'同花顺',connected:q.has('cardok')}]:[]}
  if(op==='paper')return paper
  if(op==='defaultSource')return {source:'hyperliquid'}
  if(op==='publicStatus')return ['spot','usdm','coin','options','alpha'].map(venue=>({venue,asOf:new Date(stamp).toISOString(),markets:{spot:400,bstocks:15,perp:500,tradfi:30,coin_m:20,options:90,alpha:500},stale:false}))
  return {items:[]}
 }
 const has=q.get('src')||''
 const acc=q.has('conn')?{opend:{configured:true,state:'已连接',at:new Date().toISOString(),items:[{ref:'a',suffix:'0031',env:'live',market:'HK',currency:1,balance:32000,orders:[],positions:[{symbol:'00700',name:'腾讯控股',qty:100,available:100,cost:410,price:425,value:42500,pnl:1500}]}]},fund:{state:'未连接'}}:{}
 const portal={ths:async()=>({state:has.includes('ths')?'ready':'empty',checked:new Date().toISOString()}),status:async()=>'ready',open:async()=>{},strategy:call,
  sources:async({op})=>op==='view'?acc:op==='privacy'?{enabled:true,securities:false,accounts:{}}:op==='inspect'?{options:[{ref:'a',env:'live',market:'HK',suffix:'0031'}]}:op==='scan'?{expires:Date.now()+90000}:op==='poll'?{state:'等待扫码'}:{ht:has.includes('ht')?'已连接':'未连接',quote:has.includes('futu')?'已连接，延迟未核实':'未连接',equity:'未连接',usage:{plan:'Free',used:12,limit:100}}}
 const pane=document.createElement('div');pane.style.cssText='position:absolute;inset:0;display:grid;place-content:center;color:#5a5f6a;font-size:14px';pane.textContent='DeepSeek 原对话区'
 const order=(id,purpose,state,filled='0',average='0')=>({id,purpose,symbol:'ETH',at:stamp-3600000,state,filled,average,fee:filled==='0'?'0':'0.05'})
 const plat=(id,state,orders,more={})=>({id,platform:'binance',market:'perp',local:false,environment:'demo',symbol:'ETH',stop:'3150',state,orders,...more})
 const history={budget:{used:'148.00',pnl:'-0.66',byVenue:{binance:'98.60',hyperliquid:'49.40'},remaining:'52.00'},unverified:false,halt:false,strategies:[
  plat('p1','运行中',[order('ma1','open','pending')]),plat('p2','运行中',[order('ma2','open','filled','0.034','3290'),order('ma3','protect','pending')],{symbol:'BTC',stop:'95000'}),
  plat('p3','已结束',[order('ma4','open','filled','0.5','190'),order('ma5','reduce','filled','0.5','196')],{symbol:'SOL',platform:'okx',market:'spot',stop:'180'})]}
 const trade=q.has('trade')?async(op)=>op==='readCaps'?{values:[50,200,20,1,3],ceilings:[500,2000,200,3,10]}:op==='status'?['hyperliquid','binance','okx','futu','fund'].map((platform,i)=>({platform,ready:i<3?['demo']:[],environments:i<2?['demo']:[]})):op==='history'?history:
  op==='preview'?{hash:'a'.repeat(64),platform:'binance',environment:'demo',symbol:'ETH',quantity:'0.034',price:'2900',stopLevel:'2750',stop:'平台标记价触发 2750',loss:'5.66 USDT',cost:'98.60 USDT',remaining:'101.40',summary:'开多 0.034，1 倍逐仓',maximum:'极端情况下可能损失全部逐仓本金和费用',quoteUntil:stamp+10000}:{ok:true}:undefined
 mountTradingShell(document.getElementById('trading-shell'),{view,refresh:view,cancel:async()=>{},validate:async input=>({id:'d',input,permission:{source:'address',withdraw:false,verified:true}}),save:view},{portal,trade,agentPane:pane,productName:'MoneyAgent',testNotification:async()=>{},authorization:async()=>lic(),openGuide:()=>{},openAgentSettings:()=>{}})
 if(q.has('gate'))gate.showLicenseGate()
}
const nav=n=>async p=>p.locator('.tc-rail [aria-label="'+n+'"],nav [aria-label="'+n+'"]').first().click()
const hit=(...names)=>async p=>{for(const n of names){const b=p.getByRole('button',{name:n,exact:true}).or(p.getByRole('tab',{name:n,exact:true})).first();if(await b.count()){await b.click();return}}throw Error('找不到按钮 '+names.join(' / '))}
const tab=n=>async p=>p.locator('button,[role=tab]').filter({hasText:n}).first().click()
const seq=(...f)=>async p=>{for(const x of f){await x(p);await p.waitForTimeout(250)}}
// 编号: [设计稿编号, 地址参数, 打开步骤]
const planPage=seq(nav('资产'),hit('资产规划'))
const SCENES={
 '36':['36','plan=view',planPage],
 '37a':['37','plan=draft',planPage],
 '37b':['37','plan=view',seq(planPage,hit('添加手工资产'))],
 '37c':['37','plan=empty',planPage],
 '37d':['37','plan=missing',planPage],
'02':['02','draft'],'03':['03','draft',async p=>p.getByText('行情来源').first().click()],'04':['04','card=ths'],
'05a':['05','draft',tab('运行中')],'05b':['05','draft&missing'],
'06':['06','',nav('策略')],'07':['07','',seq(nav('策略'),hit('详情','查看详情'))],'08':['08','',seq(nav('策略'),tab('盯盘提醒'))],'09':['09','',seq(nav('策略'),tab('已结束'))],
'10':['10','',nav('记录')],'11':['11','',seq(nav('记录'),hit('成交','模拟成交'))],'12':['12','',seq(nav('记录'),hit('我的判断','判断'))],
'13':['13','',nav('连接')],'14':['14','conn&src=ths,futu',nav('连接')],'15':['15','',seq(nav('连接'),async p=>{const a=p.getByRole('button',{name:'添加连接',exact:true});if(await a.count())await a.first().click();else{await p.getByRole('button',{name:'填写 Key',exact:true}).first().click();await p.waitForTimeout(250);await p.getByRole('button',{name:'上一步',exact:true}).click()}})],
'17':['17','',nav('资产')],'18':['18','',seq(nav('资产'),hit('实盘','真实账户'))],'19':['19','conn',seq(nav('资产'),hit('实盘','真实账户'))],
'20':['20','',seq(nav('策略'),async p=>p.locator('button[aria-label^="通知"]').first().click())],
'21':['21','trade',seq(nav('设置'),hit('限额'))],'22':['22','trade',seq(nav('设置'),hit('通用'))],'23':['23','trade',seq(nav('设置'),hit('授权'))],'24':['24','trade',seq(nav('设置'),hit('关于'))],
'25':['25','',seq(nav('策略'),async p=>p.getByRole('button',{name:'停止',exact:true}).last().click())],
'26a':['26','empty',nav('策略')],'26b':['26','offline',nav('策略')],
'27':['27','gate&lic=UNACTIVATED'],'28a':['28','gate&lic=EXPIRED'],'28b':['28','gate&lic=OTHER_MAC'],'28c':['28','gate&lic=DAMAGED'],
'31a':['31','left=6',nav('策略')],'31b':['31','lic=STALE',nav('策略')],
'06p':['06','trade',seq(nav('策略'),hit('平台模拟'))],
'32':['32','trade',nav('设置')],'34':['34','trade&draft&single',async p=>{const b=p.getByRole('button',{name:'核对平台模拟单',exact:true});if(await b.count())await b.click()}],'33':['33','trade',seq(nav('设置'),hit('开通'))]}
// see：不滚动就要看到；no：整页不能出现；row：在同一行；beside：前一个整个在后一个左边
const CHECKS={
 // 资产规划是一个页面，不是弹窗。bars 是刻度条的数量：36 有“目标”“现在”两条，草稿有一条
 '36':{page:true,bars:2,see:['资产规划','纳入规划的资产','USDT 估算','目标','现在','目标与现在','归类设置','偏离','到目标的差额','核心持仓','稳健资产','策略仓位','复核结果','标记为已处理','重新核对','方案','修改','期限','回撤上限','按历史估算','复核记录'],no:['关闭','待核对'],row:[['标记为已处理','重新核对']],beside:[['归类设置','复核结果']]},
 '37a':{page:true,bars:1,see:['配置方案','待确认','期限','回撤上限','各类比例','按历史估算','偏离提醒','放弃','修改','确认方案'],no:['关闭'],row:[['放弃','修改','确认方案']]},
 '37b':{page:true,see:['归类设置','每项资产只属于一类','不纳入','添加手工资产','保存'],no:['关闭'],row:[['添加手工资产','保存']]},
 '37c':{page:true,see:['还没有方案','首次使用','在对话中开始','自己填写'],no:['关闭'],row:[['在对话中开始','自己填写']]},
 '37d':{page:true,see:['暂时不能核对','数据不全','已取到','缺少','上次完整核对','本次不计入'],no:['关闭']},
'02':{see:['ETH 网格','模拟盘','最坏亏损','本金','行情来源','放弃','修改','确认启动'],no:['改为现货','去聊天里改','金额单位 USDC'],row:[['放弃','修改','确认启动']]},
'03':{see:['Hyperliquid 永续','币安永续','启动后不能更换来源']},
'04':{see:['连接同花顺','行情 Key','连接后，Agent 可以查询','查看申请说明','暂不连接','填写 Key'],row:[['暂不连接','填写 Key']]},
'05a':{see:['ETH 网格','暂停','停止','详情','查看全部策略'],no:['第 1 版']},
'05b':{see:['已完成','还需','待补充','放弃'],no:['去聊天里改']},
'06':{see:['平台模拟','总盈亏','已用本金','交易策略','盯盘提醒','已结束','全部市场','全部暂停','新建策略','收益构成','详情','暂停','停止'],no:['账户余额','行情状态','模拟策略总盈亏'],row:[['交易策略','全部市场','全部暂停']],beside:[['SOL 定投','收益构成']]},
'07':{see:['修改','暂停','停止','总盈亏','价格与成交','收益构成','参数','经过'],no:['返回策略','启动时间'],row:[['修改','暂停','停止']],beside:[['价格与成交','收益构成']]},
'08':{see:['BTC 涨至 100,000','还差','触发价','新建提醒','停用'],no:['总盈亏','全部暂停','cn_stock','change_24h'],beside:[['BTC 涨至 100,000','触发价']]},
'09':{see:['已结束策略合计','以相同参数新建'],no:['已用本金','标记价','新建提醒'],beside:[['ETH 网格','已结束策略合计']]},
'10':{see:['我的判断','导出 CSV','今天','发生了什么','系统处理','是否需要处理'],no:['策略过程','事件说明'],beside:[['今天','发生了什么']]},
'11':{see:['成交分布','成交原因','成交来源','导出 CSV'],no:['grid-001','近 28 小时','导出当前成交'],beside:[['成交分布','成交来源']]},
'12':{see:['已记录','已有结果','判断正确','距可统计胜率','依据','把握','到期'],no:['正确率'],beside:[['已记录','依据']]},
'13':{see:['已内置','行情与数据','账户与资产','Agent 可以使用','Key 的保管'],no:['刷新','隐私与权限','不能下单'],beside:[['已内置','Agent 可以使用']]},
'14':{see:['已连接','可添加','允许 Agent 查看资产','断开连接'],no:['最近检查','只读连接 · 提现权限'],beside:[['可添加','断开连接']]},
'15':{see:['选择平台','申请 Key','安全输入','自动检查','开始使用','含提现权限的 Key','取消','上一步','下一步'],row:[['取消','上一步','下一步']]},
'17':{see:['模拟资产','可用','策略占用','累计盈亏','持仓','市值 USDC','查看真实资产','切换至实盘'],no:['全部暂停','已用本金']},
'18':{see:['连接账户后查看资产','模拟盘正在运行','连接后显示','查看模拟资产'],no:['测试网','不能下单'],beside:[['连接账户后查看资产','模拟盘正在运行']]},
'19':{see:['可换算资产','未实现盈亏','余额','普通挂单'],no:['测试网','净额','负债','估算总值'],beside:[['余额','普通挂单']]},
'20':{see:['全部已读','今天','昨天','查看全部记录'],no:['全部标为已读','仅通知，未下单']},
'21':{see:['实盘最多投入','单日最多亏损','最多同时运行','单笔最大金额','总投入上限','最大杠杆','单日最大亏损','同时运行的策略','还原','保存限额'],no:['参考限额','重置模拟盘','账户隐私'],row:[['还原','保存限额']]},
'22':{see:['默认行情来源','美股','港股','A 股','基金','紧急事件','重要事件','提醒方式','资产刷新','模拟盘','网页版','模型'],no:['时区','授权正常','数据源'],beside:[['默认行情来源','紧急事件']]},
'23':{see:['剩余有效期','设备与账户','核对范围','立即核对'],no:['数据源','行情来源'],beside:[['设备与账户','核对范围']]},
'24':{see:['运行信息','支持','本机服务','用户协议','隐私政策','风险说明','开源许可'],no:['数据源'],beside:[['运行信息','支持']]},
'25':{see:['停止 ETH 网格','停止并保留持仓','停止并平仓','停止策略'],no:['确认停止'],row:[['取消','停止策略']]},
'26a':{see:['暂无策略','开始对话'],no:['没有符合条件的策略']},
'26b':{see:['本机服务已停止','重新连接']},
'27':{see:['激活 MoneyAgent','激活','购买授权码','找回授权码']},
'28a':{see:['授权已到期','续费','输入其他授权码'],no:['支持直接粘贴']},
'28b':{see:['授权码已绑定其他设备','购买授权码','输入其他授权码'],no:['支持直接粘贴']},
'28c':{see:['安装包校验失败','去官网下载'],no:['支持直接粘贴']},
'31a':{see:['剩余 6 天','到期后停止开仓','续费'],row:[['剩余 6 天','续费']]},
'31b':{see:['离线超过 30 天','立即核对'],row:[['离线超过 30 天','立即核对']]},
'06p':{see:['总盈亏','已用本金','交易策略','已结束','ETH','BTC','暂停','停止','全部暂停'],no:['开仓 · 等待成交','账户余额'],beside:[['BTC','停止']]},
'32':{see:['已开通','占用本金','今日盈亏','停用全部交易','管理'],no:['发送测试通知','时区','数据源'],row:[['占用本金','今日盈亏']]},
'34':{see:['平台模拟','最坏亏损','98.60','下单平台','数量','止损','有效期','确认后剩余额度','放弃','修改','确认下单'],no:['确认启动模拟盘','核对平台模拟单','去聊天里改','单笔名义'],row:[['放弃','修改','确认下单']]},
'33':{see:['开通交易','选择平台','自动检查','设置限额','试一单','取消','上一步','下一步'],row:[['取消','上一步','下一步']],beside:[['试一单','下一步']]}}
function inspect(rule){
 const all=[...document.querySelectorAll('body *')].filter(e=>!['SCRIPT','STYLE','OPTION'].includes(e.tagName)&&e.checkVisibility?.({visibilityProperty:true,opacityProperty:true}))
 const text=e=>(e.tagName==='SELECT'?e.selectedOptions[0]?.text??'':e.innerText??'').replace(/\s+/g,' ')
 const shown=e=>{const r=e.getBoundingClientRect();if(r.width<2||r.height<2||r.left<0||r.top<0||r.right>innerWidth+1||r.bottom>innerHeight+1)return false
  const t=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return !!t&&(e.contains(t)||t.contains(e))}
 // 文字可能拆在几个标签里，取包含它的最小元素
 const find=(t,view)=>{const list=all.filter(e=>text(e).includes(t)&&(e.tagName==='SELECT'||![...e.children].some(c=>text(c).includes(t))));return view?list.filter(shown):list}
 const bad=[],box=t=>find(t,true).map(e=>e.getBoundingClientRect())
 for(const t of rule.content??[])if(!find(t,false).length)bad.push('没找到“'+t+'”')
 for(const t of rule.see??[])if(!find(t,true).length)bad.push('第一屏看不到“'+t+'”')
 for(const t of rule.no??[])if(find(t,false).length)bad.push('不该出现“'+t+'”')
 for(const r of rule.row??[]){const b=r.map(box);if(b.some(x=>!x.length)||!b[0].some(a=>b.slice(1).every(o=>o.some(z=>Math.abs((z.top+z.bottom)-(a.top+a.bottom))<=16))))bad.push('不在同一行：'+r.join('、'))}
 for(const [a,b] of rule.beside??[])if(!box(a).some(x=>box(b).some(y=>x.right<=y.left+1)))bad.push('“'+a+'”应当在“'+b+'”左边，同一屏')
 if(rule.page&&document.querySelector('dialog[open]'))bad.push('应当是页面，现在是弹窗')
 if(rule.bars){ // 一条刻度至少 40 根，每根宽不超过 6，高不小于 10
  const n=all.filter(e=>[...e.children].filter(c=>{const r=c.getBoundingClientRect();return r.width>0&&r.width<=6&&r.height>=10}).length>=40).length
  if(n<rule.bars)bad.push('刻度条应有 '+rule.bars+' 条，现在 '+n+' 条')
 }
 if(rule.frame){ // 公共框架：左侧导航 84 宽，页标题 18 号，从 84 开始，最小字号 12
  const near=(a,b,d=2)=>Math.abs(a-b)<=d,nav=document.querySelector('nav,.rl')?.getBoundingClientRect(),h=document.querySelector('h1'),r=h?.getBoundingClientRect()
  if(!nav||!near(nav.width,84))bad.push('左侧导航宽 '+Math.round(nav?.width??0)+'，应为 84')
  if(!h||getComputedStyle(h).fontSize!=='18px'||!near(r.left,84,4))bad.push('页标题 '+(h?getComputedStyle(h).fontSize+'，左边距 '+Math.round(r.left):'没有')+'，应为 18px、84')
  const small=all.filter(e=>[...e.childNodes].some(n=>n.nodeType===3&&n.data.trim())&&shown(e)&&parseFloat(getComputedStyle(e).fontSize)<11).length
  if(small)bad.push(small+' 处文字小于 11 号')
 }
 if(document.documentElement.scrollWidth>innerWidth+1)bad.push('整页可以左右滚动')
 if(/NaN|undefined|Invalid Date/.test(document.body.innerText))bad.push('出现 NaN 或 undefined')
 return bad
}
// 外观检查：不看内容，只看肉眼能直接发现的错误。设计稿自己的 35 页用同一套规则检查，结果是 0 处。
function look(root,W,H){
 const bad=[],all=[...root.querySelectorAll('*')].filter(e=>!['SCRIPT','STYLE','OPTION'].includes(e.tagName)&&e.checkVisibility?.({visibilityProperty:true,opacityProperty:true}))
 const css=e=>getComputedStyle(e),rgb=s=>{const m=s.match(/rgba?\(([^)]+)\)/);if(!m)return null;const v=m[1].split(/[,\s/]+/).filter(Boolean).map(Number);return v.length<4?[...v,1]:v}
 const inside=r=>r.width>1&&r.height>1&&r.left>=0&&r.top>=0&&r.right<=W+1&&r.bottom<=H+1
 const top=(r,e)=>{const t=root.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return !!t&&(e.contains(t)||t.contains(e))}
 const name=t=>'“'+t.replace(/\s+/g,' ').trim().slice(0,14)+'”'
 // 每一段文字的实际位置
 const texts=[]
 for(const e of all)for(const n of e.childNodes)if(n.nodeType===3&&n.data.trim()){const g=document.createRange();g.selectNodeContents(n);for(const r of g.getClientRects())if(inside(r)&&r.width>3&&top(r,e))texts.push({e,r,t:n.data})}
 const parents=e=>{const a=[];for(let x=e;x&&x.nodeType===1;x=x.parentElement)a.push(x);return a}
 const painted=e=>{const c=css(e),b=rgb(c.backgroundColor);if(c.backgroundImage.includes('gradient')){const g=(c.backgroundImage.match(/rgba?\([^)]+\)/g)??[]).map(rgb).filter(v=>v[3]>.6);if(g.length)return g.at(-1)}
  return b&&b[3]>.6?b:null}
 const say=(title,list)=>{const u=[...new Set(list)];if(u.length)bad.push(title+' '+u.length+' 处：'+u.slice(0,6).join('、'))}
 // 1 按钮和标签没有样式，看上去就是一行字
 say('按钮没有样式',all.filter(e=>e.tagName==='BUTTON'&&/[\u4e00-\u9fff]/.test(e.innerText??'')&&!e.querySelector('svg,img')&&e.children.length<2).filter(e=>{const r=e.getBoundingClientRect(),c=css(e),b=rgb(c.backgroundColor),k=rgb(c.color);if(!inside(r)||!top(r,e))return false
  return(!b||b[3]<.05)&&c.backgroundImage==='none'&&c.boxShadow==='none'&&parseFloat(c.borderTopWidth)<.5&&parseFloat(c.borderBottomWidth)<.5&&parseFloat(c.paddingLeft)<7&&!(k&&k[2]>k[0]+60)}).map(e=>name(e.innerText)))
 // 2 系统自带的下拉框和滑块
 say('系统自带的下拉框',all.filter(e=>e.tagName==='SELECT'&&css(e).appearance!=='none'&&inside(e.getBoundingClientRect())).map(e=>name(e.selectedOptions[0]?.text??'')))
 say('系统自带的滑块',all.filter(e=>e.tagName==='INPUT'&&e.type==='range'&&css(e).appearance!=='none'&&inside(e.getBoundingClientRect())).map(e=>name(e.getAttribute('aria-label')??'滑块')))
 // 3 文字压在文字或图形上
 const hit=(a,b,d)=>Math.min(a.right,b.right)-Math.max(a.left,b.left)>d&&Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>d
 const over=[];for(let i=0;i<texts.length;i++)for(let j=i+1;j<texts.length;j++){const a=texts[i],b=texts[j];if(a.e!==b.e&&hit(a.r,b.r,Math.min(a.r.height,b.r.height)*.45))over.push(name(a.t)+'和'+name(b.t))}
 const shapes=all.filter(e=>e.tagName==='svg'||e.tagName==='I'&&!e.innerText?.trim()).filter(e=>!e.closest('button,label,input')).map(e=>({e,r:e.getBoundingClientRect()})).filter(x=>inside(x.r)&&x.r.height>=4&&x.r.width>1)
 for(const a of texts){if(a.e.closest('svg'))continue;const box=parents(a.e).find(painted),n=shapes.filter(s=>(!box||box.contains(s.e))&&!s.e.contains(a.e)&&!a.e.contains(s.e)&&hit(a.r,s.r,1)&&Math.min(a.r.bottom,s.r.bottom)-Math.max(a.r.top,s.r.top)>a.r.height*.35);if(n.length)over.push(name(a.t)+'和图形')}
 say('文字重叠',over)
 // 4 文字颜色和背景太接近
 const lum=c=>{const f=c.slice(0,3).map(v=>(v/=255)<=.03928?v/12.92:((v+.055)/1.055)**2.4);return .2126*f[0]+.7152*f[1]+.0722*f[2]}
 say('文字看不清',texts.filter(x=>{if(x.e.closest('svg,[disabled],[aria-disabled=true]'))return false;const k=rgb(css(x.e).color),b=parents(x.e).map(painted).find(Boolean)??[255,255,255,1];if(!k)return false
  const m=k.slice(0,3).map((v,i)=>v*k[3]+b[i]*(1-k[3])),p=lum(m)+.05,q=lum(b)+.05;return Math.max(p,q)/Math.min(p,q)<2.6}).map(x=>name(x.t)))
 // 5 文字贴着卡片的边
 say('文字贴边',texts.filter(x=>{if(x.e.closest('svg'))return false;const c=parents(x.e).slice(0).find(e=>{const s=css(e);return painted(e)&&parseFloat(s.borderTopLeftRadius)>=12&&e.getBoundingClientRect().height>90});if(!c)return false;const r=c.getBoundingClientRect();return x.r.left-r.left<7||r.right-x.r.right<7||x.r.top-r.top<3}).map(x=>name(x.t)))
 // 6 文字被裁掉
 say('文字被裁掉',all.filter(e=>{const s=css(e);return e.innerText?.trim()&&[...e.childNodes].some(n=>n.nodeType===3&&n.data.trim())&&s.overflowX!=='visible'&&s.textOverflow!=='ellipsis'&&e.scrollWidth>e.clientWidth+2&&inside(e.getBoundingClientRect())}).map(e=>name(e.innerText)))
 // 7 标签下面的横线是弯的
 say('标签下划线是弯的',all.filter(e=>{const c=css(e);return e.innerText?.trim()&&parseFloat(c.borderBottomWidth)>=1.5&&parseFloat(c.borderTopWidth)<.5&&parseFloat(c.borderBottomLeftRadius)>2&&inside(e.getBoundingClientRect())}).map(e=>name(e.innerText)))
 return bad
}
const launch={args:process.getuid?.()===0?['--no-sandbox']:[]};if(process.env.CHROME)launch.executablePath=process.env.CHROME
const browser=await chromium.launch(launch).catch(()=>chromium.launch({channel:'chrome'}))
const root='https://mock.invalid',report=[],files=fs.readdirSync(design)
const drawing=n=>files.find(f=>f.normalize('NFC').startsWith('客户端_'+n+'_')&&f.endsWith('.png'))
const board=await browser.newPage()
for(const [id,[no,query,act]] of Object.entries(SCENES).sort(([a],[b])=>a.localeCompare(b))){
 if(only&&!only.includes(id))continue
 const p=await browser.newPage({viewport:{width:1160,height:800},locale:'zh-CN',timezoneId:'Asia/Shanghai',reducedMotion:'reduce'}),bad=[]
 p.setDefaultTimeout(4000);p.on('pageerror',e=>bad.push('脚本出错 '+e.message.slice(0,120)))
 await p.route('**/*',r=>{const u=new URL(r.request().url()),t=decodeURIComponent(u.pathname)
  if(u.origin!==root)return r.abort()
  if(t==='/app.js')return r.fulfill({contentType:'application/javascript',body:"import {mountTradingShell} from './pinned.js';"+fs.readFileSync(tmp+'/gate.js','utf8')+'\n;('+mock.toString()+')(mountTradingShell)'})
  if(t==='/pinned.js')return r.fulfill({contentType:'application/javascript',path:tmp+'/ui.js'})
  if(t==='/trading.css')return r.fulfill({path:tmp+'/style.css'})
  if(fs.existsSync(base+t)&&fs.statSync(base+t).isFile())return r.fulfill({path:base+t})
  return r.abort()})
 try{await p.goto(root+'/index.html?'+query);await p.waitForTimeout(600);if(act)await act(p);await p.waitForTimeout(500);await p.evaluate(()=>document.fonts.ready)}catch(e){bad.push('打不开：'+e.message.split('\n')[0].slice(0,120))}
 bad.push(...await p.evaluate(inspect,{...CHECKS[id],frame:/^(0[6-9]|1|2[0-4]|3[23])/.test(id)}))
 const eye=await p.evaluate('('+look.toString()+')(document,innerWidth,innerHeight)')
 const shot=await p.screenshot()
 for(const width of [1019,1440,1920]){
  await p.setViewportSize({width,height:800})
  await p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))))
  const layout=await p.evaluate(()=>({viewport:innerWidth,total:document.documentElement.scrollWidth}))
  if(layout.viewport!==width||layout.total>width)bad.push('横向滚动 '+width+'→'+layout.total)
  console.log('WIDTH',id,width,layout.total)
 }
 await p.close()
 const file=drawing(no),pics=[fs.readFileSync(path.join(design,file)),shot].map(b=>b.toString('base64'))
 const pair=await board.evaluate(async ({pics,title})=>{
  const im=await Promise.all(pics.map(async s=>{const i=new Image();i.src='data:image/png;base64,'+s;await i.decode();return i}))
  const h=800,w=im.map(i=>Math.round(i.width*Math.min(h/i.height,1160/i.width)*1)),c=document.createElement('canvas');c.width=w[0]+w[1]+30;c.height=h+44
  const x=c.getContext('2d');x.fillStyle='#fff';x.fillRect(0,0,c.width,c.height);x.font='600 20px sans-serif';x.fillStyle='#111';x.fillText('设计稿 '+title,8,29);x.fillStyle='#b42621';x.fillText('现在的界面',w[0]+38,29)
  im.forEach((i,n)=>x.drawImage(i,n?w[0]+30:0,44,w[n],i.height*w[n]/i.width));return c.toDataURL('image/png').split(',')[1]},{pics,title:file.replace(/^客户端_|\.png$/g,'')})
 fs.writeFileSync(path.join(out,'对照_'+id+'_'+file.replace(/^客户端_\d+_/,'')),Buffer.from(pair,'base64'))
 report.push({id,page:file.replace(/^客户端_|\.png$/g,''),bad,look:eye});console.log(bad.length||eye.length?'✗':'✓',id,file.replace(/^客户端_|\.png$/g,''),[...bad,...eye.map(t=>'外观：'+t)].map(t=>'\n   '+t).join(''))
}
await browser.close();fs.rmSync(tmp,{recursive:true,force:true})
// 系统自带的弹窗在 Mac 客户端里不会出现：confirm 永远返回 false，prompt 永远返回 null
const scan=d=>fs.readdirSync(d,{withFileTypes:true}).flatMap(f=>f.isDirectory()?scan(path.join(d,f.name)):/\.tsx?$/.test(f.name)?[path.join(d,f.name)]:[])
const popup=[...scan(core+'/packages/ui/src'),...scan(base)].flatMap(f=>fs.readFileSync(f,'utf8').split('\n').flatMap((l,i)=>/(?<![\w.])(?:window\.)?(?:prompt|alert)\(|window\.confirm\(|(?<![\w.])confirm\((?:'[^']*[\u4e00-\u9fff]|label)/.test(l)?[path.basename(f)+' 第 '+(i+1)+' 行']:[]))
report.push({id:'弹窗',page:'源码里的系统弹窗',bad:popup});console.log(popup.length?'✗':'✓','源码里的系统弹窗',popup.join('、'))
const ugly=report.filter(r=>r.look?.length),failed=report.filter(r=>r.bad.length||r.look?.length);fs.writeFileSync(path.join(out,'检查结果.json'),JSON.stringify(report,null,1))
console.log('\n共',report.length,'项，通过',report.length-failed.length,'，不通过',failed.length,'。其中外观有错',ugly.length,'页');process.exitCode=failed.length?1:0
