// Structure and public examples adapted from Hithink-Tech-Org/Financial-API cb34999.
// All identifiers, credentials and network responses used here are local fixtures.
import {it,expect,vi,afterEach} from 'vitest';
import {mkdtempSync,mkdirSync,readFileSync,statSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ThsHTTP,Limits,dateBJ,start,iso,Fault,check,host,bad,dailyLimit,offline,missing,paths,type Route,type Row} from '../src/data/http.js';
import {calendar} from '../src/data/calendar.js';
import {Service,type Store} from '../src/data/service.js';
import {Provider,number,validate} from '../src/data/tools.js';
import examples from './samples/ths.json';
const fake='SYNTHETIC_DATA_KEY_LOCAL_ONLY',sig=new AbortController().signal,day='2026-12-25';
const at=(hh:string)=>Date.parse(day+'T'+hh+':00+08:00');
const days=['2026-10-09','2026-12-24',day].map(date=>({date}));
const codes=['600519.SH','000001.SH','510300.SH'];
const stocks=(n:number)=>Array.from({length:n},(_,i)=>({thscode:String(600000+i)+'.SH',name:i===1?'*ST 合成':'股票',asset_type:'a-share',volume:1,turnover:5000-i,last_price:30,price_change_ratio_pct:5}));
const table=[...codes.map((thscode,i)=>({thscode,name:['贵州茅台','上证指数','沪深300ETF'][i],asset_type:['a-share','a-share-index','fund-etf'][i]})),{thscode:'000001.SZ',name:'平安银行',asset_type:'a-share'}];
const bars=Array.from({length:120},(_,i)=>({date_ms:start(day)-(119-i)*86400000,open_price:100+i,high_price:104+i,low_price:98+i,close_price:101+i,volume:1e-7}));
function demo(r:Route):Row{
 const s:any=structuredClone(examples[paths[r]]);
 switch(r){
 case 'calendar':return {item:days};
 case 'list':return {item:table};
 case 'daily':case 'indexDaily':case 'etfDaily':return {item:bars};
 case 'stock':case 'etf':case 'index':s.total=1;s.item[0].thscode=codes[{stock:0,index:1,etf:2}[r]];break;
 case 'search':s.item=[table[0]];break;
 case 'stats':s.trade_date=day;break;
 case 'ladder':s.item[0].date='20261225';break;
 case 'board':s.trade_date=day;break;
 case 'org':s.trade_date=day;break;
 }
 return s;
}
function make(replace:(r:Route,args:Row)=>Row=demo){
 const get=vi.fn(async(r:Route,args:Row)=>({data:replace(r,args),requestId:'test',fetchedAt:Date.now()}));
 const provider=new Provider({get});
 return {get,run:(name:string,a:Row={})=>provider.run('cn_'+name,a,sig)};
}
const roots:string[]=[];
afterEach(()=>{vi.useRealTimers();vi.restoreAllMocks();for(const x of roots.splice(0))rmSync(x,{recursive:true})});
it.each(['Asia/Shanghai','America/New_York','UTC'])('北京时间与交易日 %s',tz=>{
 const prev=process.env.TZ;
 try{
 process.env.TZ=tz;
 expect(iso(at('14:00'))).toBe(day+'T14:00:00+08:00');
 for(const [moment,status,date] of [['08:00','盘前','2026-12-24'],['09:25','集合竞价','2026-12-24'],['09:30','交易中',day],['12:10','午休',day],['13:00','交易中',day],['15:05','已收盘',day]]){
 expect(calendar(days,at(moment))).toMatchObject({session:status,tradeDate:date});
 }
 expect(calendar(days,start('2026-12-26'))).toMatchObject({session:'休市',tradeDate:day});
 expect(calendar([{date:'20260930'}],start('2026-10-01'))).toMatchObject({session:'休市',tradeDate:'2026-09-30'});
 expect(()=>calendar(days,at('10:20'),'2026-12-26')).toThrow(/最近交易日 2026-12-25/);
 }finally{if(prev===undefined)delete process.env.TZ;else process.env.TZ=prev}
});
it('收盘边界、复权、科学计数及缺失',async()=>{
 const now=vi.spyOn(Date,'now').mockReturnValue(at('14:00'));
 const {run}=make();
 const before=await run('candles',{code:codes[0]});
 expect(before.bars).toHaveLength(30);expect(before.bars.at(-1)).toMatchObject({date:day,closed:false,volume:'0.0000001'});
 expect(before.asOf).toBe('2026-12-24');
 now.mockReturnValue(at('15:05')-1);
 expect((await run('candles',{code:codes[0]})).asOf).toBe('2026-12-24');
 now.mockReturnValue(at('15:05'));
 expect((await run('candles',{code:codes[0]})).asOf).toBe(day);
 now.mockReturnValue(at('15:06'));
 for(const [i,code] of codes.entries()){
 const after=await run('candles',{code});
 expect(after.asOf).toBe(day);expect(after.indicators.ema20).not.toBe(before.indicators.ema20);
 expect(after.adjust).toBe(i===1?null:'forward');
 }
 expect(number(null)).toBeNull();expect(number('1e-7')).toBe(1e-7);expect(()=>number('nan')).toThrow();
});
it('证券消歧，分流，缺失报告及快照百分数',async()=>{
 const {get,run}=make();
 expect((await run('search',{query:'000001'})).items.map((x:Row)=>x.name)).toEqual(['上证指数','平安银行']);
 expect((await run('quote',{codes:['000001']})).candidates).toHaveLength(2);
 const mixed=await run('quote',{codes:[...codes,'999999.SH']});
 expect(mixed.missing).toEqual(['999999.SH']);expect(mixed.items.map((x:Row)=>x.code)).toEqual(codes);
 expect(mixed.items[0].changePct).toBe(1.735669);
 expect(get.mock.calls.map(c=>c[0]).slice(-3)).toEqual(['stock','index','etf']);
 expect((await run('quote',{codes:['999999.SH']})).missing).toHaveLength(1);
 const partial=await make(r=>r==='stock'?{item:[]}:demo(r)).run('quote',{codes:[codes[0]]});
 expect(partial.missing).toEqual([codes[0]]);
});
it('涨跌停、连板、统计、龙虎榜、机构、游资',async()=>{
 vi.spyOn(Date,'now').mockReturnValue(at('17:01'));
 const {run,get}=make((r,p)=>r==='board'?{trade_date:day,stock_items:[{change:0.09994,net_rate:null,net_value:3,org_net_value:5}],hot_money_items:[{name:'甲',buying:8}]}:demo(r));
 expect((await run('limit_up')).sealPct).toBe(64.788732);
 expect(get.mock.calls.find(x=>x[0]==='up')![1].date_ms).toBe(start(day));
 for(const pool of ['down','break','ladder'])expect((await run('limit_up',{pool,date:day})).items.length).toBeGreaterThan(0);
 expect((await run('dragon_tiger')).items[0]).toMatchObject({changePct:9.994,netRatePct:null});
 for(const board of ['hot_money','org'])expect((await run('dragon_tiger',{board,date:day})).items[0].net).toBe(board==='org'?5:8);
 expect((await run('dragon_tiger',{code:codes[0]})).board).toBe('org');
});
it('财务期次与五种资讯',async()=>{
 const {run}=make();
 expect((await run('fundamentals',{codes:[codes[0]]})).report).toBe('2024-4');
 const f=await run('fundamentals',{codes:[codes[0]],report:'2025-1'});
 expect(f.metrics.length).toBeGreaterThan(0);expect(f.items[0].quarters[0].reportDateFromSource).toBeTruthy();
 for(const kind of ['flash','stock','notice','noticeDetail','anomaly']){
   const r=await run('news',{kind,code:codes[0],seq:'60233885'});
   if(kind==='noticeDetail')expect(r.title).toBeTruthy();
   else expect(r.items.length).toBeGreaterThan(0);
 }
});
it('选股分页完整性、估值截断、负市盈率、ST、缓存',async()=>{
 const rows=stocks(430);
 const mock=(r:Route,p:Row)=>r==='list'?{item:rows}:r==='stock'?{total:rows.length,item:rows.slice(p.offset,p.offset+200)}:r==='values'?{item:rows.map((x,i)=>({...x,pe_ttm:i-2,pb_mrq:1}))}:demo(r);
 const {get,run}=make(mock);
 const r=await run('screen',{minChangePct:3,maxPE:40,minPB:0,sort:'pe',limit:30});
 expect(r.note).toContain('100');expect(r.total).toBe(430);expect(r.filtered).toBe(429);expect(r.matched).toBe(40);
 expect(r.items.every((x:Row)=>x.pe>0)).toBe(true);expect(r.items[0].pe).toBe(40);
 await run('screen',{excludeST:false});expect(get.mock.calls.filter(x=>x[0]==='stock')).toHaveLength(3);
 await expect(make((r,p)=>p.offset===200?{total:430,item:[]}:mock(r,p)).run('screen')).rejects.toThrow(/缺页/);
});
it('只读白名单拒绝任意请求、注入、未知工具和写操作',async()=>{
 for(const [u,m] of [['https://example.org'+paths.list,'GET'],[host+'/api/missing','GET'],[host+paths.stock+'?url=x','GET'],[host+paths.list,'POST'],[host+paths.daily+'?interval=1m','GET'],[host+paths.daily+'?adjust=back','GET'],[host+paths.anomaly+'?begin_date=2026-12-01&end_date=2026-12-04','GET']])expect(()=>check(new URL(u),m)).toThrow();
 const redirected=vi.fn(async()=>new Response(null,{status:302,headers:{location:'https://example.org'}}));
 await expect(new ThsHTTP(fake,new Limits(),redirected).get('list',{},sig)).rejects.toThrow(/跳转/);
 expect(redirected).toHaveBeenCalledOnce();
 for(const bad of ['trade','order','strategy','read','import','thsPrompt','constructor'])expect(()=>validate(bad,{})).toThrow();
 expect(()=>validate('cn_quote',{codes,secret:fake})).toThrow();
 expect(()=>validate('cn_screen',{minPE:10,maxPE:1})).toThrow();
 expect(()=>validate('cn_news',{kind:'notice'})).toThrow();
 expect(()=>validate('cn_candles',{code:'600519.SH',limit:301})).toThrow();
});
it.each([[2001,bad],[2003,bad],[2004,'没有这项数据'],[3001,'没找到'],[3004,'没找到'],[3002,'还没准备好'],[1002,offline]] as const)('业务码 %s 一次即停',async(c,msg)=>{
 const http=vi.fn(async()=>Response.json({code:c,message:fake}));
 await expect(new ThsHTTP(fake,new Limits(),http).get('list',{},sig)).rejects.toThrow(msg);expect(http).toHaveBeenCalledOnce();
});
it('429 当日停发，零点恢复，秒限只重试一次',async()=>{
 vi.useFakeTimers();vi.setSystemTime(at('23:59'));
 const fetcher=vi.fn(async()=>Response.json({code:4001,message:'daily_limited'},{status:429}));
 const h=new ThsHTTP(fake,new Limits(),fetcher);
 await expect(h.get('list',{},sig)).rejects.toThrow(dailyLimit);await expect(h.get('list',{},sig)).rejects.toThrow(dailyLimit);
 expect(fetcher).toHaveBeenCalledOnce();vi.setSystemTime(start('2026-12-26'));
 fetcher.mockResolvedValue(Response.json({code:4001,message:'rate_limited'},{status:429})).mockImplementationOnce(async()=>Response.json({code:4001,message:'rate_limited'},{status:429}));
 const result=expect(h.get('list',{},sig)).rejects.toThrow(/请求过快/);
 await vi.advanceTimersByTimeAsync(1100);await result;expect(fetcher).toHaveBeenCalledTimes(3);
});
it.each(['network','5001'])('%s 最多重试两次',async reason=>{
 vi.useFakeTimers();
 const http=vi.fn(async()=>{if(reason==='network')throw Error(fake);return Response.json({code:5001})});
 const result=expect(new ThsHTTP(fake,new Limits(),http).get('list',{},sig)).rejects.toThrow(offline);
 await vi.advanceTimersByTimeAsync(1200);await result;expect(http).toHaveBeenCalledTimes(3);
});
function setup(){
 const root=mkdtempSync(join(tmpdir(),'ma-ths-'));roots.push(root);mkdirSync(join(root,'logs'));
 let saved='',imports=0,returnCode=0;
 const store:Store=async(op,v)=>{
   if(op==='read')return saved?{state:'found',value:saved}:{state:'missing'};
   if(op==='import'){imports++;return {state:'found',value:fake}}
   if(op==='confirm')return {state:'confirmed'};
   saved=op==='save'?v!:'';
   return {state:'ok'};
 };
 const requests:number[]=[];
 const http=async(u:URL,options:RequestInit)=>{
   expect(options.redirect).toBe('manual');expect(options.method).toBe('GET');
   expect(u.href).not.toContain(fake);expect((options.headers as Row)['X-api-key']).toBe(fake);
   requests.push(Date.now());
   if(returnCode===-1)throw Error(fake);
   return Response.json({code:returnCode,message:returnCode===4001?'daily_limited':'',data:demo(check(u,'GET')),request_id:'fake-test'});
 };
 return {root,requests,info:()=>({saved,imports}),change:(v:number)=>returnCode=v,service:()=>new Service(root,store,http as typeof fetch)};
}
it('自动迁移、验证后保存、八项自检、删除后永不再搬、脱敏和每秒限流',async()=>{
 vi.useFakeTimers();vi.setSystemTime(at('15:06'));
 const test=setup(),service=test.service();
 await service.init();
 const checks=service.check();await vi.advanceTimersByTimeAsync(18000);await checks;
 expect(service.status()).toMatchObject({state:'ready',failed:[]});
 const p=join(test.root,'logs','ths-check.json');
 expect(statSync(p).mode&511).toBe(384);
 const log=readFileSync(p,'utf8');
 expect(log).not.toContain(fake);expect(JSON.parse(log).find((x:Row)=>x.bars).bars).toHaveLength(120);
 const reply=await service.query('cn_quote',{codes},sig);
 expect(JSON.stringify([reply,service.status()])).not.toContain(fake);
 expect(test.requests.every((x,i,a)=>i<3||x-a[i-3]>=1000)).toBe(true);
 await service.remove();await test.service().init();
 expect(test.info()).toEqual({saved:'',imports:1});
 await expect(service.query('cn_quote',{codes},sig)).rejects.toThrow(missing);
});
it.each([2001,2003,2004,5002])('失效或临时失败 %i 不保存，临时失败下次重试',async code=>{
 vi.useFakeTimers();vi.setSystemTime(at('15:06'));
 const test=setup();test.change(code);
 const first=test.service().init();await vi.advanceTimersByTimeAsync(2000);await first;
 expect(test.info().saved).toBe('');
 test.change(0);const next=test.service();await next.init();
 expect(test.info().imports).toBe(code===5002?2:1);
 if(code===5002){const result=next.check();await vi.advanceTimersByTimeAsync(16000);await result}
});

