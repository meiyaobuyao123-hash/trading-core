import {mountTradingShell} from '../../packages/ui/src/index.tsx';
import {blank} from '../../packages/core/test/fixtures.ts';
let close;
window.renderReview=({id,state,web=false})=>{
 close?.();
 const host=document.createElement('div');
 host.id='trading-shell';
 document.body.replaceChildren(host);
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
 const stock={...alert,id:'S1',fields:{...alert.fields,source:'binance',symbol:'TSLAUSDT',regularHoursOnly:true,value:120},sources:{},warnings:[],preview:{kind:'stock',region:'us',session:'regular',mark:100},next:'仅在开盘时提醒'};
 const ended={...alert,id:'A2',state:'已结束',fields:{...alert.fields,symbol:'SOL',value:110},next:'已触发一次'};
 const events=[{n:1,msg:'ETH 行情已恢复',seen:0,stamp:now,count:1},{n:2,msg:'BTC 网格 · 模拟成交',seen:1,stamp:now-85000,count:1}];
 const accounts=['test','live'].map(env=>({suffix:'•• 1234',market:'港股',env,currency:1,balance:8000,orders:[],
 positions:[{symbol:'00700',name:'腾讯控股',qty:100,available:100,cost:310,price:325,value:32500,pnl:1500}]}));
 const portal={ths:async()=>({state:'empty'}),status:async()=>'ready',open:async()=>{},
 strategy:async ({op})=>{
  if(id===27&&op==='publicStatus'){
   if(state==='loading')return new Promise(()=>{});
   return ['spot','usdm','coin','options','alpha'].map((venue,i)=>({venue,asOf:new Date(now).toISOString(),markets:{spot:200,bstocks:15,perp:110,tradfi:30,coin_m:20,options:90,alpha:500},
    ...((state==='partial'&&i===0)||state==='failed'?{warning:'行情暂不可用',stale:true}:{stale:false})}))
  }
  if(id===28&&op==='list')return {items:[{...(state==='alert'?stock:alert),state:'待确认',sources:{},warnings:[],preview:state==='alert'?stock.preview:{mark:3200}}]};
  if(id===29&&op==='events')return {items:[stock,alert],events};
  if(op==='list')return {items:[1,2,15,17].includes(id)?[id===15?{...draft,kind:samples[+state||0][0],fields:samples[+state||0][1],preview:{mark:3200}}:draft]:[]};
  if(op==='events')return {items:id===19?[]:[active,alert,ended],events:id===19?[]:events};
  if(op==='paper')return {balance:{cash:10011,locked:2000,floating:16,available:8011,free:8011},limits:{single:1000,gross:9000,count:25,leverage:3,loss:100},journal:{total:1,judged:0,next:'不足 20 条',items:[{id:'J1',symbol:'ETH',direction:'long',state:'待结算',basis:'观察成交量变化',created:now,due:now+86400000,start:{price:3200},next:'等待结算'}]},fills:[{id:'F1',stamp:now,strategy:'G1',detail:{coin:'BTC',side:'买入',qty:'0.02',price:50000,fee:0.45,reason:'网格起始仓位'}}],events:[]};
  return {}
 },sources:async v=>v.op==='inspect'&&state?{options:[{ref:'option',env:'live',market:'HK',suffix:'1234'}]}:v.op==='scan'?{expires:Date.now()+90000}:v.op==='poll'?{state:state==='saved'?'等待核对保存':'等待扫码'}:v.op==='privacy'?{enabled:false,securities:false}:{opend:{configured:true,items:[...accounts,{...accounts[1],currency:2,balance:3210,market:'US',suffix:'•• 5678',positions:[]}],state:'已连接',at:now},fund:{items:[{name:'合成指数基金',value:5000,qty:2500,pnl:100,daily:5,navDate:'2026-12-25'}],state:'已连接',at:now},ht:'未连接',equity:'未连接'}};
 const agentPane=document.createElement('div');
 agentPane.textContent='隔离界面样本 · 未加载会话';
 if(web)portal.handoff=async()=>{window.handoffCount=(window.handoffCount??0)+1};
 close=mountTradingShell(host,{view:async()=>view,refresh:async()=>view,cancel:async()=>{}},{portal,agentPane,productName:'MoneyAgent',onPage:()=>{},onAgentLayout:()=>{},openAgentSettings:()=>{},openGuide:()=>{}})
};
