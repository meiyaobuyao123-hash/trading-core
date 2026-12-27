import {it,expect,vi,afterEach} from 'vitest';
import {readFileSync} from 'node:fs';
import {Markets} from '../src/market/index.js';
import {validateHL,info} from '../src/market/hyperliquid.js';
import {assertStrategySource,Budget,Cache,parse} from '../src/market/common.js';
import {book,candles,funding,num} from '../src/market/metrics.js';
afterEach(()=>vi.useRealTimers());
const sample=(s:string)=>JSON.parse(readFileSync(new URL('./samples/hyperliquid-'+s+'.json',import.meta.url),'utf8'));
const raw=Array.from({length:51},(_,i)=>({start:i*100+1,end:i*100+99,open:String(i+1),close:String(i+1),high:String(i+2),low:String(i+1),volume:'10'}));
it('独立算术级数，排除第 51 根未收盘高价',()=>{
 const r=candles([...raw.slice(0,-1),{...raw[50],high:'9000',volume:'80000'}],5010,100);
 expect(r.bars.length).toBe(30);expect(r.bars.at(-1)?.closed).toBe(false);
 expect(r.indicators).toEqual({ema20:'40.5',ema50:'25.5',rsi14:'100',atr14:'2',high20:'51',low20:'31',volumeRatio:'1'});
 expect(r.asOf).toBe(4999);
});
it('零成交量、平价、短序列和坏数据',()=>{
 const bars=raw.map(b=>({...b,high:'1',low:'1',open:'1',close:'1',volume:'0'}));
 expect(candles(bars,5100,51).indicators).toMatchObject({volumeRatio:null,rsi14:'50'});
 expect(candles(raw,5100,3).indicators.ema20).toBeNull();
 expect(candles(raw.slice(0,1),1,1).asOf).toBeNull();
 expect(()=>candles([],1,1)).toThrow();expect(()=>num('Infinity')).toThrow();
});
it('盘口深度不完整和完整覆盖',()=>{
 expect(book([['99','2']],[['101','3']],null)).toMatchObject({note:null,spreadBps:'200'});
 expect(book([['99.99','1']],[['100.01','1']],12).note).toBeTruthy();
 expect(()=>book([['101','2']],[['101','3']],null)).toThrow();
});
it.each([4,8,1])('资金结算 %i 小时，特殊费率不入均值',(h)=>{
 const r=funding([{time:1,kind:'Regular',rate:'0.004'},{time:3,kind:'Special',rate:'0.09'},
   {time:1+h*3600000,kind:'Regular',rate:'-0.002'}],8);
 expect(r).toMatchObject({hours:h,positive:'0.5',negative:'0.5',mean:'0.001',hourly:String(.001/h)});
 expect(r.special.length).toBe(1);expect(r.daily[0].total).toBe('0.002');
 expect(funding([],8).mean).toBeNull();
});
it.each([['https://example.invalid',{}],[info,{type:'metaAndAssetCtxs',dex:'x'}],[info,{type:'l2Book',coin:'X',user:'x'}],
 [info,{type:'candleSnapshot',req:{coin:'BTC',extra:1}}],[info,{type:'exchange'}],[info,{type:'fundingHistory',coin:'BTC',startTime:0,endTime:1}]])('拒绝未授权 HL 请求 %#',(url,body)=>expect(()=>validateHL(url,body)).toThrow());