import {assertStrategySource} from '../src/market/common.js';
it.each(['同花顺','ths','HiThink','cn_quote','cn_screen','cn_dragon_tiger'])('策略来源拒绝 %s',value=>{
 expect(()=>assertStrategySource({rules:[{condition:{source:value}}]})).toThrow(/同花顺/);
 expect(()=>assertStrategySource({market:'hyperliquid',side:'bothsides'})).not.toThrow();
});
it('个股新闻和公告首屏游标、跳转与解读',async()=>{
 const {get,run}=make();
 const stock=await run('news',{kind:'stock',code:codes[0]});
 const args=get.mock.calls.find(([r])=>r==='news')![1];
 expect(args.offset).toBe('first');
 expect(check(new URL(host+paths.news+'?offset=first&thscode=600519.SH&size=4'),'GET')).toBe('news');
 expect(stock.items[0].link).toMatch(/^https:/);
 const notice=await run('news',{kind:'notice',code:codes[0]});
 expect(notice.items[0].time).toMatch(/\+08:00$/);
 expect((await run('news',{kind:'noticeDetail',seq:'Ab_123.9~+-='})).summary[0].content).toBeTruthy();
 expect(()=>validate('cn_news',{kind:'noticeDetail',seq:'../bad'})).toThrow();
 expect(()=>validate('cn_news',{kind:'flash',seq:'A'})).toThrow();
});
it('十个并发的混合报价只需一份代码表与一个日历',async()=>{
 vi.useFakeTimers();vi.setSystemTime(at('15:06'));
 const seen:Route[]=[];
 const http=async(u:URL)=>{
   const r=check(u,'GET');seen.push(r);
   return Response.json({code:0,data:demo(r)});
 };
 const api=new Provider(new ThsHTTP(fake,new Limits(),http));
 const pending=Promise.all(Array.from({length:10},()=>api.run('cn_quote',{codes},sig)));
 await vi.advanceTimersByTimeAsync(15000);
 expect((await pending).every(x=>x.items.length===3)).toBe(true);
 for(const r of ['calendar','list','stock','index','etf'])expect(seen.filter(x=>x===r)).toHaveLength(1);
});

