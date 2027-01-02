import {Entitlement} from '../packages/core/src/strategy/entitlement.js';
import {PublicCatalog} from './catalog-client.js';
import {fstatSync,existsSync} from 'node:fs';
import {Socket} from 'node:net';
import {Markets} from '../packages/core/src/market/index.js';
import {ensure} from '../packages/core/src/market/metrics.js';
import {parse,shape} from '../packages/core/src/market/common.js';
import {randomUUID} from 'node:crypto';
import {Queue} from './queue.js';
import {createInterface} from 'node:readline';
import {Book} from '../packages/core/src/strategy/book.js';
import {Strategy} from '../packages/core/src/strategy/engine.js';
import {active as draftKinds} from '../packages/core/src/strategy/validate.js';
import type {Fields} from '../packages/core/src/strategy/evidence.js';
const upgrading=()=>!!process.argv[2]&&existsSync(process.argv[2]+'/trading/install-pending');
const access=process.env.MONEYAGENT_TICKET?new Entitlement():undefined;
if(access)access.update(JSON.parse(process.env.MONEYAGENT_TICKET!));
delete process.env.MONEYAGENT_TICKET;
const catalog=new PublicCatalog(process.argv[2]);
const market=new Markets(),active=new Queue(),instance=randomUUID();
const max=16384;
process.umask(0o077);
const summaryJobs=new Map<string,(v:any)=>void>();
let ask:Socket|undefined;
if(process.env.MONEYAGENT_SUMMARY==='1'){
  for(const fd of [11,12])ensure(fstatSync(fd).isFIFO());
  ask=new Socket({fd:12,writable:true,readable:false});
  createInterface({input:new Socket({fd:11,writable:false,readable:true})}).on('line',line=>{
    if(Buffer.byteLength(line)>16000)return;
    try{const r=JSON.parse(line);summaryJobs.get(r.id)?.(r.value)}catch{}
  });
}
function summary(section:string){
 const output=ask;
 if(!output)return {state:'没有打开'};
 return new Promise((resolve,reject)=>{
   const id=randomUUID();
   const t=setTimeout(()=>{summaryJobs.delete(id);reject(Error('账户摘要暂不可用'))},5000);
   summaryJobs.set(id,v=>{clearTimeout(t);summaryJobs.delete(id);resolve(v)});
   output.write(JSON.stringify({id,section})+'\n');
 });
}
const allowed=new Set(['draft_plan','plan_status','draft_fund_subscribe','draft_fund_redeem',...draftKinds.map(k=>'draft_'+k),'journal_add','journal_list','journal_close','draft_update','draft_discard','strategy_status','strategy_change','strategy_pause','strategy_stop']);
const requests=new Map<string,(v:any)=>void>();
let sendCN:Socket|undefined;
if(process.env.MONEYAGENT_QUOTES==='1'){
  for(const fd of [9,10])ensure(fstatSync(fd).isFIFO());
  sendCN=new Socket({fd:10,writable:true,readable:false});
  createInterface({input:new Socket({fd:9,writable:false,readable:true})}).on('line',line=>{
    try{const r=JSON.parse(line);requests.get(r.id)?.(r)}catch{}
  });
}
// Host-only planning requests share the private quote pipe. No position,
// quantity, account or user input other than a validated instrument symbol.
async function stockDays(code:string){
  ensure(sendCN&&requests.size<50&&/^(HK\.\d{5}|US\.[A-Z][A-Z0-9-]{0,12})$/.test(code),'富途日线暂不可用')
  const id=randomUUID(),channel=sendCN
  return new Promise<number[]>((resolve,reject)=>{
    const timer=setTimeout(()=>{requests.delete(id);reject(Error('富途日线超时'))},6500)
    requests.set(id,r=>{
      clearTimeout(timer);requests.delete(id)
      if(Array.isArray(r.days)&&r.days.length===1096&&r.days.every((v:unknown)=>typeof v==='number'&&Number.isFinite(v)&&v>0))resolve(r.days)
      else reject(Error('未取得完整日线'))
    })
    channel.write(JSON.stringify({id,code,kind:'planDays'})+'\n')
  })
}
async function domestic(code:string){
  ensure(sendCN&&requests.size<50,'同花顺行情暂不可用');
  const id=randomUUID(),channel=sendCN;
  return new Promise<any>((resolve,reject)=>{
    const timer=setTimeout(()=>{requests.delete(id);reject(Error('同花顺快照超时'))},6500);
    requests.set(id,r=>{clearTimeout(timer);requests.delete(id);
      if(r.source===(/^(US|HK)\./.test(code)?'富途':'同花顺')&&(Number(r.mark)>0||r.status==='休市')&&Number.isFinite(r.at))resolve(r);
      else reject(Error('未取得同花顺快照'))
    });
    channel.write(JSON.stringify({id,code})+'\n');
  })
}
import {executionVenue,assertQuote,assertStamp,type Stamp} from '../packages/core/src/strategy/venue.js';
import {Feed} from '../packages/core/src/strategy/feed.js';
const live=process.env.MONEYAGENT_STREAM==='public'?new Feed():undefined;
async function quote(f:Fields){
  ensure(!access||access.permitsSource(f),'该行情模块未开通');
  if(f.source==='okx')return market.okx.frame({symbol:f.symbol,market:f.market});
  if(f.source==='binance')return catalog.frame(f.metric?f:{...f,metric:'simulation'});
  ensure(!f.source||f.source===(f.market==='cn_stock'?'同花顺':f.market.endsWith('_stock')?'富途':'hyperliquid'),'行情来源不一致');
  if(f.market.endsWith('_stock'))return domestic(f.symbol);
  const key=f.market+'/'+f.symbol;
  const current=live?.cached(key);
  if(current){
    assertQuote(executionVenue(f.source??'hyperliquid',f.symbol,f.market,current.coin),current as Stamp&{mark:string},Date.now());
    return current
  }
  const r:any=await market.query('market.overview',{source:'hyperliquid',market:f.market,coins:[f.symbol]},AbortSignal.timeout(7000));
  const row=r.items?.[0];
  ensure(r.source==='hyperliquid'&&r.market===f.market&&!r.stale&&row?.symbol===f.symbol&&Number(row.markPrice)>0&&Number.isInteger(row.szDecimals),'无法验证标记价和精度');
  const frame={symbol:row.symbol,market:r.market,mark:row.markPrice,size:row.szDecimals,max:row.maxLeverage,at:Date.parse(r.fetchedAt),source:r.source,asset:row.asset,coin:row.coin,oi:row.openInterest,hourlyPct:row.hourlyPct,change24hPct:row.change24hPct};
  assertQuote(executionVenue(r.source,f.symbol,f.market,row.coin),frame,Date.now());
  live?.listen(key,row.coin??f.symbol,frame);
  return frame;
}
import {SourceSessions} from '../packages/core/src/strategy/source-sessions.js'
import {groups} from '../packages/core/src/registry.js'
let sessions:SourceSessions|undefined;
let engine:Strategy|undefined;
if(process.argv[2]){
  try{engine=new Strategy(new Book(process.argv[2]),quote,(f,t,m)=>f.source==='okx'?market.okx.history({symbol:f.symbol,market:f.market},m?'1m':f.window??'1h').then(({rows:bars,metrics})=>({bars,indicators:metrics.indicators})):f.source==='binance'?catalog.frame(f,m):market.history(t.coin??f.symbol,m?'1m':f.window??'1h'),async(f,t)=>{
     if(f.source==='okx')return market.okx.depth({symbol:f.symbol,market:f.market});
     if(f.source==='binance'){
       const d=await catalog.call('paperDepth',{symbol:f.symbol,market:f.market})
       ensure(d.source===t.source&&d.identity&&d.identity===(t as Fields).identity,'盘口与行情来源不同')
       return d
     }
     ensure(t.source==='hyperliquid','盘口来源不符')
     const binding=executionVenue(f.source??'hyperliquid',f.symbol,f.market,t.coin);
     const depth={...await market.depth(t.coin??f.symbol),symbol:f.symbol,market:f.market};
     assertStamp(binding,depth,Date.now());
     return depth
   });
    sessions=new SourceSessions(engine.book);
    if(access){
      engine.attach(access);
      let previous=access.state();
      setInterval(()=>{
        const next=access.state();
        if(!upgrading()&&previous!==next&&engine){access.reconcile(engine.book);previous=next}
      },1000).unref()
    }
    setInterval(()=>!upgrading()&&engine?.journal.check().catch(()=>{}),30000).unref();
    setInterval(()=>!upgrading()&&engine?.paper.cycle().catch(()=>{}),2500).unref();
    if(live)setInterval(()=>live.housekeep(),2000).unref();
    setInterval(()=>!upgrading()&&engine?.watch.cycle().catch(()=>{}),2500).unref()}
  catch{ /* Keep public prices available if local storage needs recovery. */ }
  // Only inherited supervisor stdin accepts decisions. FIFO requests never reach this route.
  createInterface({input:process.stdin}).on('line',async line=>{
    let seq=0;
    try{
      ensure(Buffer.byteLength(line)<131072);
      const message=JSON.parse(line);
      if(message.host==='ticket'&&access){access.update(message.value);if(engine&&!upgrading())access.reconcile(engine.book);return}
      if(message.host==='wake'){live?.stop();if(!upgrading())void engine?.watch.cycle().catch(()=>{});return}
      seq=message.seq;
      ensure(Number.isSafeInteger(seq)&&seq>0);
      ensure(!upgrading()||message.input.op==='list','正在核对更新');
      ensure(engine,'策略数据库不可用，请先核对备份');
      if(message.input.op==='planReview'){
        await engine.plans.prepare(message.input.items,market,AbortSignal.timeout(8500),stockDays,!access||access.module('binance'))
      }else ensure(Buffer.byteLength(line)<4096)
      if(message.input.op==='builtInPrices'){
        const values=await Promise.all(['hyperliquid','binance','okx'].map(async source=>{
          try{
           if(source==='binance'&&access&&!access.module('binance'))return {source}
           const res=await market.query('market.overview',{coins:['BTC'],market:'perp',source},AbortSignal.timeout(4500))
           const price=res.items?.[0]?.lastPrice,at=Date.parse(res.asOf)
           ensure(Number(price)>0&&Number.isFinite(at))
           return {source,price:String(price),at}
          }catch{return {source}}
        }))
        process.stdout.write(JSON.stringify({seq,result:{values}})+'\n');return
      }
      if(message.input.op==='programTick'){
        const {advance,guardTick}=await import('../packages/core/src/strategy/program.js')
        const tick=message.input.tick
        if(tick.program.kind==='rule'&&engine){
          const {observe}=await import('../packages/core/src/strategy/signal.js')
          tick.readings=await observe(tick,engine)
        }
        const extra=tick.guard&&engine?await (await import('../packages/core/src/strategy/signal.js')).observe(guardTick(tick),engine):null
        const result=advance(tick,extra)
        process.stdout.write(JSON.stringify({seq,result})+'\n');return
      }
      if(message.input.op==='tradeDraft'||message.input.op==='issueTrade'){
        const {op,id,rev,proposal}=message.input
        const result=op==='tradeDraft'?engine.tradeDraft(id,rev,message.input.stopPct):await engine.issueTrade(id,rev,proposal,message.input.stopPct)
        process.stdout.write(JSON.stringify({seq,result})+'\n');return
      }
      if(message.input.op==='dismissCard'){sessions?.finish(message.input.id);process.stdout.write(JSON.stringify({seq,result:{ok:true}})+'\n');return}
      if(message.input.op==='chooseBinance'||message.input.op==='selectBinance'||message.input.op==='toggleSource'&&engine.book.get(message.input.id).fields.source!=='binance'){
        const status=await catalog.call('status',{}).catch(()=>null)
        ensure(Array.isArray(status)&&status.some((x:any)=>!x.stale&&x.markets?.perp),'当前网络无法访问币安')
      }
      const result:any=message.input.op==='publicStatus'?await catalog.call('status',{}):await engine.control(message.input);
      if(message.input.op==='list'||message.input.op==='events')result.cards=sessions?.pending()??[];
      process.stdout.write(JSON.stringify({seq,result})+'\n');
    }catch(e){
      const reason=String((e as Error).message);
      process.stdout.write(JSON.stringify({seq,error:/^[\u4e00-\u9fff]/.test(reason)?reason:'无法完成操作，请重试'})+'\n');
    }
  });
}
for(const fd of [3,4])ensure(fstatSync(fd).isFIFO());
// Poll the inherited FIFOs through libuv, without a pending blocking file read on exit.
const input=new Socket({fd:3,readable:true,writable:false});
const output=new Socket({fd:4,readable:false,writable:true});
let observing=false,checking=false,lastAccount:boolean|undefined;
setInterval(async()=>{
 if(!observing||checking||!ask||output.writableLength>16384)return;
 checking=true;
 try{
  const info:any=await summary('availability');
  if(typeof info?.connected==='boolean'&&info.connected!==lastAccount){
    lastAccount=info.connected;
    output.write(JSON.stringify({event:'source-state',result:{account:{connected:lastAccount}}})+'\n')
  }
 }catch{/* Keep the prior scope on a transient pipe outage. */}finally{checking=false}
},900).unref();
function send(id:string,data:unknown){
  const line=JSON.stringify({id,instance,...data as object})+'\n';
  if(output.writableLength>max*8)process.exit(1);
  output.write(Buffer.byteLength(line)<=max?line:JSON.stringify({id,error:'行情结果超过 16 KB，请缩小范围'})+'\n');
}
async function handle(row:Buffer){
  let id='';
  try{
    const item=JSON.parse(row.toString());
    shape(item,['id','method','args']);ensure(typeof item.id==='string'&&/^[a-z0-9-]{1,64}$/i.test(item.id));
    id=item.id;ensure(!upgrading(),'正在核对更新');
    if(item.method==='cancel'){
      ensure(!('args' in item));active.cancel(id);return;
    }
    ensure(!access||access.continuing()||['strategy_stop','strategy_pause','strategy_status','trade_orders','trade_status'].includes(item.method),'授权受限，请核对或续费');
    if(access&&item.method.startsWith('market.')&&(item.args?.source==='binance'||['market.search','market.session','market.positioning','market.options','market.rank'].includes(item.method)))ensure(access.module('binance'),'未开通该行情模块');
    if(item.method==='source_account'){
      shape(item.args,[]);
      return active.add(id,async()=>{observing=true;const response:any=await summary('availability');return {connected:response?.connected===true}},r=>send(id,r))
    }
    if(item.method==='source_card_status'){
      shape(item.args,['source','connected'])
      ensure(groups.includes(item.args.source)&&typeof item.args.connected==='boolean')
      sessions?.status(item.args.source,item.args.connected)
      return send(id,{result:{ok:true}})
    }
    if(item.method==='source_session'){
      ensure(sessions,'策略服务未启动');
      const {session,connected}=item.args;shape(item.args,['session','connected'])
      ensure(Array.isArray(connected)&&connected.length<=4&&connected.every((k:any)=>groups.includes(k)),'无效连接状态');
      return send(id,{result:{changes:sessions.update(session,connected)}})
    }
    if(item.method==='data_sources'){
      ensure(sessions,'策略服务未启动')
      const {session,source}=item.args;shape(item.args,['session','source'])
      return send(id,{result:{shown:sessions.request(session,source)}})
    }
    if(item.method==='trade_status'||item.method==='trade_orders'){
      shape(item.args,['session','lines','args'])
      const {session,args}=item.args
      const orders=item.method==='trade_orders'
      shape(args,orders?['strategyId']:[])
      if(orders){
        ensure(engine&&typeof args.strategyId==='string'&&/^[a-z0-9_-]{1,64}$/i.test(args.strategyId),'请给出策略编号')
        ensure(engine.rows().some(r=>r.session===session&&r.id===args.strategyId),'只允许查看当前会话的策略')
      }
      return active.add(id,async()=>summary(orders?'trade_orders/'+args.strategyId:'trade_status'),r=>send(id,r))
    }
    if(item.method==='account_overview'){
      shape(item.args,['section']);
      const section=item.args.section??'all';
      ensure(['all','balances','orders','positions'].includes(section),'请选择余额、持仓、挂单或全部');
      return active.add(id,async()=>summary(section),r=>send(id,r));
    }
    if(allowed.has(item.method)){
      const service=engine;
      ensure(service,'策略数据库不可用');
      shape(item.args,['session','lines','args']);
      return active.add(id,async signal=>{signal.throwIfAborted()
        const response=await service.request(item.method,item.args)
        if(response.ok&&item.method.startsWith('draft_')&&['fund','futu'].includes(response.executionPlatform)&&!response.missing?.length){
          const caps:any=await Promise.resolve(summary('trade_draft_status')).catch(()=>null)
          const fund=response.executionPlatform==='fund'
          const ready=fund?caps?.fund===true:caps?.futu?.includes(response.fields?.market==='hk_stock'?'HK':'US')
          response.source=fund?'同花顺基金':'富途'
          response.next=ready?'请本人在客户端核对确认卡，尚未下单':caps?.futu?'请到设置，交易，开通'+response.source:'交易状态暂时无法核对，请先在客户端检查连接'
        }
        return response},r=>send(id,r));
    }
    const named=['market.search','market.session','market.positioning','market.options','market.rank'].includes(item.method);
    // Preserve exactly the previous ten pairs on the original GET whitelist.
    const before=Array.isArray(item.args?.coins)?item.args.coins:[item.args?.coin];
    const legacy=['perp','spot'].includes(item.args?.market??'perp')&&before.length>0&&before.every((x:unknown)=>typeof x==='string'&&/^(BTC|ETH|SOL|BNB|XRP|DOGE|ADA|AVAX|LINK|LTC)$/i.test(x));
    if(named||!legacy&&item.args?.source==='binance'&&['market.overview','market.funding','market.candles','market.orderbook'].includes(item.method)){
      return active.add(id,s=>catalog.call(item.method,item.args,s),r=>send(id,r))
    }
    const [,a]=parse(item.method,item.args);
    active.add(id,async signal=>{
     try{return await market.query(item.method,item.args,signal)}
     catch(e){
       if(/未知币种|暂不支持这个 Hyperliquid/.test((e as Error).message)&&a.coins.length===1){
         try{return await catalog.call('hint',{query:a.coins[0],market:a.market},signal)}catch{}
       }
       throw e
     }
    },res=>send(id,res));
  }catch(error){send(id,{error:/^[\u4e00-\u9fff]/.test((error as Error).message)?(error as Error).message:'拒绝无效行情请求'})}
}
let pending:Buffer=Buffer.alloc(0),discard=false;
input.on('data',(chunk:Buffer|string)=>{
  const data=Buffer.concat([pending,Buffer.from(chunk)]);
  let start=0;
  for(let i=0;i<data.length;i++){
    if(data[i]===10){
      if(!discard)void handle(data.subarray(start,i));
      discard=false;start=i+1;
    }else if(!discard&&i-start>=max-1){discard=true;send('',{error:'请求超出 16 KB'})}
  }
  pending=discard?Buffer.alloc(0):data.subarray(start);
});
for(const channel of [input,process.stdin])channel.once('end',()=>process.exit(0));
process.stdin.resume();
output.on('error',()=>process.exit(1));
