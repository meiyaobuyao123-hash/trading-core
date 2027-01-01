import {test,expect} from 'vitest'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {FundDesktop} from '../src/trade/fund-desktop.js'
import {direct} from '../src/trade/adapters/transport.js'
test('同花顺独立进程：协议、权限、限额、二次核对、申赎撤和中断恢复',async()=>{
 const p=fork('scripts/fund-demo.mjs',['--full'],{env:{},execArgv:[],silent:true})
 const command=async(message:object)=>{const q=once(p,'message');p.send(message);return (await q)[0]}
 try{
  const [{port}]=await once(p,'message')
  const prefs=new Map<string,any>(),db={get:<T>(k:string)=>structuredClone(prefs.get(k)) as T,set:(k:string,v:unknown)=>{prefs.set(k,structuredClone(v))}}
  let scopes=['buy','redeem'],now=Date.now()
  const desk=()=>new FundDesktop(db,()=>true,work=>work(Buffer.from('demo-fund'),scopes),(r,s)=>{
   expect(new URL(r.url).origin).toBe('https://trade.5ifund.com')
   return direct({...r,url:r.url.replace('https://trade.5ifund.com','http://127.0.0.1:'+port)},s)
  },()=>now)
  let api=desk()
  const act=(x:any):Promise<any>=>api.action(x)
  const limits={step:'enable',single:'50',total:'80'}
  await expect(act(limits)).rejects.toThrow(/扫码/)
  scopes.push('revoke');await act(limits)
  const req={step:'preview',ref:'first',kind:'subscribe',amount:'30',code:'000001'}
  const submit=(nonce:string)=>act({step:'confirm',nonce})
  await expect(act({...req,amount:'60'})).rejects.toThrow(/单笔/)
  await command({mode:'missing',path:'/openapi/interface/fund/detail/000001_tradeInitTreaty'})
  await expect(act(req)).rejects.toThrow(/协议/)
  const {card}=await act(req)
  expect(card.agreements.length).toBe(4)
  expect((await command({})).cash).toBe(500)
  expect((await submit(card.nonce)).items[0].status).toBe('已受理')
  await expect(submit(card.nonce)).rejects.toThrow()
  await command({settle:'6001'})
  api=desk();await api.poll()
  expect((await act({step:'state'})).items[0]).toMatchObject({status:'已确认',shares:'21.34',nav:'1.02',revocable:false})
  prefs.set('halt',true)
  await expect(act({...req,ref:'block'})).rejects.toThrow(/暂停/)
  const exit={...req,ref:'second',amount:'4',kind:'redeem'}
  await expect(act({...exit,amount:'21'})).rejects.toThrow(/赎回/)
  await submit((await act(exit)).card.nonce)
  await api.poll()
  const revoke={...exit,kind:'revoke'}
  await submit((await act(revoke)).card.nonce)
  await api.poll()
  expect((await act({step:'state'})).items[0].status).toBe('已撤销')
  prefs.set('halt',false)
  await command({mode:'after',path:'/openapi/ai/buy'})
  const lost={...req,ref:'third'}
  expect((await submit((await act(lost)).card.nonce)).items[0].status).toContain('结果不明')
  api=desk()
  await expect(act(lost)).rejects.toThrow(/已提交/)
  await expect(act({...req,ref:'fourth'})).rejects.toThrow(/累计/)
  expect((await command({})).cash).toBe(440)
  expect(JSON.stringify([...prefs])).not.toContain('demo-fund')
 }finally{p.disconnect()}
})
