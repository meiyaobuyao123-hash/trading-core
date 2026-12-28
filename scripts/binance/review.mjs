// Independent auditor. Takes JSON on stdin; the only other inputs are the archived public samples.
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import assert from 'node:assert/strict';
const out=JSON.parse(readFileSync(0,'utf8'));
const load=name=>JSON.parse(gunzipSync(readFileSync('testdata/binance-20261228/'+name+'.json.gz')));
const t=load('usdm-ticker-24hr'),btc=t.find(x=>x.symbol==='BTCUSDT');
const mark=load('usdm-premiumIndex');
const checks=[];
function same(name,a,b){assert.deepEqual(a,b,name+' '+JSON.stringify([a,b]));checks.push(name)}
const sig=x=>Number(x.toPrecision(8));
const reported=out.overview.items[0];
same('涨跌幅',+reported.change24hPct,Number(((+btc.lastPrice/+btc.openPrice-1)*100).toFixed(3)));
const hours=load('usdm-tradingSchedule').marketSchedules.EQUITY.sessions.find(x=>x.startTime<=out.at&&out.at<x.endTime);
same('开盘时段',out.session.items[0].session,({OVERNIGHT:'overnight',REGULAR:'regular',PRE_MARKET:'pre',AFTER_MARKET:'after',NO_TRADING:'closed'})[hours.type]);
same('下一次变化',Date.parse(out.session.items[0].nextSessionAt),hours.endTime);
const active=load('usdm-exchangeInfo').symbols.filter(x=>x.status==='TRADING'&&['PERPETUAL','TRADIFI_PERPETUAL'].includes(x.contractType)).map(x=>x.symbol);
const top=t.filter(x=>active.includes(x.symbol)&&+x.quoteVolume>=1e6).sort((a,b)=>+b.quoteVolume- +a.quoteVolume);
same('成交额榜',out.ranking.items.map(x=>x.symbol),top.slice(0,10).map(x=>x.symbol));
const premium=out.ranking.items.filter(x=>x.kind!=='crypto').concat(out.tradfi?.items??[]);
assert.ok(premium.length);
for(const item of premium){
 const v=mark.find(x=>x.symbol===item.symbol);
 same('溢价 '+item.symbol, +item.premiumPct,sig(100*(v.markPrice-v.indexPrice)/+v.indexPrice))
}
const bars=load('usdm-klines').filter(r=>r[6]<out.at);
const close=bars.map(r=>+r[4]),diff=close.slice(1).map((x,i)=>x-close[i]);
const avg=a=>a.reduce((x,y)=>x+y,0)/a.length;
const smooth=(xs,k,b)=>xs.slice(k).reduce((x,y)=>x*(1-b)+y*b,avg(xs.slice(0,k)));
const w=a=>smooth(a,14,1/14);
const gain=w(diff.map(v=>Math.max(v,0))),loss=w(diff.map(v=>Math.max(-v,0)));
const last=bars.slice(-20),i=out.candles.indicators;
const res={ema20:smooth(close,20,2/21),ema50:smooth(close,50,2/51),rsi14:100*gain/(gain+loss),
 atr14:w(bars.slice(1).map((x,k)=>Math.max(x[2]-x[3],Math.abs(x[2]-close[k]),Math.abs(x[3]-close[k])))),
 high20:Math.max(...last.map(x=>+x[2])),low20:Math.min(...last.map(x=>+x[3])),
 volumeRatioPct:100*bars.at(-1)[5]/avg(bars.slice(-21,-1).map(x=>+x[5]))};
for(const [name,val] of Object.entries(res))same(name,Number(i[name]),sig(val));
const options=load('options-openInterest'),index=+load('options-index').indexPrice,o=out.options.expiries[0];
const strike=load('options-exchangeInfo').symbols.filter(x=>x.symbol.startsWith('BTC-270326-')).map(x=>+x.strikePrice);
const oi=side=>options.filter(x=>x.symbol.endsWith(side)).reduce((n,x)=>n+Number(x.sumOpenInterest),0);
same('平值',o.atm,strike.sort((a,b)=>Math.abs(a-index)-Math.abs(b-index)||a-b)[0]);
same('持仓比',+o.putCallRatio,sig(oi('-P')/oi('-C')));
console.log(checks.length,checks.join(' '));
