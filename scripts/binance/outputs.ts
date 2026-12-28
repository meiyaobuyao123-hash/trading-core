import {AllMarkets} from '../../packages/core/src/market/catalog/all.js';
import {Wire} from '../../packages/core/src/market/catalog/wire.js';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
function fixture(input:any){
 const url=new URL(input),path=url.pathname.split('/').at(-1);
 const leaf=path==='24hr'?'ticker-24hr':path;
 const venue=url.hostname==='eapi.binance.com'?'options':'usdm';
 return JSON.parse(gunzipSync(readFileSync('testdata/binance-20261228/'+venue+'-'+leaf+'.json.gz')).toString())
}
const at=1798446158114;
const original=Date.now;
try{
 Date.now=()=>at;
 const api=new AllMarkets(new Wire(async url=>{
  const u=new URL(String(url)),data=fixture(url);
  return Response.json(u.pathname.endsWith('/fundingRate')?data.filter((x:any)=>x.fundingTime>=Number(u.searchParams.get('startTime'))&&x.fundingTime<=at):data)
 }));
 const results:any={at};
 for(const [id,name,args] of [
   ['session','session',{region:'us'}],
   ['options','options',{underlying:'BTC',expiry:'2027-03-26'}],
   ['ranking','rank',{limit:10}],
   ['tradfi','rank',{kind:'stock',limit:5}],
   ['overview','overview',{source:'binance',coins:['BTC']}],
   ['candles','candles',{source:'binance',coin:'BTC',interval:'1h'}]
 ] as const)results[id]=await api.query('market.'+name,args);
 console.log(JSON.stringify(results))
}finally{Date.now=original}
