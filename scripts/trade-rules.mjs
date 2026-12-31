// Public trading increments only. Never opens a user connection.
import {execFileSync} from 'node:child_process'
import {strict as assert} from 'node:assert'
import D from 'decimal.js'
function read(url,data){
 const args=['-q','--noproxy','*','--fail','--max-time','15','--max-filesize','30000000','-sS']
 if(data)args.push('-H','content-type: application/json','--data-binary',JSON.stringify(data))
 return JSON.parse(execFileSync('/usr/bin/curl',[...args,url],{maxBuffer:32000000,timeout:18000,encoding:'utf8',stdio:['ignore','pipe','pipe']}))
}
const evaluate=(name,source)=>{
 try{
  const values=source();let checked=0
  for(const [tick,step,minimum] of values){
   const t=new D(tick),q=new D(step),m=new D(minimum)
   assert(t.gt(0)&&q.gt(0)&&m.gt(0))
   const price=t.times(3491)
   const qty=m.div(price).div(q).ceil().mul(q)
   assert(price.mod(t).eq(0)&&qty.mod(q).eq(0)&&qty.mul(price).gte(m)&&qty.minus(q).mul(price).lt(m))
   if(++checked===50)break
  }
  console.log(name,checked,'rules checked');assert.equal(checked,50)
 }catch(e){console.log(name,'NOT VERIFIED',e.stderr?.trim().slice(0,130)||e.code||'data mismatch');process.exitCode=1}
}
evaluate('Hyperliquid',()=>read('https://api.hyperliquid.xyz/info',{type:'meta'}).universe.filter(x=>!x.isDelisted&&x.szDecimals<=6).map(x=>[new D(10).pow(x.szDecimals-6),new D(10).pow(-x.szDecimals),10]))
evaluate('Binance',()=>read('https://api.binance.com/api/v3/exchangeInfo').symbols.filter(x=>x.status==='TRADING'&&x.quoteAsset==='USDT').map(x=>{
 const f=k=>x.filters.find(y=>y.filterType===k)
 return [f('PRICE_FILTER').tickSize,f('LOT_SIZE').stepSize,(f('NOTIONAL')||f('MIN_NOTIONAL')).minNotional]
}))
evaluate('OKX',()=>read('https://www.okx.com/api/v5/public/instruments?instType=SPOT').data.filter(x=>x.state==='live'&&x.quoteCcy==='USDT').map(x=>[x.tickSz,x.lotSz,new D(x.minSz).mul(x.tickSz).mul(3491)]))
console.log('OpenD not checked: local session and market permissions required')
