import type {Entitlement} from './entitlement.js';
import {compile} from './program.js'
import {selectPlatform,fundDraft} from './trade-draft.js';
import {Paper} from './paper.js';
import {Plans} from './plans.js';
import {Journal} from './journal.js';
import {current,Watch,watching} from './watch.js';
import D from 'decimal.js';
import {randomUUID} from 'node:crypto';
import {Book} from './book.js';
import {type Fields} from './evidence.js';
import {type Tick} from './preview.js';
import {active,validate} from './validate.js';
import {ensure} from '../market/metrics.js';

type Feed=(f:Fields)=>Promise<Tick>;
const liveDraft=(r:Fields)=>['待确认','缺少信息','行情中断'].includes(r.state);
const safeMessage=(e:unknown)=>e instanceof Error&&e.message==='A 股没有面向个人的下单接口，可以设置提醒'?e.message:e instanceof Error&&/^[\u4e00-\u9fff]/.test(e.message)?e.message:'请检查参数后重试';
const now=()=>new Date().toISOString();
const rowView=({quotes,session,raw,paper,preview,...r}:Fields)=>({...r,preview:preview?{...preview,points:undefined}:preview,paper:paper?{...paper,points:undefined,orders:undefined,levels:paper.orders.map(({side,price}:Fields)=>({side,price})),orderCount:paper.orders.length}:undefined});

