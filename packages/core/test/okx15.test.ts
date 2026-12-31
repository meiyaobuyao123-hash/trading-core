import {it,expect} from 'vitest'
import {randomBytes,createHmac} from 'node:crypto'
import {Okx,contracts} from '../src/trade/adapters/okx.js'
import {fixture} from './sim15.js'
it('rejects fractional lots',()=>{
 expect(()=>contracts('0.25',{ctVal:'0.1',lot:'1',min:'1'})).toThrow()
})
for(const market of ['spot','perp'] as const)it('OKX '+market+' validates each receipt, headers, contracts and stop',async()=>{
 const f=fixture('okx'),secret=randomBytes(32)
 const g={...f.grant,strategy:'ok',market,environment:'demo' as const}
 f.broker.confirm(g);f.rules.volume='10000000'
 const sent:any[]=[]
 const api=new Okx({time:f.host.time,position:f.api.position,snapshot:f.api.snapshot,target:id=>f.broker.db.find(id)!},
  {api:'synthetic',pass:'test-only',secret,live:false,symbol:market==='perp'?'ETH-USDT-SWAP':'ETH-USDT',ctVal:'0.1',lot:'1',min:'1',lastUse:0,ipBound:false},
  async r=>{
   const u=new URL(r.url),p=u.pathname,h=r.headers
   expect(h['x-simulated-trading']).toBe('1')
   expect(h['OK-ACCESS-SIGN']===createHmac('sha256',secret).update(h['OK-ACCESS-TIMESTAMP']+r.method+p+u.search+(r.body||'')).digest('base64')).toBe(true)
   let x
   if(p.endsWith('set-leverage'))x={mgnMode:'isolated',lever:'1'}
   else if(r.method==='POST'){
    expect(h.expTime).toBe(String(f.state.now+15000))
    sent.push(JSON.parse(r.body!))
    x={sCode:sent.length===1?'51000':'0',ordId:'33',algoId:'34'}
   }else if(p.endsWith('config'))x={perm:'read_only,trade',acctLv:'2',posMode:'net_mode'}
   else if(p.endsWith('balance'))x={totalEq:'100'}
   else if(p.endsWith('fee'))x={taker:'-0.001'}
   else if(p.endsWith('algo'))x={state:'live',algoId:'34'}
   else {x={state:'filled',ordId:'33',avgPx:'10',accFillSz:market==='perp'?'20':'2'};f.state.qty='2'}
   return {body:{code:'0',data:[x]},status:200,headers:new Headers()}
  })
 f.host.venue=()=>api
 expect(api.reminder()).toBe(true);await api.verify();expect(api.reminder()).toBe(false)
 expect((await f.broker.submit({...f.intent,strategy:'ok'})).state).toBe('rejected')
 await expect(f.broker.submit({...f.intent,round:2,strategy:'ok'})).rejects.toThrow(/已结束/)
 expect(sent).toHaveLength(1)
 f.broker.confirm({...g,strategy:'ok2'})
 expect((await f.broker.submit({...f.intent,round:2,strategy:'ok2'})).state).toBe('filled')
 expect(sent[2]).toMatchObject({tdMode:market==='perp'?'isolated':'cash',ordType:'conditional',slOrdPx:'-1',sz:market==='perp'?'20':'2',slTriggerPxType:market==='perp'?'mark':'last'})
 api.destroy();f.broker.db.close()
})
