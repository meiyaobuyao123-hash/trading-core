import {present} from './presentation.js';
import {Cache, durations, parse, type Transport} from './common.js';
import {Binance} from './binance.js';
import {Hyperliquid} from './hyperliquid.js';
import {OkxMarket} from './okx.js';
export class Markets {
  readonly okx:OkxMarket;
  private readonly cache=new Cache();
  private readonly hl;
  private readonly bn;
  constructor(send:Transport=fetch){this.okx=new OkxMarket(send);this.hl=new Hyperliquid(send);this.bn=new Binance(send)}
  depth(coin:string){return this.hl.paperDepth(coin)}
  history(coin:string,interval:string){return this.hl.history(coin,interval,AbortSignal.timeout(6000))}
  async query(method:string,input:unknown,signal:AbortSignal=AbortSignal.timeout(20000)){
    const [key,args]=parse(method,input);
    const {source,market,coins}=args;
    if(source==='binance')this.bn.check();
    const result=await this.cache.get(JSON.stringify([key,args]),durations[key],signal,async s=>{
      const bn=source==='binance',ok=source==='okx';
      let data;
      try{data=await (ok?this.okx:bn?this.bn:this.hl).query(key,args,s)}
      catch(e){if(bn)throw e;const msg=(e as Error).message;throw Error(/^[\u4e00-\u9fff]/.test(msg)?msg:ok?'欧易现在访问不到':'Hyperliquid 现在访问不到')}
      const symbols=coins.map(v=>ok?v+'-USDT'+(market==='spot'?'':'-SWAP'):bn?v+'USDT':v);
      return present({source,market,symbol:symbols.length>1?symbols:symbols[0],quote:bn||ok?'USDT':'USDC',environment:'live',
        fetchedAt:Date.now(),stale:false,...data});
    });
    if(key!=='candles')return result;
    // Keep the source timestamp immutable. Age can cross a minute inside the 15 s cache TTL.
    const age=result.asOf==null?null:Math.max(0,Math.floor((Date.now()-Date.parse(result.asOf))/60000));
    if(!Object.hasOwn(result,'asOfAgeMinutes'))result.asOfAgeMinutes=age;
    return result.asOfAgeMinutes===age?result:{...result,asOfAgeMinutes:age};
  }
}