export class Strategy{
  access?:Entitlement;
  attach(value:Entitlement){
    this.access=this.paper.access=value;
    value.reconcile(this.book);
  }
  readonly watch:Watch;
  readonly paper:Paper;
  readonly journal:Journal;
  readonly plans:Plans;
  constructor(readonly book:Book,readonly feed:Feed,history?:ConstructorParameters<typeof Watch>[2],depth?:ConstructorParameters<typeof Paper>[3]){
    book.db.exec('CREATE TABLE IF NOT EXISTS price_preferences(market TEXT PRIMARY KEY,source TEXT NOT NULL)')
    this.watch=new Watch(book,feed,history);
    this.paper=new Paper(book,this.watch,feed,depth);
    this.plans=new Plans(book);
    this.journal=new Journal(book,feed,async v=>{
      if(!['spot','perp'].includes(v.market))return {bars:[]}
      const t=await this.feed(v)
      ensure(t.source===v.start.source,'不能切换判断来源')
      return this.watch.history({...v,window:'1m'},t,true)
    });
    this.watch.paperCommand=(d,op)=>this.paper.command(d,op);
  }
  defaultSource(){
    const v=this.book.db.prepare("SELECT source FROM price_preferences WHERE market='crypto'").get()?.source
    return v==='binance'||v==='okx'?v:'hyperliquid'
  }
  rows(){return this.book.list('strategies').filter(r=>!r.archived)}
  async make(kind:string,input:Fields,session:string,lines:string[],old?:Fields){
    this.access?.require("create");
    const raw:Fields={...input,symbol:String(input.symbol??'').toUpperCase()};
    if(kind!=='alert'&&(raw.market==='cn_stock'||/^\d{6}\.(SH|SZ|BJ)$/.test(raw.symbol)))throw Error('A 股没有面向个人的下单接口，可以设置提醒')
    const executionPlatform=selectPlatform(raw,lines)??old?.executionPlatform
    delete raw.executionPlatform
    const stock=String(raw.market).endsWith('_stock');
    if(stock&&kind!=='alert'){
      ensure(executionPlatform==='futu'&&['us_stock','hk_stock'].includes(raw.market)&&
        (kind==='order'&&['single','trailing'].includes(raw.kind??'single')||kind==='recurring'),'股票策略仅支持富途股票单笔、移动止损或定投草稿')
      if(raw.market==='us_stock'&&/^[A-Z][A-Z0-9-]{0,12}$/.test(raw.symbol))raw.symbol='US.'+raw.symbol
    }
    const fixed=raw.market==='cn_stock'?'同花顺':'富途'
    const wantsOkx=/(?:okx|欧易)(?:的|平台)?\s*(?:行情|报价|价格|数据源|数据)/i.test(lines.at(-1)??'')
    const preferred=raw.source??old?.fields?.source??(stock?fixed:wantsOkx?'okx':this.defaultSource())
    if(executionPlatform==='okx'&&raw.source)ensure(raw.source==='okx','欧易交易必须使用欧易行情')
    const chosen=executionPlatform==='okx'?'okx':preferred;
    ensure(stock?chosen===fixed:['hyperliquid','binance','okx'].includes(chosen),'该来源没有这个市场，请换一个');
    if(!old&&kind!=='alert'&&chosen==='binance'&&this.defaultSource()!=='binance'){
      ensure(lines.some(line=>/币安|binance/i.test(line)),'未指定来源时，策略目前只支持 Hyperliquid 的加密货币，请在确认卡上选择')
    }
    const sourceChoice=raw.source?'你设定':'默认';
    if(old?.replaces)ensure(chosen===this.book.get(old.replaces,'strategies').fields.source,'启动后不能换来源，请先停止并新建');
    delete raw.source;
    const parameters=validate(kind,raw,lines,undefined,chosen,executionPlatform);
    ensure(!this.access||this.access.permitsSource(parameters.fields),'该行情模块未开通');
    let tick:Tick|undefined;
    if(!parameters.missing.length){
      try{tick=await this.feed(parameters.fields)}catch{parameters.warnings.push('行情暂时中断，恢复后请刷新卡片')}
    }
    const checked=tick?validate(kind,raw,lines,tick,chosen,executionPlatform):parameters;
    checked.sources.source=sourceChoice;
    if(!tick&&!parameters.missing.length&&chosen==='binance')checked.warnings.push('当前网络无法访问或该平台没有此标的，请检查来源。');
    if(tick&&chosen==='binance'&&kind!=='alert'&&!executionPlatform)checked.warnings.push('模拟盘费率沿用默认估算值。');
    const state=checked.missing.length?'缺少信息':tick?'待确认':'行情中断';
    const clean={...checked.fields};
    for(const field of Object.keys(checked.sources))if(checked.sources[field]==='默认值')delete clean[field];
    const alert=watching({kind,fields:checked.fields});
    const expiry=this.access?.expiryNote();
    if(expiry&&!alert)checked.warnings.push(expiry);
    if(alert&&tick&&current(checked.fields,tick))checked.warnings.push('条件已经满足。默认等下一次，也可以选择现在就提醒。');
    const item={...(executionPlatform?{executionPlatform}:{}),journal:this.journal.linked(session,checked.fields),...checked,...(old?.replaces?{replaces:old.replaces,previousRev:old.previousRev}:{}),id:old?.id??randomUUID(),session,kind,rev:(old?.rev??0)+1,raw:clean,state,
      changed:Date.now(),next:checked.question??(tick&&stock&&executionPlatform==='futu'?'请核对富途连接和确认卡':tick?alert?'请用户在卡片上确认后开始盯盘':'请用户核对后在卡片上选择环境并确认':'等行情恢复，用户刷新预估')};
    this.paper.warning(item);
    this.book.tx(()=>this.book.save(item));
    return this.response(item);
  }
  response(item:Fields){
    const r={ok:true,source:'MoneyAgent 本机模拟',asOf:now(),draftId:item.id??null,rev:0,missing:[],problems:[],warnings:[],...rowView(item)};
    ensure(Buffer.byteLength(JSON.stringify(r))<15800,'结果太长，请减少条数');return r;
  }
  async request(name:string,packet:Fields):Promise<Fields>{
    try{
      if(!name.startsWith('journal_') || !this.access?.continuing())this.access?.require(name);
      const {session,lines,args:a}=packet;
      ensure(/^[\w-]{1,128}$/.test(session)&&session&&Array.isArray(lines)&&lines.every(x=>typeof x==='string')&&a&&typeof a==='object','会话无效');
      if(name==='draft_plan')return this.plans.draft(a,lines,session)
      if(name==='plan_status')return {ok:true,...this.plans.status()}
      if(['journal_add','journal_close','journal_list'].includes(name))return this.response(await this.journal.request(name,a,session,lines.at(-1)??''));
      if(name==='draft_fund_subscribe'||name==='draft_fund_redeem'){
        const draft=fundDraft(name,a,lines)
        const fields={symbol:draft.fundCode,amount:draft.amount,unit:draft.unit,action:draft.action,source:'同花顺基金',market:'fund'}
        const row={id:draft.draftId,fields,kind:'fund',session,changed:Date.now(),rev:1,state:'待确认',executionPlatform:'fund',next:'请在同花顺基金确认卡核对后提交。'}
        this.book.tx(()=>this.book.save(row))
        return this.response({...row,...draft})
      }
      const kind=name.slice(6);
      if(name==='strategy_status'){
        const running=this.rows();const rows=[...running,...this.book.list().filter(d=>!running.some(v=>v.id===d.id))].filter(v=>v.session===session&&(!a.strategyId||v.id===a.strategyId)).slice(0,Math.min(20,a.limit??10));
        if(a.include==='events'||a.include==='fills')return this.response({state:'仅模拟盘',items:this.paper.recent(rows,a.include,Math.min(20,Math.max(1,a.limit??10))),next:'请按实际记录回答'});
        return this.response({limits:this.paper.preferences(),state:'本机记录',next:'按实际状态核对，未确认的不会运行',items:rows.map(({id,rev,state,kind,fields,lastTrigger,until,next,paper})=>({id,rev,state,kind,priceSource:fields.source,simulation:paper?{qty:paper.qty,avg:paper.avg,realized:paper.realized,floating:paper.floating,fees:paper.fees,funding:paper.funding,net:paper.net}:undefined,symbol:fields.symbol,lastTrigger,until,next}))});
      }
      if(name==='strategy_change'){
        const d=this.book.get(a.strategyId,'strategies');
        ensure(session===d.session&&['运行中','已暂停'].includes(d.state),'请先查看当前会话的策略');
        return await this.make(d.kind,{...d.raw,...a.changes},session,[...Object.values(d.quotes) as string[],...lines],{replaces:d.id,previousRev:d.rev});
      }
      if(['strategy_pause','strategy_stop'].includes(name))return this.response(this.watch.request(session,a,name.slice(9),lines.at(-1)??''));
      ensure(name.startsWith('draft_'),'不支持这个工具');
      if(['update','discard'].includes(kind)){
        const d=this.book.get(a.draftId);
        ensure(session===d.session&&liveDraft(d)&&Date.now()-d.changed<86400000,'草稿已失效或不属于本次对话');
        if(kind==='discard'){
          ensure(/放弃|取消|删掉|不要了|作废/.test(lines.at(-1)??''),'请先让用户明确放弃');
          return this.discard(d);
        }
        ensure(d.kind!=='fund','请放弃后重新起草基金单据')
        ensure(a.changes&&Object.getPrototypeOf(a.changes)===Object.prototype,'请填写要修改的字段');
        for(const key of Object.keys(a.changes))ensure(!['__proto__','constructor','prototype'].includes(key),'拒绝无效字段');
        return await this.make(d.kind,{...d.raw,...a.changes,...(a.reason?{reason:a.reason}:{})},session,[...Object.values(d.quotes) as string[],...lines],d);
      }
      ensure(active.includes(kind),'不支持这种草稿');
      return await this.make(kind,a,session,lines);
    }catch(e){
      const message=safeMessage(e);
      return {ok:false,source:'MoneyAgent 本机模拟',asOf:now(),draftId:null,rev:0,state:'参数错误',missing:[],warnings:[],preview:null,problems:[{code:'DRAFT_INVALID',message}],next:message};
    }
  }
  discard(d:Fields){
    d.state='已放弃';d.next='不用操作';d.rev++;
    this.book.tx(()=>this.book.save(d));return this.response(d)
  }
  // Private supervisor-only operations. Neither method is exposed in the model tool list.
  tradeDraft(id:string,rev:number,chosen?:number){
    this.access?.require('create')
    const d=this.book.get(id),f=d.fields
    const kind=d.kind==='order'?f.kind:d.kind
    const exit=kind==='single'&&['sell','close'].includes(f.action)||kind==='rule'&&['reduce','close','pause_strategy'].includes(f.action)
    const schedule=kind!=='single'?compile(kind,exit?{...f,action:'open',amount:1}:f,Date.now()):undefined
    if(exit){
     ensure(liveDraft(d)&&d.rev===rev&&Date.now()-d.changed<86400000&&!d.missing?.length&&!d.replaces&&
      ['spot','perp'].includes(f.market)&&(!f.orderType||f.orderType==='market'),'请核对原策略，减仓仅支持市价')
     const pct=kind==='single'?f.closePct:f.action==='reduce'?f.reducePct:100
     ensure(Number.isFinite(pct)&&pct>0&&pct<=100,'请指定减仓百分比')
     return {draft:id,rev,market:f.market,symbol:f.symbol,action:f.action==='pause_strategy'?'pause':pct===100?'close':'reduce',pct,
      ...(f.strategyId?{target:f.strategyId}:{}),...(schedule?{schedule:{...schedule,guardOnly:true as const}}:{}),
      ...(d.executionPlatform?{executionPlatform:d.executionPlatform}:{})}
    }
    const trail=kind==='trailing'
    const action=kind==='single'||kind==='twap'?f.action:f.market==='spot'?'buy':f.direction==='short'?'open_short':'open_long'
    ensure(liveDraft(d)&&d.rev===rev&&Date.now()-d.changed<86400000&&!d.missing?.length&&
      ['spot','perp'].includes(f.market)&&(!d.executionPlatform||['binance','okx','hyperliquid'].includes(d.executionPlatform))&&
      (f.market==='spot'?action==='buy':['open_long','open_short'].includes(action))&&!d.replaces,'请核对市场和方向')
    const field=f.stopLossPrice?'stopLossPrice':f.stopLossPct?'stopLossPct':null
    const suggested=field&&d.sources?.[field]==='AI 建议'
    const editable=f.market==='perp'&&!trail&&!f.upperStop&&!f.lowerStop&&(!field||suggested)
    ensure(chosen==null||editable&&Number.isFinite(chosen)&&chosen>0&&chosen<100,'请重新确认合约止损')
    const stop=chosen==null?f.stopLossPrice??(action==='open_short'?f.upperStop:f.lowerStop):undefined
    const stopPct=chosen??f.stopLossPct
    ensure(trail||stop||stopPct||f.market==='spot','合约下单前请确认止损价或止损比例')
    ensure(!(stop&&f.stopLossPct)&&!(f.takeProfitPct&&f.takeProfitPrice)&&(!f.amountType||f.amountType==='margin'||f.leverage===1),'请明确本金和保护价')
    ensure(!trail||(!f.amount&&!f.stopLossPrice&&!f.action&&!f.takeProfitPrice),'移动止损只用于已保护的持仓')
    return {draft:id,rev,...(d.executionPlatform?{executionPlatform:d.executionPlatform}:{}),market:f.market,symbol:f.symbol,action,
     amount:String(f.firstAmount??schedule?.size??f.amount),leverage:f.leverage??1,stop:stop?String(stop):'',
     ...(schedule?{schedule}:{}),...(stopPct?{stopPct}:{}),
     ...(f.takeProfitPct&&kind!=='dca'?{takePct:f.takeProfitPct}:{}),
     orderType:schedule?'market':f.orderType,...(f.takeProfitPrice?{takeProfit:String(f.takeProfitPrice)}:{}),
     ...(f.orderType==='limit'?{price:String(f.limitPrice)}:{})}
  }
  async issueTrade(id:string,rev:number,proposal:import('../trade/types.js').Intent,chosen?:number){
    const d=this.tradeDraft(id,rev,chosen),row=this.book.get(id)
    if('pct' in d&&!d.schedule){
      const arm=proposal as unknown as {arm:string;strategy:string;version:number;symbol:string}
      ensure(arm.arm===d.action&&arm.strategy===id&&arm.version===rev&&arm.symbol===d.symbol,'减仓委托与草稿不符')
      row.state='平台委托待核对';row.rev++;row.next='请在策略中核对平台状态';this.book.tx(()=>this.book.save(row));return proposal
    }
    if(d.schedule){
      const plan=proposal as unknown as {arm:string;strategy:string;version:number;symbol:string}
      ensure(plan.arm===d.schedule.kind&&plan.strategy===id&&plan.version===rev&&plan.symbol===d.symbol,'策略确认单不匹配')
      row.state='平台委托待核对';row.rev++;row.next='请在策略中核对平台状态'
      this.book.tx(()=>this.book.save(row))
      return proposal
    }
    ensure('orderType' in d&&proposal.symbol===d.symbol&&proposal.strategy===id&&proposal.version===rev&&proposal.purpose==='open'&&
     proposal.orderType===d.orderType&&proposal.side===(d.action==='open_short'?'sell':'buy'),'策略与草稿不匹配')
    const {LivePort}=await import('./ports.js')
    let sent
    const port=new LivePort(async intent=>{sent=intent;return {state:'recorded',filled:'0',avg:'0',fee:'0'}})
    this.tradeDraft(id,rev,chosen)
    row.state='平台委托待核对';row.rev++;row.next='请在交易策略中核对平台状态'
    this.book.tx(()=>this.book.save(row))
    await port.submit({...proposal,strategy:id,version:rev,symbol:d.symbol,side:d.action==='open_short'?'sell':'buy',purpose:'open'})
    return sent
  }
  async control(input:Fields){
    this.access?.require(input.op);
    this.book.daily();
    let {op,id,rev}=input;
    const immediate=op==='notifyNow';
    if(immediate)op='confirm';
    if(op==='planView'||op==='planManual'||op==='planReview'||op==='planAsset'||op==='planClass'||op==='planHandled'||op==='planRate'||op==='planAccept'||op==='planDiscard')return this.plans.control(input)
    if(op==='defaultSource')return {source:this.defaultSource()};
    if(op==='chooseBinance'||op==='chooseOKX'||op==='chooseHL'){
      const source=op==='chooseOKX'?'okx':op==='chooseBinance'?'binance':'hyperliquid';
      ensure(!this.access||this.access.permitsSource({source}),'行情模块不可用');
      this.book.db.prepare("INSERT OR REPLACE INTO price_preferences VALUES('crypto',?)").run(source);
      return {source}
    }
    if(op==='pauseAll'&&input.approved===true){
      this.book.tx(()=>{for(const d of this.paper.rows().filter(r=>r.state==='运行中'))this.paper.command(d,'pause')});return {ok:true}
    }
    if(op==='paper')return {positions:this.paper.positions(),curve:this.paper.curve(),balance:this.paper.balance(),limits:this.paper.preferences(),journal:this.journal.report(this.journal.rows(),{limit:20}),fills:this.paper.recent(this.paper.rows(),'fills',-1),events:this.paper.recent(this.paper.rows(),'events')};
    if(op==='limits')return this.paper.settings(input.value,input.approved===true);
    if(op==='resetPaper')return this.paper.reset(input.approved===true);
    if(op==='events')return {items:this.rows().filter((r,i)=>i<100||Number(r.paper?.qty??0)!==0).map(r=>({...rowView(r),observation:watching(r)&&!r.testData?this.watch.display(r.id):undefined})),events:this.watch.inbox()};
    if(op==='resumePreview'){
      const row=this.book.get(id,'strategies')
      ensure(rev===row.rev&&(!this.access||this.access.permitsSource(row.fields)),'请核对策略或授权')
      if(!row.paper)return {alert:true}
      return this.paper.resumePreview(id,rev)
    }
    if(op==='seen'){this.watch.acknowledge();return {ok:true}}
    if(['pause','resume','stop','flatten','cancelPending'].includes(op)){
      const row=this.book.get(id,'strategies');
      ensure(!row.testData,'测试数据不可执行');
      if(op==='resume')ensure(!this.access||this.access.permitsSource(row.fields),'该行情模块未开通');
      if(op==='resume'&&row.deviceReview){
        ensure((!row.paper||!row.paper.orders.length)&&!row.pending,'原设备委托尚未核对，请勿重复运行');
        delete row.deviceReview;
      }
      ensure(rev===row.rev,'请核对最新状态');
      this.book.tx(()=>row.paper?this.paper.command(row,op):this.watch.command(row,op));
      return {state:row.state,next:row.next};
    }
    if(op==='copyDraft'||op==='chart'){
      const row=this.book.get(id,'strategies')
      ensure(!row.archived&&!row.testData&&row.kind!=='fund','这条记录不可用')
      ensure(!this.access||this.access.permitsSource(row.fields),'该行情模块未开通')
      if(op==='chart'){
        const f={...row.fields,window:'1h'}
        const t=await this.feed(f)
        ensure(t.source===row.preview.source,'行情来源不符')
        const {bars}=await this.watch.history(f,t,false)
        return {bars:bars.slice(-120).map(({start,end,close,high,low})=>({start,end,close,high,low}))}
      }
      ensure(row.state==='已结束'&&row.rev===rev,'请重新核对策略')
      const raw:Fields={...(row.raw??row.fields),source:row.fields.source??row.preview?.source}
      if(row.executionPlatform)raw.executionPlatform=row.executionPlatform
      return this.make(row.kind,raw,row.session,[...Object.values(row.quotes??{}) as string[],row.fields.source==='binance'?'币安':''])
    }
    if(op==='list'){
      const rows=this.book.list();
      for(const d of rows)if(liveDraft(d)&&Date.now()-d.changed>=86400000){
        d.state='已归档';d.next='需要时请重新起草';d.rev++;this.book.tx(()=>this.book.save(d));
      }
      const byId=new Map(this.rows().map(d=>[d.id,d]));
      // A fund draft never runs. Keep discarded or expired records in the book, out of the action panel.
      const visible=rows.filter(d=>d.kind!=='fund'||liveDraft(d));
      return {items:visible.slice(0,20).map(d=>rowView(byId.get(d.id)??d))};
    }
    ensure(typeof id==='string'&&Number.isInteger(rev),'请重新打开卡片');
    const confirm=id+'/'+rev;
    if(op==='confirm'){
      const first=this.book.db.prepare('SELECT result FROM confirmations WHERE id=?').get(confirm);
      if(first)return {...JSON.parse(String(first.result)),duplicate:true};
    }
    const d=this.book.get(id);
    ensure(liveDraft(d)&&d.rev===rev&&Date.now()-d.changed<86400000,'草稿已更新或失效，请重新核对');
    if(op==='discard')return this.discard(d);
    ensure(d.kind!=='fund','请到同花顺基金确认卡复查协议并逐笔确认')
    if(op==='confirm'&&d.executionPlatform==='futu')throw Error('请选择已开通的富途交易账户');
    ensure(!this.access||this.access.permitsSource(d.fields),'该行情模块未开通');
    if(['toggleSource','selectOKX','selectHL','selectBinance'].includes(op)){
      ensure(!d.replaces&&['spot','perp'].includes(d.fields.market),'已启动或证券类策略不能在此切换')
      const source=op==='selectOKX'?'okx':op==='selectBinance'?'binance':op==='selectHL'?'hyperliquid':d.fields.source==='binance'?'hyperliquid':'binance';
      const next={...d.raw,source};delete (next as Fields).regularHoursOnly
      return this.make(d.kind,next,d.session,Object.values(d.quotes),d)
    }
    if(op==='toggleHours'){
      ensure(d.kind==='alert'&&d.fields.source==='binance'&&['stock','commodity','fx'].includes(d.preview?.kind),'该品种不适用');
      return this.make(d.kind,{...d.raw,regularHoursOnly:!d.fields.regularHoursOnly},d.session,Object.values(d.quotes),d)
    }
    if(op==='switch'||op==='reprice'){
      const edits=op==='switch'?{market:d.fields.market==='spot'?'perp':'spot'}:{};
      return this.make(d.kind,{...d.raw,...edits},d.session,Object.values(d.quotes),d);
    }
    ensure(op==='confirm'&&d.state==='待确认'&&d.preview,'信息不全，请先核对卡片');
    const t=await this.feed(d.fields);
    ensure(t.source===d.preview.source&&t.at<=Date.now()&&Date.now()-t.at<=10000,'行情中断，请刷新');
    if(Date.now()-d.changed>600000||new D(t.mark).div(d.preview.mark).sub(1).abs().gt('0.005')){
      const update=await this.make(d.kind,d.raw,d.session,Object.values(d.quotes),d);
      return {...update,recheck:true};
    }
    return this.book.tx(()=>{
      this.access?.require('confirm');
      const prior=this.book.db.prepare('SELECT result FROM confirmations WHERE id=?').get(confirm);
      if(prior)return {...JSON.parse(String(prior.result)),duplicate:true};
      ensure(this.book.get(id).rev===rev,'卡片已更新，请重新核对');
      d.parameterVersion=d.replaces?(this.book.get(d.replaces,'strategies').parameterVersion??1)+1:1;
      if(watching(d))this.watch.activate(d,t,immediate);
      else this.paper.activate(d,t,input.via==='web'?'web':'desktop');
      d.rev++;
      this.book.save(d);
      const result={state:d.state,next:d.next,id:d.id,rev:d.rev};
      this.book.db.prepare('INSERT INTO confirmations VALUES(?,?)').run(confirm,JSON.stringify(result));
      return result;
    });
  }
}
