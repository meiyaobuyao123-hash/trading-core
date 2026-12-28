import {Budget,Cache,json,type Transport} from '../common.js';
import {request,check,type Params,type Venue} from './policy.js';

const limits={usdm:480,coin:480,options:80,spot:1200,alpha:60};
class Pool {
  all:Budget;
  normal:Budget;
  constructor(limit:number,ms=60000){
    this.all=new Budget(limit,ms);this.normal=new Budget(Math.floor(limit*.75),ms)
  }
  take(cost:number,alert:boolean){
    if(!alert)this.normal.take(cost);
    this.all.take(cost)
  }
}
function cost(v:Venue,path:string,p:Params){
 if(v==='alpha')return 1;
 if(v==='options')return path==='index'?1:5;
 if(path==='klines')return 2;
 if(path==='depth')return v==='spot'?(Number(p.limit)<=100?5:25):(Number(p.limit)<=50?2:Number(p.limit)<=100?5:10);
 if(v==='spot')return path==='exchangeInfo'?20:p.symbol?2:path==='ticker/price'?4:80;
 if(path==='premiumIndex')return p.symbol?1:10;
 if(path==='ticker/24hr')return p.symbol?1:40;
 return 1
}
function age(path:string,p:Params){
 if(['exchangeInfo','fundingInfo','tradingSchedule','get-exchange-info','tokens'].includes(path))return 3600000;
 if(path==='ticker/24hr'&&!p.symbol)return 60000;
 if(path==='premiumIndex'||path==='ticker/price')return 5000;
 return 0;
}
class Lane {
  readonly minute:Pool;
  stats=new Pool(200,300000);
  funding=new Pool(100,300000);
  used=0;
  until=0;
  stopped=false;
  constructor(readonly venue:Venue){this.minute=new Pool(limits[venue])}
  allow(){
    check(!this.stopped,'币安行情 '+this.venue+' 已停用，请检查访问限制');
    check(Date.now()>=this.until,'币安行情限流，已暂停')
  }
}
export class Wire {
  private readonly cache=new Cache();
  private readonly lanes=new Map<Venue,Lane>();
  private busy=0;
  private queue=new Set<()=>void>();
  private async acquire(signal:AbortSignal){
    signal.throwIfAborted();
    if(this.busy<4){this.busy++;return}
    await new Promise<void>((resolve,reject)=>{
      const take=()=>{signal.removeEventListener('abort',cancel);resolve()};
      const cancel=()=>{this.queue.delete(take);reject(Error('币安行情请求超时'))};
      this.queue.add(take);signal.addEventListener('abort',cancel,{once:true});
    })
  }
  constructor(private readonly send:Transport=fetch,private readonly notify:(msg:string)=>void=()=>{}){}
  usage(){return Array.from(this.lanes,([venue,l])=>({venue,used:l.used,stopped:l.stopped,until:l.until}))}
  async get(v:Venue,path:string,p:Params,known:ReadonlySet<string>,signal=AbortSignal.timeout(10000),watch=false){
    const {url,stat,method,redirect}=request(v,path,p,known);
    const lane=this.lanes.get(v)??new Lane(v);this.lanes.set(v,lane);
    lane.allow();
    const ttl=age(path,p);
    return this.cache.get(url.href,ttl,signal,async abort=>{
      await this.acquire(abort);
      try{
        abort.throwIfAborted();lane.allow();
        if(stat)lane.stats.take(1,watch);
        if(path==='fundingInfo'||path==='fundingRate')lane.funding.take(1,watch);
        const weight=cost(v,path,p);
        lane.minute.take(weight,watch);lane.used+=weight;
        const res=await this.send(url,{method,redirect,credentials:'omit',signal:abort}).catch(()=>{throw Error('币安公开行情连接失败')});
        if([403,451,418].includes(res.status)){
          lane.stopped=true;this.notify('币安行情 '+v+' 已停用 HTTP '+res.status);
        }
        if(res.status===429){
          const retry=res.headers.get('Retry-After')||'60';
          const deadline=/^\d+$/.test(retry)?Date.now()+Number(retry)*1000:Date.parse(retry);
          lane.until=Math.max(lane.until,Number.isFinite(deadline)&&deadline>Date.now()?deadline:Date.now()+60000);
        }
        if(!res.ok||res.redirected){await res.body?.cancel();lane.allow();throw Error('币安行情 HTTP '+res.status)}
        const raw=await json(res);check(raw&&typeof raw==='object','币安行情字段缺失');
        if(v==='alpha'){
          check(raw.success===true&&raw.code==='000000'&&raw.data,'Alpha 行情无效');return raw.data
        }
        return raw
      }finally{
        const next=this.queue.values().next().value;
        if(next){this.queue.delete(next);next()}else this.busy--
      }
    }).catch(err=>{if(signal.aborted)throw Error('币安行情超时或已取消');throw err})
  }
}