it('额度日禁跨 Broker 重启，次日恢复，错误码和凭据互不污染',async()=>{
 vi.useFakeTimers();vi.setSystemTime(at('15:06'));
 const t=setup(),s=t.service();
 await s.init();const initial=s.check();await vi.advanceTimersByTimeAsync(15000);await initial;
 const saved=t.service();await saved.init();
 expect(saved.status()).toMatchObject({state:'ready',failed:[],checked:expect.any(String)});
 t.change(4001);
 await expect(saved.query('cn_quote',{codes},sig)).rejects.toThrow(dailyLimit);
 const calls=t.requests.length,two=t.service();await two.init();
 expect(two.status().state).toBe('daily');
 await expect(two.query('cn_quote',{codes},sig)).rejects.toThrow(dailyLimit);
 expect(t.requests).toHaveLength(calls);
 t.change(0);vi.setSystemTime(start('2026-12-26'));
 const later=two.query('cn_quote',{codes},sig);
 await vi.advanceTimersByTimeAsync(2500);expect((await later).items).toHaveLength(3);
 expect(two.status().state).not.toBe('daily');
});
it('迁移断网不标记，重启重试，替换验证失败保留旧值',async()=>{
 vi.useFakeTimers();vi.setSystemTime(at('15:06'));
 const t=setup(),s=t.service();t.change(-1);
 const attempt=s.init();await vi.advanceTimersByTimeAsync(2000);await attempt;expect(s.status().state).toBe('offline');
 t.change(0);const next=t.service();await next.init();
 const done=next.check();await vi.advanceTimersByTimeAsync(15000);await done;
 expect(t.info().imports).toBe(2);
 t.change(2003);
 expect(await next.save(fake)).toBe('invalid');
 expect(t.info().saved).toBe(fake);expect(next.status().state).toBe('ready');
});
it('有等待者时取消单个调用不会中断其他人',async()=>{
 vi.useFakeTimers();const cancel=new AbortController();
 const http=vi.fn(async()=>{await new Promise(r=>setTimeout(r,10));return Response.json({code:0,data:{item:[]}})});
 const session=new ThsHTTP(fake,new Limits(),http);
 const first=session.get('list',{},cancel.signal,6000),second=session.get('list',{},sig,6000);
 cancel.abort();await expect(first).rejects.toThrow();
 await vi.advanceTimersByTimeAsync(20);
 expect((await second).data.item).toEqual([]);expect(http).toHaveBeenCalledOnce();
});

