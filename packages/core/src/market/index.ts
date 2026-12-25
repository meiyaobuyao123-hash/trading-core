import {Cache, durations, parse, type Transport} from './common.js';

import {Hyperliquid} from './hyperliquid.js';
export class Markets {
  private readonly cache=new Cache();
  private readonly hl;

  constructor(send:Transport=fetch){this.hl=new Hyperliquid(send)}
  async query(method:string,input:unknown,signal:AbortSignal=AbortSignal.timeout(20000)){
    const [key,args]=parse(method,input);
    const {source,market,coins}=args;
    if(source==='binance')throw Error('币安尚未接入');
    return this.cache.get(JSON.stringify([key,args]),durations[key],signal,async s=>{
      const data=await this.hl.query(key,args,s);
      return {source,market,symbol:coins.length>1?coins:coins[0],quote:'USDC',environment:'live',
        fetchedAt:Date.now(),stale:false,...data};
    });
  }
}
