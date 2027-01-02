import {human,nums,type Fields} from './evidence.js';
import {assertStrategySource} from '../market/common.js';
import {preview,type Tick} from './preview.js';
import {ensure} from '../market/metrics.js';

const groups:Record<string,string>={
  alert:'source regularHoursOnly metric compare value window repeat expiresAt',
  grid:'lower upper amount grids direction leverage spacing lowerStop upperStop takeProfitAmount expiresAt reason',
  recurring:'amount every hours weekday monthDay time times until maxPrice stopLossPrice stopLossPct',
  dca:'direction firstAmount stepPct maxAdds addAmount takeProfitPct stopLossPrice stopLossPct leverage rounds reason',
  order:'kind action amount amountType closePct leverage orderType limitPrice stopLossPrice takeProfitPrice takeProfitPct stopLossPct trailPct trailDiff activationPrice durationMinutes expiresAt reason',
  rule:'conditions join action direction amount amountType leverage reducePct strategyId stopLossPrice takeProfitPrice takeProfitPct stopLossPct times expiresAt reason'
};
export const active=Object.keys(groups);
const labels:Record<string,string>={symbol:'标的',amount:'金额',firstAmount:'首单金额',direction:'方向',action:'买卖方向',amountType:'本金还是仓位价值',lower:'下限',upper:'上限',stepPct:'每档百分比',maxAdds:'补仓次数',takeProfitPct:'止盈百分比',stop:'止损价格或百分比',orderType:'市价或限价',limitPrice:'限价',value:'比较值',every:'周期',time:'时间',weekday:'星期',monthDay:'日期',hours:'间隔小时',durationMinutes:'分批时长',closePct:'平仓比例',trail:'回撤百分比或价差',reducePct:'减仓比例',strategyId:'策略编号',metric:'指标',compare:'比较方式'};
const ranges:Record<string,number[]>={stepPct:[.3,30],maxAdds:[1,20],grids:[2,200],rounds:[1,10],weekday:[1,7],monthDay:[1,31],durationMinutes:[5,10080],trailPct:[.1,50],closePct:[.0001,100],reducePct:[.0001,100],hours:[1,168],times:[1,366],leverage:[1,100]};
const enums:Record<string,string[]>={
  source:['hyperliquid','binance','okx','富途','同花顺'],kind:['single','protect','trailing','twap'],spacing:['arithmetic','geometric'],orderType:['market','limit'],amountType:['position','margin'],join:['all','any'],
  every:['day','week','month','hours'],compare:['above','below'],window:['5m','15m','1h','4h','1d'],
  metric:['price','change_24h','change_window','funding_hourly','open_interest_1h','rsi14','ema20_cross','ema50_cross','volume_ratio','position_pnl','liquidation_distance']
};
const ints='grids leverage maxAdds rounds weekday monthDay hours durationMinutes times'.split(' ');
function checkFields(kind:string,f:Fields){
  ensure(active.includes(kind),'不支持的草稿类型');
  const allowed=['symbol','market',...groups[kind].split(' ')];
  for(const [k,v] of Object.entries(f)){
    ensure(allowed.includes(k),'参数包含此策略不支持的字段');
    if(k==='conditions'){ensure(Array.isArray(v)&&v.length>=1&&v.length<=3,'请提供 1 至 3 个条件');continue}
    if(k==='repeat'||k==='regularHoursOnly'){ensure(typeof v==='boolean','请指定是否重复提醒');continue}
    if(enums[k])ensure(enums[k].includes(v),'请检查 '+k+' 的取值');
    else if(['reason','symbol','action','direction','market','time','expiresAt','until','strategyId'].includes(k)){
      ensure(typeof v==='string'&&v.length>0&&v.length<=240&&!/[\x00-\x1f<>]|https?:|0x[a-f\d]{40}|sk-[\w-]{12,}/i.test(v),'请检查文字字段，不能包含链接或敏感信息');
    }else{
      ensure(typeof v==='number'&&Number.isFinite(v)&&Math.abs(v)<=1e12&&(k==='value'||v>0),'请检查 '+k+' 的数字');
      if(ints.includes(k))ensure(Number.isInteger(v),'请将 '+k+' 改为整数');
      if(ranges[k])ensure(v>=ranges[k][0]&&v<=ranges[k][1],k+' 应在 '+ranges[k].join(' 到 ')+' 之间');
    }
  }
}
function condition(v:Fields,market:string){
  ensure(v&&typeof v==='object','缺少条件');
  if(v.metric==='time'){
    ensure(Object.keys(v).every(k=>['time','metric','compare'].includes(k))&&/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(v.time)&&Number.isFinite(Date.parse(v.time)),'请按本机时间填写日期和时间');return;
  }
  checkFields('alert',v);
  ensure(!!v.metric&&!!v.compare,'请补充指标和比较方向');
  ensure(v.metric.startsWith('ema')?v.value==null:v.value!=null,'均线穿越不需要比较值，其他指标要填写数值');
  ensure(v.metric!=='change_window'||!!v.window,'请补充涨跌幅的时间段');
  if(market==='spot')ensure(!['funding_hourly','liquidation_distance','open_interest_1h'].includes(v.metric),'现货没有这项合约指标');
  if(market.endsWith('_stock'))ensure(['price','change_24h'].includes(v.metric),'股票只支持价格和 24 小时涨跌幅');
}
export function rejectExternal(raw:Fields){
  const items=[raw,...(Array.isArray(raw.conditions)?raw.conditions:[])];
  for(const f of items)ensure(f&&(!f.source||f.source==='hyperliquid')&&
     !/(?:USDT|USDC|USD_PERP|USD_\d{6})$/i.test(f.symbol??'')&&
     !['stock','fx','commodity','premarket'].includes(f.kind)&&!['delivery','coin_m','alpha'].includes(f.market),
     '策略目前只支持 Hyperliquid 的加密货币');
}
export function validate(kind:string,raw:Fields,lines:string[],tick?:Tick,assigned?:string,execution?:string){
  if(kind!=='alert')rejectExternal(raw);
  if((assigned==='binance'||assigned==='okx')&&kind!=='alert')ensure(!raw.conditions?.some((c:Fields)=>c.source),'模拟策略不可混用来源');
  checkFields(kind,raw);
  const alert=kind==='alert'||kind==='rule'&&raw.action==='alert';
  const security=assigned==='富途'&&['us_stock','hk_stock'].includes(raw.market)
  if(!alert&&!security){
    assertStrategySource(raw);
    if(lines.length){
      const text=lines[lines.length-1]
      const namedExecution=execution==='binance'&&!/(币安|binance)(的|平台)?\s*(行情|报价|价格|数据源|数据)/i.test(text)
      assertStrategySource(assigned==='binance'||namedExecution?text.replace(/币安|binance/gi,''):text)
    }
  }
  const f:Fields={...raw},sources:Fields={},quotes:Fields={},missing:string[]=[],warnings:string[]=[];
  const need=(...keys:string[])=>{for(const k of keys)if(f[k]==null)missing.push(k)};
  const fallback=(k:string,v:any)=>{if(f[k]==null){f[k]=v;sources[k]='默认值'}};
  for(const k of Object.keys(f)){
    if(['amount','addAmount','firstAmount','amountType','direction','leverage','closePct','reducePct'].includes(k)||
        (k==='action'&&!['alert','pause_strategy'].includes(f[k]))){
      const quote=human(f,k==='action'&&f[k]==='open'?'direction':k,lines);
      if(!quote){
        delete f[k];
        if(!['leverage','addAmount'].includes(k))missing.push(k);
        if(k==='leverage')warnings.push('没有核实杠杆，采用默认 1 倍。');
        continue
      }
      quotes[k]=quote;sources[k]='用户原话';
    }else sources[k]=lines.some(line=>typeof f[k]==='number'?nums(line).includes(f[k]):typeof f[k]==='string'&&line.includes(f[k]))?'用户原话':'AI 建议';
  }
  fallback('market',kind==='recurring'?'spot':'perp');
  const spot=f.market==='spot'||security;
  const cn=f.market==='cn_stock',hk=f.market==='hk_stock',us=f.market==='us_stock';
  ensure(['perp','spot'].includes(f.market)||security||(kind==='alert'&&(cn||hk||us)),'暂不支持这个市场');
  if(f.source!==undefined||f.regularHoursOnly!==undefined){
    ensure(!f.source||['hyperliquid','binance','okx'].includes(f.source),'来源和标的不匹配')
    ensure(kind==='alert'&&!cn&&!hk&&!us,'请对合约和现货设置币安来源');
    ensure(!f.regularHoursOnly||(assigned??f.source)==='binance','只在开盘时提醒仅用于币安');
  }
  if(assigned){
    ensure(cn?assigned==='同花顺':hk||us?assigned==='富途':['hyperliquid','binance','okx'].includes(assigned),'来源和标的不匹配')
    ensure(!f.source||assigned===f.source,'来源冲突');
    f.source=assigned
    if(tick)ensure(tick.source===assigned,'行情来源不匹配')
  }
  if(f.source==='okx'){
    ensure(!['position_pnl','liquidation_distance'].includes(f.metric),'欧易公开行情不提供账户指标')
    if(tick)ensure(tick.source==='okx'&&tick.kind==='crypto'&&tick.symbol===f.symbol,'欧易品种不匹配')
  }
  if(f.source==='binance'){
    ensure(!['position_pnl','liquidation_distance'].includes(f.metric),'币安不提供账户指标');
    if(tick){
      ensure(tick.source==='binance','行情来源不匹配');
      if(f.regularHoursOnly&&!['stock','commodity','fx'].includes(tick.kind??'')){
        f.regularHoursOnly=false;warnings.push('此品种不区分正常开盘时段，已忽略开盘限制。')
      }
    }
  }
  ensure((f.source==='binance'?/^[\p{L}\p{M}\p{N}_-]{1,80}$/u:hk?/^HK\.\d{5}$/:us?/^US\.[A-Z][A-Z0-9-]{0,12}$/:cn?/^\d{6}\.(SH|SZ|BJ)$/:/^[A-Z0-9]{1,16}$/).test(f.symbol??''),'请先确认标的代码');
  if(hk||us)warnings.push('富途行情等级未核实，可能延迟。');
  if(cn)warnings.push('同花顺快照为查询时间。未验证成交延迟，非实时。');
  if(alert&&f.expiresAt)ensure(Date.parse(f.expiresAt)<=Date.now()+365*86400000,'有效期最长一年');
  if(f.conditions)ensure(f.conditions.every((x:Fields)=>!x.symbol||x.symbol===f.symbol),'请将不同的标的拆开设置');
  if(!alert)fallback('leverage',1);
  if(spot&&/做空|卖空|开空|[2-9]\s*倍/.test(lines.at(-1)??''))throw Error('现货与做空或杠杆不兼容，请重新确认');
  if(f.symbol==='BTC'&&tick&&['lower','upper','limitPrice','stopLossPrice','takeProfitPrice','activationPrice','lowerStop','upperStop',...(f.metric==='price'?['value']:[])].some(k=>f[k]&&Number(tick.mark)>100*f[k]))
    throw Error('价格与标记价相差过大，请给出完整价格');
  ensure(!(f.takeProfitPrice&&f.takeProfitPct),'止盈价和止盈百分比只填一项');
  ensure(!(f.stopLossPrice&&f.stopLossPct),'止损价和止损百分比只填一项');
  ensure(!(f.trailDiff&&f.trailPct),'回撤价差和百分比只填一项');
  ensure(!spot||(!['short'].includes(f.direction)&&!['open_short','open_long',...(kind==='rule'?[]:['close'])].includes(f.action)&&!(f.leverage>1)),'现货不支持做空或杠杆，请重新确认市场和方向');
  if(f.leverage>1&&['order','rule'].includes(kind)&&f.amount)need('amountType');
  if(f.expiresAt)ensure(/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(f.expiresAt)&&Date.parse(f.expiresAt)>Date.now(),'请填写有效的未来本机时间');
  switch(kind){
    case 'alert':condition(f,f.market);fallback('repeat',false);break;
    case 'order':
      fallback('kind','single');
      if(f.kind==='protect'){if(!f.stopLossPct&&!f.stopLossPrice)missing.push('stop')}
      else if(f.kind==='trailing'){if(!f.trailPct&&!f.trailDiff)missing.push('trail')}
      else {
        need('action');if(f.action)ensure((spot?['buy','sell']:['open_long','open_short','close']).includes(f.action),'买卖方向与市场不符');
        if(f.action==='close'||f.action==='sell'){if(!f.closePct&&!f.amount)need('closePct')}else need('amount');
        if(f.kind==='twap')need('durationMinutes');else {need('orderType');if(f.orderType==='limit')need('limitPrice')}}
      break;
    case 'grid':
      need('lower','upper','amount');fallback('grids',20);fallback('spacing','arithmetic');fallback('direction',spot?'long':'neutral');
      ensure((spot?['long']:['long','short','neutral']).includes(f.direction),'网格方向不适用');break;
    case 'recurring':
      need('amount','every');
      ensure(!(f.times&&f.until),'次数和截止日期只填一项');
      if(f.every==='hours')need('hours');else{need('time');if(f.time)ensure(/^([01]\d|2[0-3]):[0-5]\d$/.test(f.time),'请按 HH:mm 填写时间')}
      if(f.every==='week')need('weekday');if(f.every==='month')need('monthDay');
      if(!f.until)fallback('times',12);else ensure(/^\d{4}-\d\d-\d\d$/.test(f.until)&&Date.parse(f.until)>Date.now(),'请填写未来的截止日期');
      break;
    case 'dca':
      need('firstAmount','direction','stepPct','maxAdds','takeProfitPct');fallback('rounds',1);
      if(!f.stopLossPct&&!f.stopLossPrice)missing.push('stop');
      if(f.direction)ensure(['long','short'].includes(f.direction),'补仓方向错误');if(f.firstAmount)fallback('addAmount',f.firstAmount);break;
    case 'rule':
      ensure(f.conditions,'请填写条件');
      for(const c of f.conditions){condition(c,f.market);ensure(!c.symbol||/^[A-Z0-9]{1,16}$/.test(c.symbol),'条件标的错误')}
      need('action');fallback('join','all');fallback('times',1);
      if(f.action)ensure(['alert','open','close','reduce','pause_strategy'].includes(f.action),'不支持这个动作');
      ensure(f.times<=20,'最多 20 次');
      if(f.action==='open')need('amount','direction');
      if(f.action==='reduce')need('reducePct');if(f.action==='pause_strategy')need('strategyId');
      break;
  }
  if(!alert){
    if(!execution)warnings.push('只用于模拟。滑点按 0.5% 估算，剧烈行情可能更大。');
    if(spot&&tick?.asset)warnings.push(f.symbol+' 现货（链上代币 '+tick.asset+'）');
    if(kind==='order'&&f.orderType==='limit'&&(f.stopLossPrice||f.stopLossPct))
      warnings.push('Mac 睡眠期间，限价单若部分成交，止损可能无法立即生效。');
    if(spot&&(!execution||execution==='hyperliquid'))warnings.push('本机休眠、断网或退出时现货止损失效，最多可能亏掉全部本金。');
    if(!f.stopLossPrice&&!f.stopLossPct&&!f.lowerStop)warnings.push('未设置止损，最多可能亏掉全部本金。');
  }
  const absent=[...new Set(missing)];
  if(tick&&assigned&&!alert&&assigned==='binance')ensure(tick.kind==='crypto'&&tick.symbol===f.symbol+'USDT','仅模拟同一币种的 USDT 加密行情')
  const estimate=absent.length||!tick?null:preview(kind,f,tick);
  if(estimate?.crosses)warnings.push('限价已越过标记价，可能立即在市价附近成交。');
  if(estimate?.farLimit)warnings.push('限价偏离标记价超过 10%，请核对位数。');
  if(estimate&&kind==='grid'&&tick&&(+tick.mark<f.lower||+tick.mark>f.upper)){
    const buy=f.direction==='long'&&+tick.mark<f.lower;
    warnings.push('现价在区间外，只有一侧挂单，回到区间才来回交易。'+(buy?'启动时会按市价买入全部起始数量。':''));
  }
  if(kind==='recurring'&&!spot)warnings.push('永续持仓会收付资金费，现货没有。按满仓和当前费率估算 30 天，正数为支出，负数为收入。'+(estimate?.monthlyFunding==null?'当前无法估算。':''));
  return {fields:f,sources,quotes,missing:absent,warnings,preview:estimate,
    question:absent.length?'请一起确认'+absent.map(k=>labels[k]??k).join('、')+'。':null};
}