it('财务仅使用 24 个文档指标，区分百分数和倍数，空值保持为空',async()=>{
 const {run}=make(r=>r==='indicators'?{abilities:[{indicators:[
  {index_id:'sale_gross_margin',value:'89.12000000'},
  {index_id:'earned_interest_multiple',value:'4.5'},
  {index_id:'inventory_turnover_ratio',value:null}
 ]}]}:demo(r));
 const f=await run('fundamentals',{codes:[codes[0]]});
 expect(f.metrics).toHaveLength(24);
 expect(f.metrics.find((x:Row)=>x.id==='sale_gross_margin')).toMatchObject({valuePct:89.12});
 expect(f.metrics.find((x:Row)=>x.id==='earned_interest_multiple')).toMatchObject({value:4.5,unit:'倍'});
 expect(f.metrics.find((x:Row)=>x.id==='inventory_turnover_ratio')).toMatchObject({value:null});
 expect(f.absentIndicators).toHaveLength(21);
});
it('盘前日期和来源时间互不混用，缓存有明确有效期',async()=>{
 vi.useFakeTimers();vi.setSystemTime(at('14:00'));
 const get=vi.fn(async(u:URL)=>Response.json({code:0,data:demo(check(u,'GET'))}));
 const api=new Provider(new ThsHTTP(fake,new Limits(),get));
 const go=()=>api.run('cn_quote',{codes:[codes[0]]},sig);
 const first=await go();vi.setSystemTime(at('14:00')+4999);
 expect((await go()).fetchedAt).toBe(first.fetchedAt);
 vi.setSystemTime(at('14:00')+5000);expect((await go()).fetchedAt).not.toBe(first.fetchedAt);
 vi.setSystemTime(start('2026-12-26')+3600000);
 const after=await go();expect(after.tradeDate).toBe(day);expect(after.session).toBe('休市');
 expect(get.mock.calls.filter(([u])=>u.pathname===paths.calendar)).toHaveLength(2);
});


