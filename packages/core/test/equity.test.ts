import {it,expect} from 'vitest';
import {Equity,endpoint} from '../src/data/equity.js';
it('股票报价仅固定两个市场和三个 HTTPS 地址，无签名、无跳转、无凭据回显',async()=>{
 const routes=new Set();
 const q=new Equity(async()=>'synthetic-only',async(url,options)=>{
   const u=new URL(String(url));
   expect(u.origin).toBe('https://api.binance.com');expect(u.searchParams.has('signature')).toBe(false);
   expect(options).toMatchObject({method:'GET',redirect:'error',credentials:'omit',headers:{'X-MBX-APIKEY':'synthetic-only'}});
   routes.add(u.pathname);
   const symbol=u.pathname.includes('equity-hk')?'00700':'AAPL';
   if(u.pathname.endsWith('exchangeInfo'))return Response.json({symbols:[{symbol}]});
   if(u.pathname.endsWith('tokenized-assets'))return Response.json([{assetCode:'ABC',underlyingEquitySymbol:symbol,multiplier:'2',multiplierValid:true}]);
   return Response.json({symbol,bidPrice:'12.3',askPrice:'12.4',extra:'synthetic-only'})
 });
 expect(await q.verify('synthetic-only')).toBe(true);
 for(const a of ['equity','equity-hk'] as const)expect((await q.mapping(a))[0].multiplier).toBe('2');
 const out=await q.quote({source:'binance',codes:['US.AAPL','HK.00700']});
 expect(out.items).toHaveLength(2);expect(JSON.stringify(out)).not.toContain('synthetic-only');
 expect(routes.size).toBe(6)
});
it('拒绝域名和参数注入及跳转',async()=>{
 expect(()=>endpoint('evil' as any,'exchangeInfo')).toThrow();
 expect(()=>endpoint('equity','quote','ABC&key=X')).toThrow();
 expect(()=>endpoint('equity','other' as any)).toThrow();
 const api=new Equity(async()=>'synthetic',async()=>new Response(null,{status:302,headers:{location:'https://invalid.example'}}));
 await expect(api.verify('synthetic')).rejects.toThrow();
 await expect(api.quote({source:'binance',codes:['US.AAPL'],headers:{}})).rejects.toThrow()
})
