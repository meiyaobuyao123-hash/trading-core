// Component test only. Packaged WKWebView has a separate native button acceptance path.
import {build} from 'esbuild'
import {chromium} from '@playwright/test'
import assert from 'node:assert/strict'
const entry=`
import React from 'react'
import {createRoot} from 'react-dom/client'
import {PlatformOrder} from './packages/ui/src/trade'
let n=0
const client=async(op,args)=>{
 if(op==='status')return [{platform:'binance',environments:['demo']}]
 if(op==='preview'){
  const reference=n++?'101':'100'
  return {reference,price:reference,hash:'q'+n,quantity:'1',tolerance:1,stopLevel:reference*0.95,stop:'保护',loss:'5',cost:reference,quoteUntil:Date.now()+10000}
 }
 if(op==='submit'){document.title=args.hash+'-'+args.stopPct;return {state:'filled'}}
 throw Error()
}
createRoot(document.getElementById('root')).render(<PlatformOrder draft="x" rev={1} client={client} stopHint="required"/>)
`
const js=(await build({stdin:{contents:entry,resolveDir:process.cwd(),loader:'tsx'},bundle:true,write:false,platform:'browser',define:{MA_PLATFORM_ICONS:'{}'},loader:{'.png':'dataurl','.woff2':'dataurl'}})).outputFiles[0].text
const browser=await chromium.launch({executablePath:process.env.MA_TEST_CHROMIUM})
try{
 const page=await browser.newPage({offline:true})
 page.setDefaultTimeout(6500)
 await page.setContent('<div id="root"></div>')
 await page.addScriptTag({content:js})
 const button=s=>page.getByRole('button',{name:s})
 const field=page.getByLabel('修改止损比例')
 await field.waitFor()
 assert(await button('确认下单').isDisabled())
 await field.fill('5')
 await page.getByText(/报价每 3 秒/).waitFor()
 await page.getByText(/价格变动超过/).waitFor()
 await button('确认下单').click()
 await page.waitForFunction(()=>document.title==='q2-5')
 console.log('PASS: missing stop denied; latest price after 3 s; drift visible; approved quote and percentage bound')
}finally{await browser.close()}