it('选股快照新增证券绕过 HTTP 旧表缓存重新查一次，缺名跳过并报告',async()=>{
 vi.useFakeTimers();vi.setSystemTime(at('15:06'));
 const rows=stocks(5);
 let tableCalls=0;
 const http=async(u:URL)=>{
   const r=check(u,'GET');
   const data=r==='list'?{item:++tableCalls===1?rows.slice(0,1):[...rows.slice(0,3),{...rows[3],name:'   '}]}:
     r==='stock'?{total:rows.length,item:rows}:demo(r);
   return Response.json({code:0,data});
 };
 const provider=new Provider(new ThsHTTP(fake,new Limits(),http));
 const pending=provider.run('cn_screen',{},sig).catch(e=>({error:e.message} as Row));
 await vi.advanceTimersByTimeAsync(4000);
 const out=await pending;
 expect(out).toMatchObject({total:5,skippedMissingNames:2,matched:2});
 expect(tableCalls).toBe(2);
 expect(out.note).toContain('跳过 2 只');
 expect(out.items.map((x:Row)=>x.code)).toEqual(['600000.SH','600002.SH']);
 const repeat=await provider.run('cn_screen',{excludeST:false},sig);
 expect(repeat.items).toHaveLength(3);
 expect(tableCalls).toBe(2);
});
it('更新后名字补齐，不少报新证券',async()=>{
 const rows=stocks(3);
 let n=0;
 const {run}=make(r=>r==='list'?{item:rows.slice(0,++n===1?1:3)}:r==='stock'?{total:3,item:rows}:demo(r));
 const result=await run('screen');
 expect(result).toMatchObject({skippedMissingNames:0,matched:2});
 expect(n).toBe(2);
});

