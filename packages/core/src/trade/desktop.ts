// Private native-host protocol. The model and the browser have no transport to this class.
import {createHash} from 'node:crypto'
import {ensure} from '../market/metrics.js'
import {number,reviewLevels,validateGrant,shape,type Grant,type Intent} from './types.js'
import {Session,draftDigest} from './session.js'
import type {Ledger} from './ledger.js'
import {futuresChannel} from './adapters/binance-channel.js'
import type {Wire} from './adapters/transport.js'
import {quantize} from './adapters/transport.js'
import type {Activation} from './activation.js'
import {okxChannel} from './adapters/okx-channel.js'
import {hyperliquidChannel} from './adapters/hl-channel.js'
const adapters={binance:futuresChannel,okx:okxChannel,hyperliquid:hyperliquidChannel}
type Connection=ReturnType<typeof futuresChannel>
const digest=(x:object)=>createHash('sha256').update(JSON.stringify(Object.entries(x).sort(([a],[b])=>a.localeCompare(b)))).digest('hex')
type Plan={executionPlatform?:string;market?:'spot'|'perp';draft:string;rev:number;symbol:string;action:'open_long'|'open_short'|'buy';amount:string;leverage:number;stop:string;takeProfit?:string;orderType:'market'|'limit';price?:string}
export class DesktopTrading {
 private link?:Connection
 private flow?:Activation
 private reviews=new Map<string,{grant:Grant;intent:Intent;deadline:number;approved?:boolean}>()
 constructor(private app:Session,private db:Ledger,private wire:Wire,private platform:keyof typeof adapters='binance'){}
 private get slot(){return 'connection/'+this.platform+'/demo'}
 state(){return this.db.get<{account:string;phase:'verified'|'ready'|'deleting'}>(this.slot)}
 async credentials(input:Record<string,string>,restore:boolean){
  const c=adapters[this.platform](input,this.db,this.wire)
  try{
   ensure(!this.link,'平台已连接')
   const old=this.state()
   ensure(restore?old?.account===c.channel.account:!old,'请核对原有绑定')
   if(!restore){
    ensure(this.app.valid(this.platform),'软件授权未生效')
    const until=Date.now()+55000
    for(;;){
     try{await c.port.check();break}
     catch(e){
      if(this.platform!=='hyperliquid'||!(e instanceof Error)||e.message!=='钱包没有获得该账户的授权'||Date.now()>=until)throw e
      await new Promise(done=>setTimeout(done,2000))
     }
    }
    this.db.set(this.slot,{account:c.channel.account,phase:'verified'})
    this.db.set('stop/'+this.platform+'/demo/'+c.channel.account,false)
    this.db.set('trial/'+this.platform+'/demo/'+c.channel.account,{phase:'start',ref:crypto.randomUUID()})
   }
   this.link=c
   if(old?.phase==='ready'){
    this.app.restore(c.channel)
    await this.app.poll(true)
   }else if(old?.phase!=='deleting')this.flow=this.app.begin(c.channel,c.port)
   return {ok:true}
  }catch(e){c.channel.destroy();this.link=undefined;throw e}
 }
 async action(op:string,x:any){
  if(op==='binding')return this.state()?.phase??'none'
  if(op==='forgotten'||op==='unsaved'){
   const state=this.state()
   ensure(state?.phase===(op==='forgotten'?'deleting':'verified'),'无法更改开通记录')
   this.db.set(this.slot,null)
   if(this.link)this.app.cancelTrial(this.link.channel)
   this.link=undefined;this.flow=undefined;return true
  }
  if(['history','manage','halt','resume'].includes(op))return this.app.control({op,value:x})
  const link=this.link
  ensure(link&&this.state()?.account===link.channel.account,'请先开通该平台模拟')
  if(op==='disable'){
   let remaining:unknown=[]
   if(this.state()?.phase==='ready')remaining=await this.app.control({op:'disable',value:link.channel})
   this.db.set(this.slot,{...this.state(),phase:'deleting'})
   this.reviews.clear();return {ok:true,remaining}
  }
  if(op==='preview'||op==='approve'||op==='execute'){
   ensure(this.state()?.phase==='ready'&&this.app.valid(this.platform)&&!this.db.get('halt'),'请检查授权或暂停状态')
   if(op==='preview')return this.preview(x)
   const review=this.reviews.get(x.hash)
   ensure(review&&review.deadline>=Date.now(),'确认卡已过期，请重新核对')
   if(op==='approve'){
    ensure(x.rev===review.grant.version&&x.draft===review.grant.strategy,'草稿已变化')
    ensure(await this.app.poll(true),'正在核对订单，请稍后确认')
    ensure(!review.approved,'已经确认，请先核对')
    review.approved=true
    return review.intent
   }
   ensure(review.approved&&digest(review.intent)===digest(x.intent),'意图与本次授权不符')
   this.reviews.delete(x.hash)
   const id=review.grant.strategy
   await this.app.control({op:'confirm',value:review.grant})
   try{return await this.app.intent(x.intent)}
   catch(e){
    // A failed preflight has no journal row. Never end a sent or ambiguous order.
    if(!this.db.rows(id).length)this.db.end(id,Date.now())
    throw e
   }
  }
  ensure(this.flow&&this.app.valid(this.platform),'请确认开通步骤和授权状态')
  switch(op){
   case 'check':await link.port.check();return {ok:true}
   case 'limits':ensure(x?.length===1&&x[0]?.group==='crypto','请选择数字货币限额');this.db.limits('crypto',x[0].limits);return {ok:true}
   case 'test':{
    ensure(this.db.get('limits/crypto'),'请先保存限额')
    const out=await this.flow.prepare()
    return {...out,ok:!!out.review}
   }
   case 'confirm':{
    await this.flow.confirm(x.hash)
    this.app.attach(link.channel)
    this.db.set(this.slot,{account:link.channel.account,phase:'ready'})
    this.flow=undefined
    await this.app.poll(true)
    return {ok:true,state:'filled',symbol:'ETH',quantity:'已核对',price:'试单已平仓',done:true}
   }
   default:throw Error('未授权操作')
  }
 }
 private async preview(x:Plan){
  ensure(!x.executionPlatform||x.executionPlatform===this.platform,'与指定平台不符')
  shape(x,'executionPlatform market draft rev symbol action amount leverage stop takeProfit orderType price')
  const spot=x.market==='spot'
  ensure((spot?x.action==='buy'&&x.leverage===1:(!x.market||x.market==='perp')&&['open_long','open_short'].includes(x.action))&&['market','limit'].includes(x.orderType),'请检查单笔委托市场、方向和杠杆')
  const capital=number(x.amount),side=x.action==='open_short'?'sell':'buy'
  const g:Grant={strategy:x.draft,version:x.rev,hash:'0'.repeat(64),kind:'single',market:spot?'spot':'perp',platform:this.platform,environment:'demo',
   account:this.link!.channel.account,symbol:x.symbol,side,capital:x.amount,single:capital.times(x.leverage).toFixed(),
   leverage:x.leverage,stop:x.stop,takeProfit:x.takeProfit,orderType:x.orderType,tif:x.orderType==='limit'?'GTC':'IOC',
   deviation:x.orderType==='limit'?'0.1':'0.01',expires:Date.now()+86400000,purpose:['open','reduce','protect','cancel']}
  validateGrant(g,Date.now())
  const s=await this.link!.channel.api.snapshot(g)
  Object.assign(g,reviewLevels(side,s.tick,g.stop!,g.takeProfit))
  const price=x.orderType==='limit'?quantize(number(x.price).toFixed(),s.tick,side==='sell'):
   quantize(number(s.price).mul(side==='buy'?'1.005':'.995').toFixed(),s.tick,side==='buy')
  const qty=number(g.single).div(number(price).mul(s.step)).floor().mul(s.step).toFixed()
  const cost=number(qty).mul(price)
  ensure(cost.gte(s.minimum)&&number(s.available,true).gte(cost.div(x.leverage)),'余额不足或未达最小委托额')
  const dir=side==='buy'?1:-1
  ensure(number(price).sub(g.stop!).mul(dir).gt(0)&&(!g.takeProfit||number(g.takeProfit).sub(price).mul(dir).gt(0)),'止损或止盈方向错误')
  const intent:Intent={strategy:g.strategy,version:x.rev,symbol:x.symbol,side,qty,price,level:0,round:0,attempt:0,purpose:'open',orderType:g.orderType,tif:g.tif}
  g.hash=draftDigest(g)
  const hash=digest({g,intent})
  this.reviews.clear()
  this.reviews.set(hash,{grant:g,intent,deadline:s.at+10000})
  const loss=number(price).sub(g.stop!).abs().times(qty)
  const limits=this.db.get<number[]>('limits/crypto')!
  const unit=this.platform==='hyperliquid'?' USDC':' USDT'
  const local=spot&&this.platform==='hyperliquid'
  return {hash,platform:g.platform,environment:g.environment,symbol:g.symbol,quantity:qty,price,stop:(local?'本机监控，退出软件、休眠或断网时没有保护，触发价 ':spot?'现货最新成交价触发 ':'平台标记价触发 ')+g.stop,
   loss:loss.toFixed()+unit+'（不含滑点及费用）',cost:cost.toFixed()+unit,summary:spot?'现货买入 '+qty+'，保护数量按实际到账扣费后计算':(side==='buy'?'开多':'开空')+' '+qty+'，'+x.leverage+' 倍逐仓',
   takeProfit:g.takeProfit,warning:cost.gt(limits[0])||x.leverage>limits[3]?'按你的实盘限额会被拒绝':'',maximum:spot?'极端情况下可能损失全部买入本金和费用':'极端情况下可能损失全部逐仓本金和费用'}
 }
}
