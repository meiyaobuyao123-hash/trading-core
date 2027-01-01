// Independent local processes. Public network destinations are never handed to direct().
import {test,expect} from 'vitest'
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import {Activation} from '../src/trade/activation.js'
import {Ledger} from '../src/trade/ledger.js'
import {defaults} from '../src/trade/types.js'
import {futuresChannel} from '../src/trade/adapters/binance-channel.js'
import {hyperliquidChannel} from '../src/trade/adapters/hl-channel.js'
import {okxChannel} from '../src/trade/adapters/okx-channel.js'
import {direct,type Wire} from '../src/trade/adapters/transport.js'

for(const [id,connect] of Object.entries({binance:futuresChannel,hyperliquid:hyperliquidChannel,okx:okxChannel})){
 for(const failure of ['none','noStop','disconnect'] as const)test('mock-live '+id+' '+failure,async()=>{
  const child=spawn(process.execPath,[fileURLToPath(new URL('../../../scripts/'+id+'-demo.mjs',import.meta.url)),'--simulate-production'],{env:{}})
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]()
  const read=async()=>JSON.parse((await lines.next()).value!)
  const ask=async(op:string,kind?:string)=>{child.stdin.write(JSON.stringify({op,kind})+'\n');return read()}
  const db=new Ledger(':memory:')
  db.limits('crypto',[...defaults.crypto])
  let cut=false
  try{
   const {port}=await read()
   expect(Number.isSafeInteger(port)).toBe(true)
   const wire:Wire=(r,s)=>{
    if(cut)throw Error('isolated disconnect')
    const u=new URL(r.url)
    if(!['api.binance.com','fapi.binance.com','www.okx.com','api.hyperliquid.xyz'].includes(u.hostname))throw Error('wrong environment')
    return direct({...r,url:'http://127.0.0.1:'+port+u.pathname+u.search},s)
   }
   const material=await ask('fixture')
   const start=()=>{
    const c=connect(material,db,wire,'live')
    return new Activation(db,c.channel,c.port,Date.now,()=>true,step=>{if(failure==='disconnect'&&step==='protection')cut=true})
   }
   const active=start()
   const review=await active.prepare()
   expect(review.review?.environment).toBe('live')
   if(failure==='noStop')await ask('fault','noStop')
   if(failure==='none')await active.confirm(review.review!.hash)
   else await expect(active.confirm(review.review!.hash)).rejects.toThrow()
   if(cut){
    expect((await ask('status')).positions.ETHUSDT).toBeGreaterThan(0)
    cut=false
    await start().resumeCleanup()
   }
   const status=await ask('status')
   expect(status.positions.ETHUSDT).toBe(0)
   expect(status.open).toBe(0)
   expect(status.protected).toHaveLength(0)
  }finally{child.stdin.end();child.kill();db.close()}
 },30000)
}