async function largeResult(kind:string,longURL=false){
 vi.useFakeTimers();vi.setSystemTime(at('15:06'));
 const root=mkdtempSync(join(tmpdir(),'ths-news-'));roots.push(root);mkdirSync(join(root,'logs'));
 const store:Store=async()=>({state:'found',value:fake});
 const items=Array.from({length:20},(_,i)=>({title:'标题'.repeat(50),seq:String(1000+i),time:1780000000,
   pc_url:'https://example.org/'+(longURL?'a'.repeat(465):'news')+i,
   [kind==='anomaly'?'analysis_content':'summary']:'快讯😀'.repeat(75)}));
 const service=new Service(root,store,async u=>{
   if(!(u instanceof URL))throw new Error('预期 URL 请求');
   const route=check(u,'GET');
   const data=['flash','news','notice','anomaly'].includes(route)?{items}:demo(route);
   return Response.json({code:0,data});
 });
 await service.init();
 const pending=service.query('cn_news',{kind,limit:20,code:codes[0]},sig);
 await vi.advanceTimersByTimeAsync(5000);
 return pending;
}
it.each(['flash','stock','notice','anomaly'])('20 条长新闻 %s 必须先缩摘要且计入整帧字节',async kind=>{
 const result=await largeResult(kind);
 expect(Buffer.byteLength(JSON.stringify({id:'a'.repeat(64),result})+'\n')).toBeLessThanOrEqual(16384);
 expect(result).toMatchObject({returnedCount:20,truncated:true});
 expect(result.items).toHaveLength(20);
 expect(result.items.every((x:Row)=>x.summary.length>0&&[...x.summary].length<200&&!/[\ud800-\udfff]/u.test(x.summary))).toBe(true);
 expect(result.items[19].seq).toBe('1019');
});
it('摘要缩短仍超长才减少条数，保序保留链接',async()=>{
 const result=await largeResult('notice',true);
 expect(result.items.length).toBeLessThan(20);
 expect(result.items.length).toBeGreaterThan(0);
 expect(result.returnedCount).toBe(result.items.length);
 expect(result.items[0].link.endsWith('0')).toBe(true);
 expect(Buffer.byteLength(JSON.stringify({id:'b'.repeat(64),result})+'\n')).toBeLessThanOrEqual(16384);
});


