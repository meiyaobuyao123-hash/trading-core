import {gunzipSync} from 'node:zlib';
import {readFileSync} from 'node:fs';
export const frozen=(name:string)=>JSON.parse(gunzipSync(readFileSync(new URL('../../../testdata/binance-20261228/'+name+'.json.gz',import.meta.url))).toString());
export const fixture=(url:URL|RequestInfo)=>{
 const u=new URL(String(url)),p=u.searchParams;
 const venue=({'fapi.binance.com':'usdm','dapi.binance.com':'coin','data-api.binance.vision':'spot','www.binance.com':'alpha','eapi.binance.com':'options'} as Record<string,string>)[u.hostname];
 const leaf=u.pathname.split('/').at(-1);
 const tag=p.has('permissions')?'group':leaf==='list'?'tokens':leaf==='24hr'||leaf==='price'?'ticker-'+leaf:leaf;
 const data=frozen(venue+'-'+tag);
 if(venue==='alpha')return {success:true,code:'000000',data};
 return data;
}
