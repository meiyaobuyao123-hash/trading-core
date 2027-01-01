import {expect,it} from 'vitest'
import {once} from 'node:events'
import {fork} from 'node:child_process'
import {Book} from '../../src/strategy/book.js'
import {Strategy} from '../../src/strategy/engine.js'
import {Fund} from '../../src/trade/adapters/fund.js'
import {mkdtempSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

it('fund drafts survive reopen, cannot be sent to the trading or paper service and can be discarded',async()=>{
 const folder=realpathSync(mkdtempSync(join(tmpdir(),'fund-qa-')))
 let book=new Book(folder)
 const engine=()=>new Strategy(book,async()=>{throw Error('no crypto feeds')})
 try{
  for(const [op,action] of [['subscribe','申购'],['redeem','赎回']]){
   const r=await engine().request('draft_fund_'+op,{lines:[action+' 000001 共15'],session:'qa',args:{amount:15,fundCode:'000001'}})
   expect(r).toMatchObject({ok:true,state:'草稿，未下单'})
   book.close();book=new Book(folder)
   const svc=engine(),res:any=await svc.control({op:'list'})
   expect(res.items[0]).toMatchObject({kind:'fund',state:'待确认',fields:{symbol:'000001',action}})
   const ref={id:res.items[0].id,rev:1}
   await expect(svc.control({...ref,op:'confirm'})).rejects.toThrow(/复查/)
   expect(()=>svc.tradeDraft(ref.id,1)).toThrow()
   expect(await svc.control({...ref,op:'discard'})).toMatchObject({state:'已放弃'})
   expect((await svc.control({op:'list'}) as any).items).toEqual([])
   expect(book.get(ref.id)).toMatchObject({kind:'fund',state:'已放弃'})
   await expect(svc.control({...ref,op:'confirm'})).rejects.toThrow()
  }
  expect(book.list('strategies')).toHaveLength(0)
 }finally{book.close()}
})
it('fund HTTP accepts verified agreement, account case, single cancellation and locked balance',async()=>{
 const s=fork(new URL('../../../../scripts/fund-demo.mjs',import.meta.url),[],{env:{},silent:true,execArgv:[]})
 try{
  const [{port}]=await once(s,'message')
  const receipt=async(command:'view'|{path:string;mode:string}='view')=>{const done=once(s,'message');s.send(command);return (await done)[0]}
  const exec=async(kind:'subscribe'|'redeem'|'revoke',amount:string,mode:'0'|'1',serial?:string)=>{
   const hash='a'.repeat(64)
   const f=new Fund({time:Date.now} as any,Buffer.from('demo-fund'),{kind,amount,hash,mode,serial,
    code:'000001',account:'123',verified:true,product:'0101',risk:2,rating:3,fee:'0.1%',minimum:'10',available:'20',canRedeem:true,expected:'T+1',
    expires:Date.now()+60000,agreements:['合同','资料概要','风险揭示'].map(title=>({title,agreementUrl:'https://example.org/terms'}))},async(r,signal)=>{
    const u=new URL(r.url);expect(u.origin).toBe('https://trade.5ifund.com')
    const response=await fetch('http://127.0.0.1:'+port+u.pathname+u.search,{method:r.method,headers:r.headers,body:r.body,redirect:'error',signal})
    return {status:response.status,body:await response.json(),headers:response.headers}
   })
   const grant:any={kind,hash,platform:'fund',environment:'live',market:'fund',symbol:'000001'}
   const row:any={intent:{qty:amount,price:'1',side:kind==='subscribe'?'buy':'sell',purpose:kind==='subscribe'?'open':kind==='redeem'?'reduce':'cancel',attempt:0,target:serial}}
   const send=()=>f.place(grant,row,AbortSignal.timeout(3000))
   try{
    await f.preflight()
    const r=await send().finally(async()=>{await expect(send()).rejects.toThrow('必须逐笔确认')})
    return r.external
   }finally{f.destroy()}
  }
  const id=await exec('subscribe','40','0')
  expect(id).toBe('6001')
  expect((await receipt()).cash).toBe(460)
  await exec('revoke','40','0',id)
  expect((await receipt()).cash).toBe(500)
  await expect(exec('revoke','40','0',id)).rejects.toThrow()
  const second=await exec('redeem','10','1')
  expect((await receipt()).shares).toBe(10)
  await exec('revoke','10','1',second)
  const r=await receipt()
  expect(r.shares).toBe(20)
  expect(r.calls.filter((x:string)=>x.endsWith('/revoke'))).toHaveLength(2)
  await expect(exec('subscribe','501','0')).rejects.toThrow(/不能自动重试/)
  expect((await receipt()).cash).toBe(500)
  for(const [kind,path] of [['subscribe','/openapi/ai/buy'],['redeem','/openapi/ai/redemption/v2/redeem'],['revoke','/openapi/ai/revoke']] as const){
   for(const mode of ['before','after','throttle','expired']){
    const serial=kind==='revoke'?await exec('subscribe','10','0'):undefined
    const before=await receipt({path,mode})
    await expect(exec(kind,'10','0',serial)).rejects.toThrow()
    const after=await receipt()
    expect(after.calls.slice(before.calls.length).filter((x:string)=>x===path)).toHaveLength(1)
    const change=mode==='after'?10:0
    expect(after.cash).toEqual(before.cash+(kind==='revoke'?change:kind==='subscribe'?-change:0))
    expect(after.shares).toEqual(before.shares-(kind==='redeem'?change:0))
   }
  }
 }finally{s.kill()}
})