it('大批涨停池也要限制字节数，明确条数和截断状态',async()=>{
 const root=mkdtempSync(join(tmpdir(),'ths-pool-'));roots.push(root);mkdirSync(join(root,'logs'));
 const service=new Service(root,async()=>({state:'found',value:fake}),async u=>{
   if(!(u instanceof URL))throw new Error('预期 URL 请求');
   const route=check(u,'GET');
   const data=route==='down'?{item:stocks(50).map(x=>({...x,limit_up_reason:'原因'.repeat(100)}))}:demo(route);
   return Response.json({code:0,data});
 });
 await service.init();
 const result=await service.query('cn_limit_up',{pool:'down',limit:50},sig);
 expect(Buffer.byteLength(JSON.stringify({id:'b'.repeat(64),result})+'\n')).toBeLessThanOrEqual(16384);
 expect(result.returnedCount).toBe(result.items.length);
 expect(result.truncated).toBe(true);
});

it('龙虎榜逐行识别 limit_reason，首行没给不误判整表，未给值不臆造',async()=>{
 vi.useFakeTimers();vi.setSystemTime(at('14:00'));
 const audit={ids:[] as string[],fields:[] as string[]};
 const provider=new Provider({get:async (r:Route)=>({requestId:'fixture',fetchedAt:Date.now(),
  data:r==='board'?{trade_date:day,stock_items:[{thscode:codes[0],net_value:5},{thscode:'600000.SH',net_value:1,limit_reason:'合成原因'}]}:demo(r)})});
 const out=await provider.run('cn_dragon_tiger',{board:'all'},sig,audit);
 expect(audit.fields).toContain('board.limit_reason');
 expect(out.items[1].reason).toBe('合成原因');
 expect(out.items[0].reason??null).toBeNull();
});
it('基本面四个同比字段按 index_id 核对，区分未给、零值和空值',async()=>{
 vi.useFakeTimers();vi.setSystemTime(at('14:00'));
 const ids=['net_profit','operating_income','operating_profit','operating_cash_net'].map(x=>x+'_yoy_growth_ratio');
 for(const present of [true,false]){
  const {run}=make(r=>r==='indicators'?{abilities:[{indicators:[{index_id:'sale_gross_margin',value:'3'},
   ...present?ids.map((index_id,i)=>({index_id,value:[0,null,1.5,-2][i]})):[]]}]}:demo(r));
  const out=await run('fundamentals',{codes:[codes[0]]});
  expect(out.absentIndicators.filter((id:string)=>ids.includes(id))).toEqual(present?[]:ids);
  expect(ids.map(id=>out.metrics.find((m:Row)=>m.id===id).valuePct)).toEqual(present?[0,null,1.5,-2]:[null,null,null,null]);
 }
});

it('候选凭据必须取到指定股票的有效现价，缺失或无权时不保存',async()=>{
 const root=mkdtempSync(join(tmpdir(),'ma-ths-check-'));roots.push(root);mkdirSync(join(root,'logs'))
 let writes=0
 const store:Store=async op=>{if(op==='save')writes++;return {state:'ok'}}
 const probe=new Service(root,store,async u=>{
   if(!(u instanceof URL)) throw Error('expected url')
   const type=check(u,'GET')
   return Response.json({code:0,data:type==='stock'?{item:[]}:demo(type)})
 })
 expect(await probe.save(fake)).not.toBe('ok')
 expect(writes).toBe(0)
 expect(probe.status().connected).toBe(false)
})

