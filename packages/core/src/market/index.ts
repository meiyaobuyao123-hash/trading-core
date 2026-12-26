import {present} from './presentation.js';
import {Cache, durations, parse, type Transport} from './common.js';
import {Binance} from './binance.js';
import {Hyperliquid} from './hyperliquid.js';
export class Markets {
  private readonly cache=new Cache();
  private readonly hl;
  private readonly bn;
  constructor(send:Transport=fetch){this.hl=new Hyperliquid(send);this.bn=new Binance(send)}
  async query(method:string,input:unknown,signal:AbortSignal=AbortSignal.timeout(20000)){
    const [key,args]=parse(method,input);
    const {source,market,coins}=args;
    if(source==='binance')this.bn.check();
    return this.cache.get(JSON.stringify([key,args]),durations[key],signal,async s=>{
      const bn=source==='binance';
      let data;
      try{data=await (bn?this.bn:this.hl).query(key,args,s)}
      catch(e){if(bn)throw e;const msg=(e as Error).message;throw Error(/^[\u4e00-\u9fff]/.test(msg)?msg:'Hyperliquid 现在访问不到')}
      const symbols=coins.map(v=>bn?v+'USDT':v);
      return present({source,market,symbol:symbols.length>1?symbols:symbols[0],quote:bn?'USDT':'USDC',environment:'live',
        fetchedAt:Date.now(),stale:false,...data});
    });
  }
}
