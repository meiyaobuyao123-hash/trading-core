import {test,expect} from 'vitest';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {Frames,pack,protocolNumbers,OpenD} from '../src/data/opend.js';
import {Tracker} from '../src/data/tracker.js';
import {Securities,security} from '../src/data/securities.js';
import {Funds} from '../src/data/fund.js';
type R=Record<string,any>;
const fixture='fixture-only-credential';
const mockId='9'.repeat(19);
const reply=(id:number,c:R={}):R=>{
 switch(id){
 case 1001:return {serverVer:1,loginUserID:'1',connID:'1',connAESKey:'fixture',keepAliveInterval:30};
 case 1002:return {qotLogined:true,trdLogined:true,marketHK:3,marketUS:3,marketSH:3,marketSZ:3,marketHKFuture:3,serverVer:1,serverBuildNo:1,time:3};
 case 2001:return {accList:[{trdEnv:0,accID:mockId,trdMarketAuthList:[1,2]}]};
 case 2101:return {header:c.header,funds:{power:1,totalAssets:2,cash:3,marketVal:4,frozenCash:0,debtCash:0,avlWithdrawalCash:0}};
 default:return {header:c.header};
 }
};
test('2C-1/2/3 连接前检查固定 IP、通道和协议编号',async()=>{
 expect(protocolNumbers).toEqual([1001,1002,1003,1004,2001,2101,2102,2201,3103,3104,3202,3203,3219,3223,3262]);
 expect(()=>pack(9999,1,{})).toThrow('未批准');
 await expect(new OpenD().open('localhost',11111)).rejects.toThrow('本机');
 await expect(new OpenD('quotes').call(2001,{})).rejects.toThrow('不属于');
 await expect(new OpenD('assets').call(3202,{})).rejects.toThrow('不属于')
});
test('2C-4 半包、粘包、损坏、异常长度',()=>{
 const numbers:number[]=[];
 const decoder=new Frames((_,n)=>numbers.push(n));
 const a=pack(1001,77,reply(1001),true);
 decoder.accept(a.subarray(0,42));expect(numbers).toHaveLength(0);
 decoder.accept(Buffer.concat([a.subarray(42),a]));expect(numbers).toEqual([77,77]);
 a[45]^=1;
 expect(()=>decoder.accept(a)).toThrow('校验');
 a.writeUInt32LE(9000000,12);
 expect(()=>new Frames(()=>{}).accept(a)).toThrow('帧头')
});
test('2C-4/5/6 仅本测试创建的随机端口，断开并重连，编号不损失精度',async()=>{
 const frames:number[]=[],echo:string[]=[];
 let end=()=>{};
 const server=createServer(socket=>{
   end=()=>{socket.destroy()};
   const d=new Frames((id,seq,v)=>{
     frames.push(id);if(v.c2s.header)echo.push(v.c2s.header.accID);
     socket.write(pack(id,seq,reply(id,v.c2s),true));
   },false);
   socket.on('data',b=>d.accept(Buffer.from(b)))
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const port=(server.address() as any).port,cl=new OpenD();
 try{
  const choices=await cl.open('127.0.0.1',port);
  expect(choices).toHaveLength(2);
  expect(JSON.stringify(choices)).not.toContain(mockId);
  const pane=await cl.view(choices[0].ref);
  expect(pane).toMatchObject({env:'test',market:'HK',balance:3,suffix:mockId.slice(-4)});
  expect(echo).toEqual([mockId,mockId,mockId]);
  await expect(cl.call(9999,{})).rejects.toThrow();
  expect(frames).toEqual([1001,1002,2001,2101,2102,2201]);
  end();await new Promise(r=>setTimeout(r,60));expect(cl.connected).toBe(false);
  expect(await cl.open('127.0.0.1',port)).toEqual(choices);
 }finally{cl.close();server.close()}
});
test('只读查询、两地上市消歧、缺失代码',async()=>{
 const sec=new Securities({connected:true,call:async id=>id===3262?{search_quote_list:[{market:1,code:'09988',sec_type:3,name:'阿里巴巴'},{market:11,code:'BABA',sec_type:3,name:'Alibaba'}]}:{snapshotList:[{basic:{type:3,security:security('US.BABA'),name:'Alibaba',curPrice:20,lastClosePrice:10,lotSize:1}}]}});
 expect((await sec.query('sec_search',{query:'阿里巴巴'}) as any).askMarket).toBeTruthy();
 expect(await sec.query('sec_quote',{codes:['HK.09988','US.BABA']})).toMatchObject({missing:['HK.09988'],items:[{currency:'USD',changePct:100}]});
 await expect(sec.query('sec_candles',{code:'US.BABA',limit:301})).rejects.toThrow();
 expect(()=>security('HK.1')).toThrow()
});
function gateway(){
 let time=100,stored='',count=0,failed=false;
 const service=new Funds(async(op:string,data?:string)=>{
  if(op==='read')return stored;
  stored=data??'';return 'ok'
 },'generated-device',async(url,init)=>{
   const path=String(url).split('/').pop();
   expect(init?.redirect).toBe('error');
   const data=path==='session'?{sessionId:'idfixture',sdkPollToken:'fixture',expiresIn:120}:path==='polling-status'?{status:'APPROVED',authorizationCode:'fixture'}:path==='exchange'?{accessKey:'fixture',secretKey:fixture,refreshToken:'fixture',deviceHash:'fixture'}:path==='work'?{workToken:fixture}:null;
   if(data)return Response.json({code:0,data});
   count++;
   if(failed)return new Response('',{status:503});
   return Response.json({ok:true,data:{fundPositonCombinedList:[{fundCode:'000001',fundName:'合成',totalAmount:12,combineFlag:true}]}});
 },()=>time);
 return {service,now:(t:number)=>time=t,fail:()=>failed=true,storage:()=>stored,n:()=>count}
}
test('基金扫码、确认后才保存、七类合并、失败保留旧时间、断开',async()=>{
 const g=gateway(),f=g.service;
 const scan=await f.start();
 expect(JSON.stringify(scan)).not.toContain('sdkPollToken');
 expect(await f.poll()).toBe('等待核对保存');expect(g.storage()).toBe('');
 await f.confirm();
 const before=await f.view();expect(before.state).toBe('已连接');
 expect(g.n()).toBe(7);expect(before.items).toHaveLength(1);expect(JSON.stringify(before)).not.toContain(fixture);
 g.fail();expect(await f.view()).toMatchObject({stale:true,at:before.at});
 await f.disconnect();expect(g.storage()).toBe('');
});
test('基金扫码过期、取消不可保存',async()=>{
 const g=gateway();await g.service.start();g.now(600000);
 await expect(g.service.poll()).rejects.toThrow('过期');
 await g.service.start();g.service.cancel();await expect(g.service.confirm()).rejects.toThrow();
 expect(g.storage()).toBe('')
});
test('分群目录、汇总、时序、持仓量和脱敏画像',async()=>{
 const address='0x'+'a'.repeat(40);
 const t=new Tracker(':memory:',async()=>fixture,async u=>{
  const path=new URL(String(u)).pathname;
  return Response.json(path.endsWith('segments')?[{id:1,name:'鲸鱼'}]:path.endsWith('summary')?{openPerpsSummary:{totalLong:9}}:path.endsWith('wallets')?{items:[{address,countOpenPerps:1}]}:{items:[{positionCount:9}]})
 });
 expect((await t.query('ht_cohort_now',{})).items).toHaveLength(1);
 expect((await t.query('ht_cohort_now',{cohortIds:[1]})).items[0].totalLong).toBe(9);
 expect((await t.query('ht_cohort_history',{cohortId:1})).count).toBe(1);
 expect((await t.query('ht_coin_positions',{coin:'ETH'})).count).toBe(1);
 const v=await t.query('ht_wallet',{address});
 expect(v.profile.countOpenPerps).toBe(1);
 expect(JSON.stringify(v)).not.toContain(address);
 expect(t.usage().month).toBe(5);
 await expect(t.query('ht_cohort_now',{cohortIds:[0]})).rejects.toThrow()
});
test.each([403,451,429])('HyperTracker %i 后不再请求',async status=>{
 let n=0;
 const t=new Tracker(':memory:',async()=>fixture,async()=>{n++;return new Response('',{status})});
 for(let i=0;i<2;i++)await expect(t.query('ht_cohort_now',{})).rejects.toThrow();
 expect(n).toBe(1)
});
test('HyperTracker 并发合并，分钟份额不可借用',async()=>{
 let n=0;
 const t=new Tracker(':memory:',async()=>fixture,async()=>{n++;return Response.json({items:[{positionCount:n}]})},()=>1800000000000);
 const query=(i:number)=>t.query('ht_coin_positions',{coin:'B'+i});
 await Promise.all([query(1),query(1)]);expect(n).toBe(1);
 for(let i=2;i<=40;i++)await query(i);
 await expect(query(41)).rejects.toThrow('上限');expect(n).toBe(40);
});

test('连接 HyperTracker 需要分群摘要可读，只有目录时不能启用',async()=>{
 let allow=false;
 const t=new Tracker(':memory:',async()=>undefined,async u=>{
   const path=new URL(String(u)).pathname
   if(path.endsWith('/segments'))return Response.json([{id:1,name:'示例'}])
   if(!path.endsWith('/segments/1/summary')) throw Error('wrong route')
   return Response.json(allow?{openPerpsSummary:{totalLong:0}}:{})
 })
 expect(await t.validateCandidate('only-local-test')).toBe(false)
 allow=true
 expect(await t.validateCandidate('only-local-test')).toBe(true)
 expect(t.usage().month).toBe(4)
})


test('免费预算跨分钟，80 点只提醒一次，满额阻止请求并在 UTC 新日恢复',async()=>{
 let now=Date.UTC(2026,11,31),n=0
 const t=new Tracker(':memory:',async()=>fixture,async()=>{n++;return Response.json({items:[{positionCount:n}]})},()=>now)
 const query=()=>t.query('ht_coin_positions',{coin:'BTC'})
 for(let i=0;i<100;i++){await query();now+=61000;if(i===79){expect(t.takeWarning()).toBe(true);expect(t.takeWarning()).toBe(false)}}
 await expect(query()).rejects.toThrow('上限');expect(n).toBe(100)
 now+=86400000;await query();expect(t.usage()).toMatchObject({plan:'Free',limit:100,used:1})
 t.setPlan('Surge');expect(t.usage()).toMatchObject({plan:'Surge',limit:150000})
 expect(()=>t.setPlan('xx')).toThrow()
})
