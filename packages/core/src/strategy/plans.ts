import D from 'decimal.js'
import {randomUUID} from 'node:crypto'
import {ensure} from '../market/metrics.js'
import type {Book} from './book.js'

type Obj=Record<string,any>
const categories=['核心持仓','稳健资产','策略仓位'] as const
const periods=['每月','每季','每周']
const day=86400000
const date=(t:number)=>new Date(t+8*3600000).toISOString().slice(0,10)
const value=(n:any)=>{ensure(typeof n==='string'&&/^\d{1,15}(\.\d{1,18})?$/.test(n),'请填写有效金额或汇率');return new D(n)}
function next(t:number,p:string){
 const d=new Date(t+8*3600000);d.setUTCHours(0,0,0,0)
 if(p==='每周')d.setUTCDate(d.getUTCDate()+8-(d.getUTCDay()||7))
 else d.setUTCMonth(p==='每月'?d.getUTCMonth()+1:3*(1+Math.floor(d.getUTCMonth()/3)),1)
 return d.getTime()-8*3600000
}
function category(r:Obj){
 if(r.kind==='strategy')return 2
 if(['BTC','ETH'].includes(r.symbol)&&r.kind==='spot'||['equity','fund-stock','fund-mixed','etf'].includes(r.kind))return 0
 if(['cash','fund-money'].includes(r.kind)||['USDC','USDT'].includes(r.symbol))return 1
 return -1
}
function demand(v:unknown,min:number,max:number){
 ensure(typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max,'数值超出允许范围')
 return v
}
export function lossEstimate(series:Array<number[]|null>,weights:number[]){
 // Each series contains one value per UTC day, oldest first. Rebalance on the first.
 ensure(series.length===weights.length&&new D(0).plus(weights.reduce((a,b)=>a.plus(b),new D(0))).eq(100))
 let missing=new D(0)
 for(let i=0;i<series.length;i++)if((series[i]?.length??0)<1096)missing=missing.plus(weights[i])
 if(missing.gt(20))return null
 let high=new D(1),risk=new D(0),parts=weights.map(n=>new D(n).div(100))
 const today=Math.floor(Date.now()/day)
 for(let k=1;k<=1095;k++){
  parts=parts.map((part,i)=>{
   const s=series[i]
   if(!s||s.length<1096)return part
   const j=s.length-1096+k
   ensure(s[j]>0&&s[j-1]>0)
   return part.mul(s[j]).div(s[j-1])
  })
  const sum=parts.reduce((a,b)=>a.plus(b),new D(0))
  high=D.max(high,sum);risk=D.max(risk,high.minus(sum).div(high))
  if(new Date((today-1095+k)*day).getUTCDate()===1)parts=weights.map(n=>sum.mul(n).div(100))
 }
 return risk.mul(100).toDP(2).toFixed()
}
export class Plans{
 constructor(private book:Book,private now=Date.now){
  book.db.exec("CREATE TABLE IF NOT EXISTS plans(id TEXT PRIMARY KEY,body TEXT NOT NULL);CREATE TABLE IF NOT EXISTS plan_reviews(id TEXT PRIMARY KEY,body TEXT NOT NULL)")
 }
 private read(id:string){
  const r=this.book.db.prepare('SELECT body FROM plans WHERE id=?').get(id)
  return r?JSON.parse(String(r.body)):null
 }
 private set(id:string,data:any){this.book.db.prepare('INSERT OR REPLACE INTO plans VALUES(?,?)').run(id,JSON.stringify(data))}
 private recent(id:string){
  return this.book.db.prepare('SELECT body FROM plan_reviews WHERE json_extract(body,\'$.plan\')=? ORDER BY rowid DESC LIMIT 20').all(id).map(r=>JSON.parse(String(r.body)))
 }
 draft(a:Obj,lines:string[],session:string){
  ensure(Object.keys(a).every(k=>['months','drawdown','core','stable','strategies','frequency','threshold'].includes(k)),'不接受额外字段')
  const months=demand(a.months,1,1200),drawdown=demand(a.drawdown,1,60),said=lines.join(' ').normalize('NFKC')
  const has=(n:number,suffix:string)=>new RegExp('(?:^|[^0-9.])'+String(n).replace('.','\\.')+'\\s*'+suffix).test(said)
  const cn=['一','二','三','四','五','六','七','八','九','十']
  ensure(Number.isSafeInteger(months)&&(has(months,'个?月')||has(months/12,'年')||months%12===0&&months<=120&&said.includes(cn[months/12-1]+'年')),'请明确期限')
  ensure(/回撤|亏损|损失/.test(said)&&has(drawdown,'%'),'请明确能接受的最大回撤比例')
  const targets=[a.core,a.stable,a.strategies].map(n=>demand(n,0,100))
  ensure(D.sum(...targets).eq(100),'三类比例之和必须是百分之百')
  const frequency=a.frequency??'每月',threshold=demand(a.threshold??5,1,30)
  ensure(periods.includes(frequency),'请选择每周、每月或每季')
  const origin=(n:number)=>has(n,'%')?'用户设定':'AI 建议'
  const plan={id:randomUUID(),months,drawdown,targets,frequency,threshold,created:this.now(),origins:targets.map(origin),
   frequencySource:a.frequency==null?'默认':said.includes(frequency)?'用户设定':'AI 建议',thresholdSource:a.threshold==null?'默认':origin(threshold)}
  const old=this.read('draft')
  ensure(!old||old.session===session||this.now()-old.created>=day,'另一对话中有草稿，请先处理')
  this.set('draft',{...plan,session})
  return {ok:true,plan,state:'资产规划草稿，等待本人确认，不会下单',notice:'AI 建议不构成投资建议'}
 }
 status(money=false){
  const p=this.read('current')
  if(!p)return {plan:null}
  const {months,drawdown,targets,frequency,threshold,nextReview}=p
  const last=this.recent(p.id)[0]
  return {plan:{months,drawdown,targets,frequency,threshold,nextReview},review:last?(money?last:{at:last.at,due:last.due,over:last.over}):null}
 }
 view(){
  const p=this.read('current'),d=this.read('draft')
  return {current:p,draft:d&&this.now()-d.created>=0&&this.now()-d.created<day?d:null,manual:this.read('manual')??[],rates:this.read('rates')??{},overrides:this.read('classes')??{},reviews:p?this.recent(p.id):[]}
 }
 // No account identifiers or sizes go to data providers. Only symbols enter public price requests.
 async prepare(items:Obj[],market:Pick<import('../market/index.js').Markets,'query'|'okx'>,signal:AbortSignal,stockDays?:(code:string)=>Promise<number[]>,allowBinance=false){
  ensure(Array.isArray(items)&&items.length<=250)
  if(items.some(a=>a.currency==='USDC')){
   let price:string|undefined
   for(const source of ['okx','binance'] as const){
    if(signal.aborted||source==='binance'&&!allowBinance)break
    const quotes=await market.query('market.overview',{coins:['USDC'],source,market:'spot'},signal).catch(()=>null)
    const raw=String(quotes?.items?.[0]?.lastPrice)
    if(/^\d{1,15}(\.\d{1,18})?$/.test(raw)&&Number(raw)>0){price=raw;break}
   }
   for(const a of items)if(a.currency==='USDC'){
    delete a.rate
    if(price&&Number(price)>0)a.rate=String(price)
   }
  }
  const {current,draft,overrides,manual}=this.view()
  const plan=draft??current
  if(!plan||plan.estimatedDay===date(this.now()))return
  const input=[...items.filter(a=>a.environment==='live'),...manual.map((a:Obj)=>({...a,kind:'manual',symbol:a.name}))]
  const cash=Array(1096).fill(1),half=cash.slice()
  half[1095]=0.5
  const series:Array<number[]|null>=[half],weights:number[]=[plan.targets[2]]
  for(const i of [0,1]){
   if(!plan.targets[i])continue
   const rows=input.filter(a=>(overrides[a.id]??(a.kind==='manual'?a.category:category(a)))===i)
   if(!rows.length){series.push(i===1?cash:null);weights.push(plan.targets[i]);continue}
   const histories=await Promise.all(rows.map(async a=>{
    if(a.incomplete)return null
    if(a.kind==='equity'||a.kind==='etf'){
     if(!stockDays||!/^(HK\.\d{5}|US\.[A-Z][A-Z0-9-]{0,12})$/.test(a.symbol))return null
     return stockDays(a.symbol).catch(()=>null)
    }
    if(a.kind==='cash'||a.kind==='fund-money'||['USDT','USDC'].includes(a.symbol))return cash
    if(a.kind!=='spot'||a.incomplete||!/^[A-Z0-9]{1,16}$/.test(a.symbol))return null
    return market.okx.planDays(a.symbol,signal).catch(()=>null)
   }))
   // Within each class use current values where all are priced, equal weights otherwise.
   const amounts=rows.map(a=>Number(a.amount)*Number(a.rate??1)-Number(a.strategy??0))
   const sized=amounts.every(x=>Number.isFinite(x)&&x>0)
   const sum=sized?amounts.reduce((a,b)=>a+b,0):rows.length
   const unit=1e6,total=Math.round(plan.targets[i]*unit)
   let left=total
   histories.forEach((history,j)=>{
    const n=j+1===rows.length?left:Math.floor(total*(sized?amounts[j]:1)/sum)
    series.push(history);weights.push(n/unit);left-=n
   })
  }
  const key=draft?'draft':'current',latest=this.read(key)
  if(latest?.id!==plan.id)return
  const estimated=lossEstimate(series,weights)
  this.set(key,{...latest,estimated,estimatedDay:estimated==null?null:date(this.now())})
 }
 control(x:Obj){
  const t=this.now(),p=this.read('current'),d=this.view().draft
  if(x.op==='planManual'){
    ensure(Array.isArray(x.values)&&x.values.length===5&&x.values.every(Number.isFinite),'请核对输入')
    const [months,drawdown,core,stable,strategies]=x.values
    this.draft({months,drawdown,core,stable,strategies},[months+'个月 回撤'+drawdown+'% '+core+'% '+stable+'% '+strategies+'%'],'manual')
    return this.view()
  }
  if(x.op==='planView')return this.view()
  if(x.op==='planReview'){
    ensure(Array.isArray(x.items)&&x.items.length<=250&&Array.isArray(x.ignored)&&x.ignored.every((k:any)=>typeof k==='string'))
    for(const a of x.items)ensure(a.environment==='live'&&typeof a.id==='string'&&a.id.length<=110&&typeof a.symbol==='string'&&a.symbol.length<=72)
    return {...this.view(),evaluation:this.review(x.items,x.ignored),reviews:p?this.recent(p.id):[]}
  }
  if(x.op==='planAccept'||x.op==='planDiscard'){
   ensure(d&&x.id===d.id&&x.approved===true,'草稿已更改或过期，请重新核对')
   this.book.tx(()=>{
    if(x.op==='planAccept'){
     if(p)this.set('archive/'+p.id,p)
     this.set('current',{...d,nextReview:next(t,d.frequency),confirmed:t})
     this.book.log(d.id,'资产规划','本人已确认方案，仅提醒，不交易')
    }
    this.set('draft',null)
   })
  }else if(x.op==='planRate'||x.op==='planAsset'){
   const at=Date.parse(x.date+'T00:00:00+08:00')
   ensure(Number.isFinite(at)&&date(at)===x.date&&at<=t&&value(x.amount).gt(0)&&['USD','HKD','CNY','USDT'].includes(x.currency),'请核对日期、币种和金额')
   if(x.op==='planRate')this.set('rates',{...(this.read('rates')??{}),[x.currency]:{at,rate:x.amount}})
   else {
    ensure(/^[\p{L}\p{N} ._-]{1,40}$/u.test(x.name)&&[0,1,2].includes(x.category),'请核对资产名称和分类')
    const items=this.read('manual')??[]
    ensure(items.length<120)
    this.set('manual',[...items,{id:randomUUID(),name:x.name,amount:x.amount,currency:x.currency,at,category:x.category}])
   }
  }else if(x.op==='planClass'){
   ensure(typeof x.id==='string'&&/^[a-z0-9][a-z0-9:._-]{1,110}$/i.test(x.id)&&[0,1,2].includes(x.category))
   this.set('classes',{...(this.read('classes')??{}),[x.id]:x.category})
  }else if(x.op==='planHandled'){
   ensure(p&&x.id===p.id);this.set('handled',p.nextReview)
  }else throw Error('不接受该操作')
  return this.view()
 }
 review(items:Obj[],ignored:string[]=[]){
  const t=this.now(),{current:p,rates,manual,overrides}=this.view()
  if(!p)return {available:false}
  const missing:string[]=[],notes:string[]=[],groups=categories.map(()=>new D(0)),seen=new Set()
  const input=[...items.filter(r=>r.environment==='live'),...manual.map((m:Obj)=>({...m,symbol:m.name,kind:'manual'}))]
  const rows=input.map(r=>{
   ensure(!seen.has(r.id),'资产重复');seen.add(r.id)
   const i=Object.hasOwn(overrides,r.id)?overrides[r.id]:r.kind==='manual'?r.category:category(r)
   const row={id:r.id,name:r.symbol,category:i}
   if(ignored.includes(r.id))return {...row,ignored:true}
   const fx=rates[r.currency]
   if(r.kind==='manual'&&t-r.at>90*day)notes.push(r.symbol+' 手工资产超过九十天未更新')
   if(fx&&t-fx.at>30*day)notes.push(r.currency+' 汇率超过三十天，请更新')
   const rate=r.currency==='USDT'?'1':r.rate??(['CNY','USD','HKD'].includes(r.currency)?fx?.rate:undefined)
   if(i<0||!rate||r.incomplete){missing.push(r.symbol+(i<0?' 未归类':r.incomplete?' 数据不全':' 缺少价格或汇率'));return row}
   const amount=value(r.amount).mul(value(rate))
   const locked=value(r.strategy??'0').mul(value(rate))
   ensure(locked.lte(amount),'策略占用与资产不符')
   groups[i]=groups[i].plus(amount).minus(locked);groups[2]=groups[2].plus(locked)
   return {...row,value:amount.toFixed(2)}
  })
  const total=D.sum(...groups)
  if(missing.length||!total.gt(0))return {available:false,rows,notes,missing:missing.length?missing:['暂无可核对资产']}
  const diff=groups.map((v,i)=>v.minus(total.mul(p.targets[i]).div(100)).toDP(2))
  diff[2]=diff[0].plus(diff[1]).neg()
  const pct=groups.map(v=>v.mul(100).div(total))
  const over=pct.flatMap((n,i)=>n.minus(p.targets[i]).abs().gt(p.threshold)?[i]:[])
  const result={available:true,at:t,rows,notes,missing,plan:p.id,total:total.toFixed(2),amounts:groups.map(a=>a.toFixed(2)),actual:pct.map(a=>a.toFixed(2)),diff:diff.map(a=>a.toFixed(2)),over}
  if(ignored.length)return result
  const due=t>=p.nextReview
  if(due||!p.checked||date(t)>date(p.checked)){
   this.book.tx(()=>{
    const alert=[]
    for(const i of over){
     const key='last/'+p.id+'/'+i,last=this.read(key)
     if((!last||t-last>=7*day)&&!(this.read('handled')>t)){
      alert.push(categories[i]);this.set(key,t)
     }
    }
    const id=randomUUID()
    this.book.db.prepare('INSERT INTO plan_reviews VALUES(?,?)').run(id,JSON.stringify({...result,rows:undefined,alert,due}))
    this.book.log(p.id,'规划复核',alert.length?'重要 · 偏离目标 '+alert.join('、'):due?'到期复核':'每日核对')
    this.set('current',{...p,checked:t,nextReview:due?next(t,p.frequency):p.nextReview})
   })
  }
  return result
 }
}
