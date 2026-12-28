import fs from 'node:fs';
import {gzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {request} from '../../packages/core/src/market/catalog/policy.ts';
const dir='testdata/binance-20261228/';
const keep=(name,data)=>fs.writeFileSync(dir+name,data,{flag:'wx'});
const hash=b=>createHash('sha256').update(b).digest('hex');
const trim=(item,keys)=>Object.fromEntries(keys.filter(k=>item[k]!=null).map(k=>[k,item[k]]));
const fields='symbol pair status contractStatus baseAsset quoteAsset contractType underlyingType underlyingSubType contractSize marginAsset onboardDate deliveryDate underlying expiryDate strikePrice side unit tradingStatus'.split(' ');
const short=(list,fields)=>list.map(x=>trim(x,fields));
const maxBytes=48*1024*1024;
if(fs.existsSync(dir+'probe.json')||fs.existsSync(dir+'started'))throw Error('拒绝重复探测');
keep('started',new Date().toISOString());
const log=[];
for(const v of ['usdm','spot','coin','options','alpha']){
 const known=new Set();let stop='';
 async function one(k,p={},tag=k.replace('/','-')){
  const row={venue:v,tag,params:p,time:new Date().toISOString()};log.push(row);
  if(stop){row.skipped=stop;return}
  const {url}=request(v,k,p,known);
  row.path=url.pathname;
  let raw;
  try{
   raw=execFileSync('/usr/bin/curl',['-q','--noproxy','*','--proto','=https','-s','--max-time','18','--connect-timeout','8','--max-filesize',String(maxBytes),'-w','%{http_code}',url.href],{maxBuffer:maxBytes+100,stdio:['ignore','pipe','pipe']});
  }catch(e){if(!Number.isInteger(e.status))throw e;row.error='curl-'+e.status;stop=row.error;console.log(v,k,stop);return}
  row.status=Number(raw.subarray(-3).toString());raw=raw.subarray(0,-3);
  row.size=raw.length;
  if([403,451,418,429].includes(row.status))stop='HTTP '+row.status;
  console.log(v,tag,row.status,row.size);
  if(row.status!==200)return;
  let x;
  try{x=JSON.parse(raw)}catch{row.error='JSON';return}
  if(v==='alpha'){if(!x.data){row.error='alpha response';return}x=x.data}
  const syms=x.symbols??x.optionSymbols;
  let sample=x;
  if(Array.isArray(syms)){
   sample={rateLimits:x.rateLimits,symbols:short(syms,fields)};
   row.count=syms.length;
   for(const s of syms){
    for(const name of [s.symbol,s.pair,s.underlying])if(name)known.add(name);
    if(s.expiryDate){const [coin,date]=s.symbol.split('-');known.add(coin);known.add(coin+'-'+date)}
   }
  }else if(Array.isArray(x)){
   row.count=x.length;
   if(k==='tokens')sample=short(x,'symbol name alphaId'.split(' '));
   else if(k==='ticker/24hr')sample=short(x,'symbol priceChangePercent openPrice lastPrice volume quoteVolume closeTime baseVolume'.split(' '));
  }
  const buf=gzipSync(JSON.stringify(sample)),file=v+'-'+tag+'.json.gz';
  keep(file,buf);Object.assign(row,{file,sha256:hash(buf)});
  return x
 }
 const t=v==='spot'?{symbolStatus:'TRADING',showPermissionSets:'false'}:{};
 const info=await one(v==='alpha'?'get-exchange-info':'exchangeInfo',t);
 if(!info)continue;
 if(v==='options'){
  const opt=info.optionSymbols?.find(s=>s.symbol.startsWith('BTC-')&&s.expiryDate>Date.now());
  if(!opt)continue;
  await one('mark');await one('ticker');await one('index',{underlying:opt.underlying});
  await one('openInterest',{underlyingAsset:'BTC',expiration:opt.symbol.split('-')[1]});
  continue;
 }
 if(v==='alpha'){
  const symbol=info.symbols.find(s=>s.quoteAsset==='USDT'&&s.status==='TRADING')?.symbol;
  await one('tokens');
  if(!symbol)continue;
  await one('ticker',{symbol});await one('klines',{symbol,interval:'1h',limit:120});
  await one('fullDepth',{symbol,limit:20});await one('agg-trades',{symbol,limit:10});continue;
 }
 const spot=v==='spot',inverse=v==='coin',symbol=inverse?'BTCUSD_PERP':'BTCUSDT',pair=inverse?'BTCUSD':'BTCUSDT';
 if(!known.has(symbol))throw Error('missing public pair');
 if(spot)await one('exchangeInfo',{permissions:'TRD_GRP_261',showPermissionSets:'false'},'group');
 await one('ticker/24hr');
 if(spot)await one('ticker/price');else {await one('premiumIndex');await one('openInterest',{symbol})}
 await one('klines',{symbol,interval:'1h',limit:120});await one('depth',{symbol,limit:100});
 if(spot)continue;
 await one('fundingRate',{symbol,limit:50});await one('fundingInfo');
 if(!inverse)await one('tradingSchedule');
 const period='1h',limit=24,contractType='PERPETUAL';
 for(const k of ['openInterestHist','globalLongShortAccountRatio'])await one(k,inverse?{pair,period,limit}:{symbol,period,limit});
 await (inverse?one('takerBuySellVol',{pair,contractType,period,limit}):one('takerlongshortRatio',{symbol,period,limit}));
 await one('basis',{pair,contractType,period,limit});
}
keep('probe.json',JSON.stringify(log,null,2)+'\n');