it('只有精确方法和工具参数',()=>{
 for(const [method,args] of Object.entries({'market.overview':{coins:[]},'market.funding':{days:31,coin:'BTC'},
 'market.orderbook':{coin:'x:P'},'market.candles':{coin:'BTC',interval:'1m'},'market.foo':{},'market.constructor':{}}))
   expect(()=>parse(method,args)).toThrow();
 for(const args of [{market:'spot'},{coin:'BTC',url:info},{coin:'BTC',source:'x'},{coin:'../'},{coin:'BTC',limit:301,interval:'1h'}])
   expect(()=>parse('market.candles',args)).toThrow();
});
it('权重预算与恢复',()=>{
 vi.useFakeTimers();const b=new Budget(3);b.take(3);expect(()=>b.take(1)).toThrow();
 vi.advanceTimersByTime(60000);b.take(1);b.wait(3000);expect(()=>b.take(1)).toThrow();vi.advanceTimersByTime(3000);b.take(2);
});
it('同查询合并，独立取消，不缓存失败',async()=>{
 const c=new Cache(),ac=new AbortController(),b=new AbortController();
 const load=vi.fn(async()=>42);
 const one=c.get('s',1,ac.signal,load),two=c.get('s',1,b.signal,load);ac.abort();
 await expect(one).rejects.toThrow();expect(await two).toBe(42);expect(load).toHaveBeenCalledTimes(1);
 await expect(c.get('z',5,b.signal,async()=>{throw Error('bad')})).rejects.toThrow();
 expect(await c.get('z',5,b.signal,load)).toBe(42);
});
it('四个默认工具重放公开结构，只访问主永续，缓存按期释放',async()=>{
 vi.useFakeTimers();const rows=sample('candleSnapshot');vi.setSystemTime(rows.at(-1).T);
 const send=vi.fn(async(url:any,opts:any)=>{
    expect(url).toBe(info);expect(opts.redirect).toBe('error');expect(opts.headers).toEqual({'Content-Type':'application/json'});
    const type=JSON.parse(opts.body).type;let data=sample(type);
    if(type==='fundingHistory')data=data.map((r:any,i:number)=>({...r,time:Date.now()-(data.length-i)*3600000}));
    return Response.json(data);
 });
 const api=new Markets(send);
 for(const [method,args] of Object.entries({overview:{coins:['btc']},orderbook:{coin:'BTC'},candles:{coin:'BTC',interval:'1h'},funding:{coin:'BTC'}})){
    const r=await api.query('market.'+method,args);
    expect(r).toMatchObject({symbol:'BTC',source:'hyperliquid',quote:'USDC',stale:false,environment:'live'});
    expect(await api.query('market.'+method,args)).toBe(r);
 }
 expect(send).toHaveBeenCalledTimes(4);
 await expect(api.query('market.overview',{coins:['BTX']})).rejects.toThrow(/候选 BTC/);
 vi.advanceTimersByTime(5001);await api.query('market.overview',{coins:['BTC']});expect(send).toHaveBeenCalledTimes(5);
});
it.each(['网格','补仓','单笔','分批','移动止损','定投','自定义'])('策略 %s 拒绝币安引用',kind=>{
 expect(()=>assertStrategySource({kind,params:[{source:'binance'}]})).toThrow();
 expect(()=>assertStrategySource({kind,source:'hyperliquid'})).not.toThrow();
});
it('构建物没有账户依赖、签名和凭据代码',()=>{
 const text=readFileSync('dist/public-broker.mjs','utf8');
 // 公共响应的权重头是必读项。除此之外禁止任何 X-MBX 头，尤其是请求鉴权头。
 expect(text.replaceAll('x-mbx-used-weight-1m','')).not.toMatch(/exchange-helper|NativeCredentials|FileRepository|TradingService|createHmac|apiKey|X-MBX|ccxt|\/account|privateKey|signature=/i);
});

it('界面发布声明引用的入口清单必须与源码逐字节一致',()=>{
 const declared='dist/types/packages/core/src/entrances.json';
 expect(readFileSync(declared,'utf8')).toBe(readFileSync('packages/core/src/entrances.json','utf8'));
});


it('market_candles 计算已收盘指标距查询的整分钟数，缓存命中跨分钟时更新',async()=>{
 const rows=sample('candleSnapshot');
 const end=rows.at(-1).T;
 vi.useFakeTimers();vi.setSystemTime(end+194*60000+55000);
 const send=vi.fn(async(_url:any,opts:any)=>Response.json(sample(JSON.parse(opts.body).type)));
 const api=new Markets(send),args={coin:'BTC',interval:'1h'};
 const r=await api.query('market.candles',args);
 expect(r.asOfAgeMinutes).toBe(194);
 vi.advanceTimersByTime(6000);
 const later=await api.query('market.candles',args);
 expect(later.asOfAgeMinutes).toBe(195);
 expect(later.fetchedAt).toBe(r.fetchedAt);
 expect(r.asOfAgeMinutes).toBe(194);
 expect(send).toHaveBeenCalledTimes(2);
});
it('market_candles 没有收盘时间时不伪造分钟数',async()=>{
 const row=sample('candleSnapshot').at(-1);
 vi.useFakeTimers();vi.setSystemTime(row.T-1);
 const api=new Markets(async(_url:any,opts:any)=>Response.json(JSON.parse(opts.body).type==='candleSnapshot'?[row]:sample('metaAndAssetCtxs')));
 const r=await api.query('market.candles',{coin:'BTC',interval:'1h'});
 expect(r).toMatchObject({asOf:null,asOfAgeMinutes:null});
});
