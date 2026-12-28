import {it,expect} from 'vitest';
import {build,choose,Catalog,change} from '../src/market/catalog/catalog.js';
import {Wire} from '../src/market/catalog/wire.js';
import {possibleSplit,session} from '../src/market/catalog/session.js';
import {fixture,frozen} from './frozen.js';
const futures=build('usdm',frozen('usdm-exchangeInfo')).rows;
const group=frozen('spot-group').symbols.map((s:any)=>s.baseAsset);
const spot=build('spot',frozen('spot-exchangeInfo'),group).rows;
it('实测分类、未识别类型与倍率',()=>{
 expect(futures).toHaveLength(983);
 expect(futures.filter(x=>x.kind==='other')).toHaveLength(3);
 expect(choose(futures,'PEPE','perp')).toMatchObject({symbol:'1000PEPEUSDT',unitMultiplier:1000});
 expect(choose(futures,'XAU','perp')).toMatchObject({kind:'commodity',quote:'USDT'});
 expect(choose(futures,'TSLA','perp')).toMatchObject({region:'us',kind:'stock'});
 expect(choose(futures,'TENCENT','perp')).toMatchObject({region:'hk',kind:'stock'});
 expect(choose(spot,'TSLA','spot')).toMatchObject({symbol:'TSLABUSDT',underlyingConfirmed:true});
 for(const name of ['BNB','ARB','SHIB'])expect(choose(spot,name,'spot').kind).toBe('crypto');
 expect(spot.filter(s=>s.kind==='stock')).toHaveLength(131);
});
it('失效权限组完全弃用且提示，单侧依据不确认',()=>{
 const data=build('spot',frozen('spot-exchangeInfo'),['BNB']);
 expect(data.warning).toContain('随包');
 expect(choose(data.rows,'TSLAB','spot').underlyingConfirmed).toBe(false);
 expect(choose(data.rows,'BNB','spot').kind).toBe('crypto');
});
it('简称碰撞按市场，中文及其他计价，已结算和未知标的',()=>{
 const f=(baseAsset:string,status='TRADING')=>({baseAsset,symbol:baseAsset+'USDC',quoteAsset:'USDC',status,contractType:'PERPETUAL',underlyingType:'NEW'});
 const rows=[...futures,...build('spot',{symbols:[f('中文'),f('TSLA'),f('TEST','BREAK')]}).rows];
 expect(choose(rows,'TSLA','spot').kind).toBe('crypto');
 expect(choose(rows,'中文','spot').quote).toBe('USDC');
 expect(()=>choose(rows,'TEST','spot')).toThrow(/暂停/);
 const x=build('usdm',{symbols:[f('A')]}).rows[0];expect(x).toMatchObject({kind:'other',unknownType:'NEW'});
 expect(change(x,[])).toContain('下线');expect(change(x,[{...x,kind:'stock'}])).toContain('换类');
 expect(change(x,[{...x,status:'SETTLING'}])).toContain('结算');
});
it('品种表惰性加载和离线冷启动、并发合并',async()=>{
 let disk:any,hits=0;
 const store={read:()=>disk,write:(_v:string,s:any)=>disk=s};
 const sig=AbortSignal.timeout(1000);
 const c=new Catalog(new Wire(async u=>{hits++;return Response.json(fixture(u))}),store);
 expect(hits).toBe(0);
 const [sheet]=await Promise.all(Array.from({length:30},()=>c.get('usdm',sig,true)));expect(hits).toBe(1);
 await c.get('usdm',sig);expect(hits).toBe(1);
 const off=new Catalog(new Wire(async()=>{throw Error('offline')}),store);
 expect(await off.get('usdm',sig)).toMatchObject({stale:true,asOf:sheet.asOf})
});
it('拒绝超大响应与无效品种',async()=>{
 await expect(new Wire(async()=>new Response(new Uint8Array(8388609))).get('spot','exchangeInfo',{symbolStatus:'TRADING',showPermissionSets:'false'},new Set())).rejects.toThrow(/过大/);
 for(const x of [null,{symbols:[]},{symbols:[{}]}])expect(()=>build('spot',x)).toThrow()
});
it('用真实时间表，缺市场、过期和未知时段均返回空',()=>{
 const t=frozen('usdm-tradingSchedule');
 const row=t.marketSchedules.EQUITY.sessions.find((x:any)=>x.type==='REGULAR');
 expect(session(t,'us',row.startTime).session).toBe('regular');
 expect(session(t,'us',0).session).toBeNull();expect(session(undefined,'us',row.startTime).session).toBeNull();
 row.type='FUTURE';expect(session(t,'us',row.startTime).session).toBeNull();
 delete t.marketSchedules.EQUITY;expect(session(t,'us',row.startTime).session).toBeNull()
});
it('夏令时切换、半日市、节假日和周末均用交易所时刻',()=>{
 const day=(d:string,h:number)=>Date.parse(d+'T'+h+':30:00Z');
 const rows=[['2026-03-06',14,21],['2026-03-09',13,20],['2026-11-27',14,18]].map(([d,h,e])=>({startTime:day(String(d),Number(h)),endTime:day(String(d),Number(e))-1800000,type:'REGULAR'}));
 const t:any={marketSchedules:{EQUITY:{sessions:[...rows,{type:'NO_TRADING',startTime:rows[0].endTime,endTime:rows[1].startTime},{type:'NO_TRADING',startTime:day('2026-11-26',12),endTime:rows[2].startTime}]}}};
 expect(session(t,'us',day('2026-03-07',15)).session).toBe('closed');
 expect(session(t,'us',day('2026-11-26',15)).session).toBe('closed');
 for(const r of rows){
   expect(session(t,'us',r.startTime).session).toBe('regular');
   expect(session(t,'us',r.startTime-1).session).not.toBe('regular');
   expect(session(t,'us',r.endTime).session).not.toBe('regular')
 }
});
it('疑似拆股标志只考虑超过 35% 且接近比例的跳变',()=>{
 for(const [close,v] of [['50',true],['201',true],['61',false],['95',false]] as const)expect(possibleSplit([{close:'100'},{close}])).toBe(v);
});
