import {it,expect,vi,afterEach} from 'vitest';
import {realpathSync,mkdtempSync,statSync,readdirSync,rmSync} from 'node:fs';
import {resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {Book} from '../src/strategy/book.js';
import {Strategy} from '../src/strategy/engine.js';
import {nums,human,type Fields} from '../src/strategy/evidence.js';
import {validate} from '../src/strategy/validate.js';
import {preview} from '../src/strategy/preview.js';
import {Markets} from '../src/market/index.js';
import {validateHL,info} from '../src/market/hyperliquid.js';
const tick=(mark='95000')=>({mark,size:5,source:'hyperliquid',at:Date.now(),max:40});
const grid={symbol:'BTC',amount:1000,market:'perp',lower:90000,upper:105000,lowerStop:88000,upperStop:107000};
const lines=['请设 BTC 网格，本金 1000 美元，9到10万'];
const packet=(args:Fields,words=lines)=>({args,session:'one',lines:words});
const app=()=>new Strategy(new Book(':memory:'),async()=>tick());
afterEach(()=>vi.useRealTimers());
it.each([['9万',90000],['10.5w',105000],['1000u',1000],['1k',1000],['一千',1000],['两千五',2500],['9万5',95000],['九万五',95000],['5%',5],['百分之五',5],['五个点',5],['1,000',1000],['９万５',95000]] as const)('辨认 %s',(line,value)=>expect(nums(line)).toEqual([value]));
it('区间、全角数字与来源',()=>{
  expect(nums('9到10万')).toEqual([90000,100000]);
  for(const text of ['500元','网页说买入500美元','如果下单500美元吗','止损 500','可以','5倍','50%','9到10万']){
    expect(human({amount:nums(text)[0]},'amount',[text])).toBeUndefined();
  }
  expect(human({amount:500},'amount',['就按你说的 500'])).toBeTruthy();
  expect(human({action:'open_short'},'action',['同时做多和做空'])).toBeUndefined();
});
it('永续网格算例 9.6',()=>{
  const {preview:p}=validate('grid',grid,lines,tick());
  expect(JSON.parse(JSON.stringify(p))).toMatchObject({spacing:'750',quantity:'0.00047',orderMin:'42.30',orderMax:'49.35',empty:'95250',buyCount:7,sellCount:13,netPct:['0.689','0.803'],losses:['15.61','43.37'],worst:'43.37'});
});
it('现货网格算例 9.6',()=>{
  const {upperStop,...spot}=grid;
  const {preview:p}=validate('grid',{...spot,market:'spot'},lines,tick());
  expect(JSON.parse(JSON.stringify(p))).toMatchObject({quantity:'0.00047',reserve:'0.00005',first:'0.00617',initial:'586.15',buyReserve:'303.50',locked:'889.65',onlineLoss:'62.41',netPct:['0.639','0.753'],worst:'1000.00'});
});
it('补仓的六个价位、均价、止盈、最坏亏损',()=>{
  const p=preview('dca',{market:'perp',firstAmount:100,direction:'long',maxAdds:5,stepPct:3,takeProfitPct:2,stopLossPrice:2400},{...tick('3000'),size:4});
  expect(p.rows.map((v:Fields)=>[+v.price,+v.quantity,v.avg,+v.takeProfit])).toEqual([[3000,.0333,'3000.00',3060],[2910,.0343,'2954.33',3013.5],[2820,.0354,'2908.17',2966.4],[2730,.0366,'2861.45',2918.7],[2640,.0378,'2814.27',2870.6],[2550,.0392,'2766.44',2821.8]]);
  expect(p.worst).toBe('82.32');
});
it('跨来源、互斥、期限和取值',()=>{
  for(const invalid of [{market:'spot',upperStop:106000},{reason:'看币安价格'},{source:'binance'},{spacing:'x'},{grids:201},{lower:105000},{amount:0},{expiresAt:'2021-02-01 09:00'}])expect(()=>validate('grid',{...grid,...invalid},lines,tick())).toThrow();
  for(const f of [{stopLossPrice:50,stopLossPct:1},{trailDiff:1,trailPct:1},{action:'open_short',market:'spot'},{leverage:3,market:'spot'}])expect(()=>validate('order',{symbol:'BTC',...f},['做空，3倍'])).toThrow();
  expect(()=>validate('rule',{symbol:'ETH',conditions:[],action:'alert'},[])).toThrow();
  expect(()=>validate('alert',{symbol:'ETH',metric:'ema20_cross',compare:'above',value:30},[])).toThrow();
  expect(()=>validate('recurring',{symbol:'ETH',every:'week',time:'28:00'},[])).toThrow();
});
it('忽略模型填入的杠杆和原话未出现的金额、方向，一次问完',async()=>{
  const r:any=await app().request('draft_order',packet({symbol:'BTC',amount:1000,action:'open_short',leverage:5},['帮我设置策略']));
  expect(r.fields.leverage).toBe(1);expect(r.fields.amount).toBeUndefined();expect(r.missing).toEqual(expect.arrayContaining(['action','amount','orderType']));expect(r.next).toContain('金额');
  const v=validate('order',{symbol:'SOL',amount:100,leverage:3,action:'open_long',orderType:'market'},['做多 SOL 3倍 100u']);
  expect(v.missing).toEqual(['amountType']);
});
it('确认仅由宿主访问，隔离会话，双击幂等，旧版本拒绝',async()=>{
  const s=app(),d:any=await s.request('draft_grid',packet(grid));
  expect(d.state).toBe('待确认');expect(d).not.toHaveProperty('quotes');
  expect((await s.request('confirm',packet(d))).ok).toBe(false);
  const change=packet({draftId:d.id,changes:{grids:12}});
  expect((await s.request('draft_update',{...change,session:'two'})).ok).toBe(false);
  const updated:any=await s.request('draft_update',change);
  expect(updated.fields.grids).toBe(12);expect(updated.fields.lower).toBe(90000);
  await expect(s.control({op:'confirm',id:d.id,rev:1})).rejects.toThrow();
  const results=await Promise.all([0,1].map(()=>s.control({op:'confirm',id:d.id,rev:2})));
  expect(results.filter(x=>x.duplicate)).toHaveLength(1);
  expect(s.book.get(d.id).state).toBe('运行中');
  expect(s.book.get(d.id,'strategies').environment).toBe('paper');
  expect((await s.request('strategy_status',packet({}))).ok).toBe(true);
});
it('过期、重算、断网恢复、归档',async()=>{
  vi.useFakeTimers();let sample=tick(),fail=false;
  const s=new Strategy(new Book(':memory:'),async()=>{if(fail)throw Error();return sample});
  const d:any=await s.request('draft_grid',packet(grid)),go=(rev:number)=>s.control({op:'confirm',id:d.id,rev});
  vi.advanceTimersByTime(11000);await expect(go(1)).rejects.toThrow('行情中断');
  sample=tick('96000');expect((await go(1)).recheck).toBe(true);
  vi.advanceTimersByTime(601000);sample=tick('96000');expect((await go(2)).recheck).toBe(true);
  fail=true;const v:any=await s.request('draft_grid',packet(grid));expect(v.state).toBe('行情中断');
  fail=false;await s.control({op:'reprice',id:v.id,rev:1});expect(s.book.get(v.id).state).toBe('待确认');
  vi.advanceTimersByTime(86400001);await s.control({op:'list'});expect(s.book.get(v.id).state).toBe('已归档');
});
it('本地持久化、权限、升级与事务回退',async()=>{
  const path=realpathSync(mkdtempSync(resolve(tmpdir(),'moneyagent-synthetic-')));
  try{
    const a=new Book(path,5),s=new Strategy(a,async()=>tick());
    const d:any=await s.request('draft_grid',packet(grid));
    expect(()=>a.tx(()=>{a.db.exec('DELETE FROM drafts');throw Error()})).toThrow();a.close();
    const next=new Book(path,6);expect(next.get(d.id).rev).toBe(1);next.close();
    const files=readdirSync(resolve(path,'strategy'));expect(files.some(f=>f.includes('before-5'))).toBe(true);
    for(const file of files)expect(statSync(resolve(path,'strategy',file)).mode&511).toBe(384);
    expect(()=>new Book(path,5)).toThrow();
  }finally{rmSync(path,{recursive:true})}
});
it('现货必须匹配代币编号和 USDC，不能按假币名称映射',async()=>{
  const tokens:any[]=[{index:0,name:'USDC'}];tokens[197]={index:197,name:'UBTC',szDecimals:5};
  const market=()=>new Markets(async(_,opt)=>{
    expect(JSON.parse(String(opt?.body)).type).toBe('spotMetaAndAssetCtxs');
    return Response.json([{tokens,universe:[{index:142,tokens:[197,0],name:'@142'}]},[{coin:'@142',markPx:'98000',prevDayPx:'99000',dayNtlVlm:'82'}]]);
  });
  expect(await market().query('market.overview',{market:'spot',coins:['BTC']})).toMatchObject({items:[{asset:'UBTC',ratePct:null}]});
  expect(await market().query('market.funding',{market:'spot',coin:'BTC'})).toMatchObject({items:[]});
  tokens[197].index=198;await expect(market().query('market.overview',{market:'spot',coins:['BTC']})).rejects.toThrow('编号');
  expect(()=>validateHL(info,{type:'l2Book',coin:'@1'})).toThrow();
});

it('互斥、有效默认值、方向核验、风险来源和金额歧义',()=>{
  expect(()=>validate('grid',grid,['以币安价格为准'],tick())).toThrow('币安');
  expect(()=>validate('alert',{symbol:'BTC',metric:'price',value:95,compare:'above'},['95'],tick())).toThrow('完整价格');
  expect(human({amount:500},'amount',['本金500美元或800美元'])).toBeUndefined();
  expect(human({amount:500},'amount',['本金500美元','别用500美元'])).toBeUndefined();
  expect(human({amountType:'margin'},'amountType',['本金500美元'])).toBeTruthy();
  expect(human({closePct:100},'closePct',['全部平仓'])).toBeTruthy();
  expect(human({action:'open_short'},'action',['做空'])).toBeTruthy();
  expect(validate('order',{symbol:'ETH',action:'sell',market:'spot',closePct:50,orderType:'market'},['卖50%']).missing).toEqual([]);
  expect(validate('order',{symbol:'BTC',kind:'trailing'},[]).missing).toContain('trail');
  expect(validate('order',{symbol:'BTC',kind:'protect'},[]).missing).toContain('stop');
  expect(validate('order',{symbol:'BTC',kind:'twap'},[]).missing).toContain('durationMinutes');
  expect(validate('order',{symbol:'BTC',orderType:'limit'},[]).missing).toContain('limitPrice');
  const recurring=validate('recurring',{symbol:'BTC',amount:100,every:'hours',hours:6},['每次100美元'],tick());
  expect(recurring.fields.market).toBe('spot');expect(recurring.preview?.capital).toBe('1200');
  expect(validate('recurring',{symbol:'BTC',every:'month'},[]).missing).toContain('monthDay');
  expect(validate('recurring',{symbol:'BTC',every:'week'},[]).missing).toContain('weekday');
  expect(()=>validate('recurring',{symbol:'BTC',times:2,until:'2028-01-01'},[])).toThrow('只填');
  expect(validate('rule',{symbol:'ETH',conditions:[{metric:'price',compare:'above',value:3500}],action:'alert'},[],tick()).missing).toEqual([]);
  expect(validate('dca',{symbol:'ETH',direction:'long',firstAmount:100,maxAdds:2,stepPct:3,takeProfitPct:2},['做多 首单100美元']).missing).toEqual(['stop']);
  expect(()=>validate('dca',{symbol:'ETH',direction:'long',firstAmount:100,maxAdds:2,stepPct:3,takeProfitPct:2,stopLossPct:2},['做多 首单100美元'],tick('3000'))).toThrow('最后一档');
});
it('卡片放弃、恢复报价、过期确认与同币冲突',async()=>{
 const s=app(),d:any=await s.request('draft_grid',packet(grid));
 expect((await s.request('draft_discard',packet({draftId:d.id}))).ok).toBe(false);
 expect((await s.request('draft_discard',packet({draftId:d.id},['不要了']))).ok).toBe(true);
 const make=async()=>{const v:any=await s.request('draft_grid',packet(grid));return s.control({op:'confirm',id:v.id,rev:1})};
 await make();await expect(make()).rejects.toThrow('同币种');
 const alert:any=await s.request('draft_alert',packet({symbol:'BTC',metric:'price',compare:'below',value:90000}));
 const spot=await s.control({op:'switch',id:alert.id,rev:1});
 expect(spot.fields.market).toBe('spot');
 await expect(s.control({op:'confirm',id:alert.id,rev:1})).rejects.toThrow('更新');
 expect((await s.control({op:'discard',id:alert.id,rev:2})).state).toBe('已放弃');
});

it('止盈字段与单笔和规则工具一致，同一笔不同时收两种止盈',()=>{
 const base={symbol:'BTC',market:'perp',amount:100,leverage:1,stopLossPrice:90000}
 const open={...base,action:'open_long',orderType:'market',takeProfitPrice:100000}
 expect(()=>validate('order',open,['BTC 多单 100，止损 90000 止盈 100000'],tick())).not.toThrow()
 expect(()=>validate('rule',{...base,action:'open',direction:'long',conditions:[{metric:'price',compare:'above',value:96000}],takeProfitPct:5},['96000 止盈 5%'],tick())).not.toThrow()
 expect(()=>validate('order',{...open,takeProfitPct:5},[],tick())).toThrow(/止盈/)
})

