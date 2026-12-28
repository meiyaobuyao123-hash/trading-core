// Rebuild from reviewed public source extracts. Never infer by spelling or name suffix.
import {readFileSync,writeFileSync} from 'node:fs';
const {asOf,sources}=JSON.parse(readFileSync(new URL('listings.json',import.meta.url),'utf8'));
const stocks={};
for(const [url,rows] of Object.entries(sources)){
 if(!['www.binance.com','bstocks.finance','www.bstocks.finance'].includes(new URL(url).hostname))throw Error('source');
 for(const [ticker,underlying=null,region=null] of rows){
  if(!/^[A-Z0-9]+$/.test(ticker)||![null,'us','hk'].includes(region))throw Error('ticker');
  const prev=stocks[ticker];
  if(underlying&&prev?.underlying&&prev.underlying!==underlying)throw Error('conflicting underlying');
  stocks[ticker]={underlying:underlying??prev?.underlying??null,region:region??prev?.region??null}
 }
}
writeFileSync(new URL('../../packages/core/src/market/catalog/stocks.json',import.meta.url),JSON.stringify({asOf,stocks},null,2)+'\n');
