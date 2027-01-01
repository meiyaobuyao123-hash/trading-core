import {TradeBroker,type Host} from '../src/trade/broker.js'
import {Ledger} from '../src/trade/ledger.js'
import {initial,group,defaults,type Grant,type Platform,type Order,type Receipt,type Rules,type Intent,type Venue} from '../src/trade/types.js'
import D from 'decimal.js'

export function fixture(platform:Platform, dir=':memory:', restore=false){
 const grant:Grant={
  strategy:'s1',version:1,account:'a'.repeat(32),hash:'c'.repeat(64),environment:'live',platform,
  market:platform==='fund'?'fund':platform==='futu'?'US':'perp',
  kind:platform==='fund'?'subscribe':'single',symbol:platform==='fund'?'000001':platform==='futu'?'US.A':'ETH',
  capital:'200',single:'50',side:'buy',leverage:1,stop:platform==='fund'?undefined:'8',
  expires:2000000000000,deviation:'0.02',purpose:['open','protect','reduce','cancel']
 }
 const intent:Intent={strategy:'s1',version:1,symbol:grant.symbol,purpose:'open',qty:'2',price:'10',side:'buy',round:0,level:0,attempt:0}
 const state={now:1900000000000,active:true,enabled:true,offset:0,qty:'0',partial:false,down:false,hang:false,miss:false,reject:0,limit:false,qtyReject:false,lookup:undefined as Receipt|undefined}
 const notes:string[]=[],remote=new Map<string,Receipt>(),calls:Order[]=[],orphans:string[]=[]
 const rules:Partial<Rules>={}
 const api:Venue={
  async isolate(){},
  async snapshot(g){
   if(state.down)throw Error('simulated-offline')
   return {at:state.now,rulesAt:state.now,serverTime:state.now+state.offset,price:'10',tick:'0.01',step:'1',minimum:'10',
    authorized:true,tradable:true,platform:g.platform,symbol:g.symbol,market:g.market,account:g.account,environment:g.environment,available:'1000',volume:'55000000',...rules}
  },
  async position(){return state.qty},
  async lookup(g,row){return state.lookup??remote.get(row.id)??null},
  async inventory(){return orphans},
  async cancelOrphan(g,id){orphans.splice(orphans.indexOf(id),1)},
  async place(g,row){
   calls.push(structuredClone(row))
   const i=row.intent
   if(state.miss)throw Error('lost')
   let r:Receipt
   if(i.purpose==='protect'){
    r=initial(state.reject-->0?'rejected':'pending')
   }else if(i.purpose==='cancel'){
    const target=remote.get(i.target!)!
    remote.set(i.target!,{...target,state:'cancelled'})
    r=initial('cancelled')
   }else if(i.purpose==='open'&&state.limit){
    r={...initial('rejected'),reason:'rate'}
   }else{
    const n=state.partial?new D(i.qty).div(2).toFixed():i.qty
    state.qty=new D(state.qty).add(new D(n).mul(i.purpose==='open'?1:-1)).toFixed()
    r={state:state.partial?'partial':'filled',filled:n,avg:i.price,fee:'0.01'}
   }
   remote.set(row.id,r)
   if(state.hang)throw Error('lost reply')
   return r
  }
 }
 const host:Host={time:()=>state.now,active:()=>state.active,enabled:()=>state.enabled,wait:async ms=>{state.now+=ms},notify:(_,m)=>notes.push(m),venue:()=>api}
 const boot=()=>new TradeBroker(new Ledger(dir),host,true)
 const broker=boot()
 if(!restore){broker.db.limits(group(grant),defaults[group(grant)]);broker.confirm(grant)}
 return {grant,intent,state,rules,host,api,remote,notes,calls,broker,boot,orphans}
}
