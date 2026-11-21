import assert from 'node:assert/strict';
export async function runFlows(adapter,product,folder){
 const evaluate=adapter.evaluate;
 const click=async(text)=>{const end=Date.now()+10000;while(Date.now()<end){const ok=await evaluate(t=>{const nodes=[...document.querySelectorAll('button')].filter(b=>b.getClientRects().length&&!b.disabled);const b=nodes.find(b=>b.getAttribute('aria-label')===t)||nodes.find(b=>b.textContent.trim()===t);if(!b)return false;b.click();return true;},text);if(ok)return;await new Promise(r=>setTimeout(r,80));}throw new Error('button not found: '+text);};
 const text=()=>evaluate(()=>document.body.innerText);
 const wait=async(test,label,timeout=20000)=>{const end=Date.now()+timeout;while(Date.now()<end){if(await test())return;await new Promise(r=>setTimeout(r,120));}throw new Error('UI timeout: '+label);};
 const has=async(t)=>(await text()).includes(t);
 const input=async(label,value)=>evaluate(({label,value})=>{const e=document.querySelector(`input[aria-label="${label}"]`);if(!e)throw new Error('missing input');const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(e,value);e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));},{label,value});
 const select=async(label,value)=>evaluate(({label,value})=>{const e=document.querySelector(`select[aria-label="${label}"]`);if(!e)throw new Error('missing select');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,value);e.dispatchEvent(new Event('change',{bubbles:true}));},{label,value});
 await wait(()=>has('测试网 · 只读'),'bootstrap');
 for(const [key,title] of [['2','交易所'],['3','资产'],[',','设置'],['1','Agent']]){await adapter.key(key);if(title!=='Agent')await wait(()=>evaluate(t=>!![...document.querySelectorAll('h1')].find(x=>x.textContent===t),title),'shortcut '+title);}
 for(const theme of ['light','dark']){
  await click('设置');await click(theme==='light'?'浅色':'深色');await wait(()=>evaluate(v=>document.documentElement.dataset.tradingTheme===v,theme),'theme');
  await click('交易所');await wait(()=>has('连接你的第一个交易所'),'exchange empty');await adapter.screenshot(folder+'/'+product+'-exchanges-'+theme+'.png');
  await click('＋ 连接交易所');await click('下一步');await wait(()=>has('步骤 2/4'),'wizard');await adapter.screenshot(folder+'/'+product+'-wizard-'+theme+'.png');await click('取消连接');
  await click('资产');await wait(()=>has('还没有可查看的资产'),'asset empty');await adapter.screenshot(folder+'/'+product+'-assets-empty-'+theme+'.png');
 }
 await click('交易所');await click('＋ 连接交易所');await input('连接名称','自动化币安现货');await click('下一步');await click('下一步');await click('打开安全输入面板');
 await wait(()=>has('连接可用，请核对后保存'),'native input and validation');await click('保存到钥匙串');await wait(()=>evaluate(()=>!document.querySelector('.tc-overlay')),'save completed');await wait(()=>has('自动化币安现货'),'saved');assert(await has('测试网无法校验权限（测试网无真实资金）'));
 await click('资产');await wait(()=>has('USDT 估算总值'),'valuation');assert(await evaluate(()=>document.querySelector('[data-testid="estimate"]')?.textContent.includes('66100.00')));
 await click('持仓');await click('普通挂单');await wait(()=>has('BTCUSDT'),'orders');
 await click('交易所');await click('＋ 连接交易所');await select('账户类型','usdm');await input('连接名称','自动化币安合约');await click('下一步');await click('返回');await click('下一步');await click('下一步');await click('打开安全输入面板');await wait(()=>has('连接可用，请核对后保存'),'usdm validation');await click('保存到钥匙串');await wait(()=>evaluate(()=>!document.querySelector('.tc-overlay')),'usdm save');await click('资产');await click('持仓');await wait(()=>has('BTCUSDT'),'usdm positions');
 await click('交易所');await click('＋ 连接交易所');await select('交易所','okx');await input('连接名称','自动化OKX');await click('下一步');await click('下一步');await click('打开安全输入面板');await wait(()=>has('连接可用，请核对后保存'),'okx validation');await click('保存到钥匙串');await wait(()=>evaluate(()=>!document.querySelector('.tc-overlay')),'save completed');await wait(()=>has('自动化OKX'),'second exchange');
 await click('＋ 连接交易所');await select('交易所','hyperliquid');await input('连接名称','自动化观察');await click('下一步');await input('主钱包地址','0x0000000000000000000000000000000000000000');assert(await has('观察模式（只读）'));await click('下一步');await click('读取公开账户');await wait(()=>has('连接可用，请核对后保存'),'hl validation');await click('保存观察地址');await wait(()=>evaluate(()=>!document.querySelector('.tc-overlay')),'save completed');await wait(()=>has('自动化观察'),'hl saved');
 await click('＋ 连接交易所');await input('连接名称','凭据错误');await click('下一步');await click('下一步');await click('打开安全输入面板');await wait(()=>has('交易所未接受这组凭据'),'auth error');await click('取消连接');
 await click('＋ 连接交易所');await select('连接环境','live');await input('连接名称','提现权限');await click('下一步');await click('下一步');await click('打开安全输入面板');await wait(()=>has('不保存带提现权限'),'withdraw rejected');assert(!await has('连接可用，请核对后保存'));await click('取消连接');
 // 当前环境只作筛选，不修改已有连接。
 await select('查看环境','live');await wait(()=>has('连接你的第一个交易所'),'live isolated');await select('查看环境','test');await wait(()=>has('自动化币安现货'),'test restored');
 for(let i=0;i<4;i++){await click('断开连接');await wait(()=>has('确认断开'),'disconnect dialog');await click('确认断开');await new Promise(r=>setTimeout(r,200));}
 await wait(()=>has('连接你的第一个交易所'),'disconnected');

 const make=async alias=>{await click('＋ 连接交易所');await input('连接名称',alias);await click('下一步');await click('下一步');await click('打开安全输入面板');};
 for(const [code,copy] of [['READ_MISSING','必要的读取权限'],['PERMISSIONS_UNKNOWN','完整权限'],['WRITE_FORBIDDEN','带写入权限'],['RATE_LIMIT','刷新过于频繁'],['TIMEOUT','响应超时'],['NETWORK','暂时连不上'],['REGION_OR_IP_DENIED','账户地区'],['CLOCK_SKEW','自动校时'],['VENUE_UNAVAILABLE','暂时不可用'],['SCHEMA_CHANGED','数据格式'],['KEYCHAIN_UNAVAILABLE','钥匙串未允许访问'],['DUPLICATE_ACCOUNT','已经连接'],['LOCAL_STORAGE','本机数据暂不可用'],['UNKNOWN','未识别的问题']]){await make('ERROR:'+code);await wait(()=>has(copy),'error '+code);assert(!await has('连接可用，请核对后保存'));await click('取消连接');}
 for(const alias of ['过期资产','空资产','断开失败']){await make(alias);await wait(()=>has('连接可用，请核对后保存'),'edge validation');await click('保存到钥匙串');await wait(()=>evaluate(()=>!document.querySelector('.tc-overlay')),'edge save');await click('资产');await wait(()=>has('USDT 估算总值'),'edge assets');
 if(alias==='过期资产'){assert(await has('可能过期'));assert(await has('已过期'));assert(await evaluate(()=>document.querySelector('[data-testid="estimate"]').textContent.includes('—')));}
 if(alias==='空资产'){assert(await has('当前没有可展示的'));}
 await evaluate(()=>{Object.defineProperty(navigator,'onLine',{configurable:true,get:()=>false});window.dispatchEvent(new Event('offline'));});await wait(()=>has('当前离线'),'offline');await evaluate(()=>{delete navigator.onLine;window.dispatchEvent(new Event('online'));});await wait(async()=>!await has('当前离线'),'online');
 await click('交易所');await click('断开连接');await click('取消');await wait(()=>evaluate(()=>!document.querySelector('.tc-overlay')),'disconnect canceled');await click('断开连接');await click('确认断开');
 if(alias==='断开失败'){await wait(()=>has('钥匙串未允许访问'),'delete failure');await click('确认断开');}
 await wait(()=>has('连接你的第一个交易所'),'edge disconnected');}
 if(adapter.resize){await adapter.resize(1000,700);await wait(()=>evaluate(()=>innerWidth<=1010),'resize');await adapter.resize(1220,820);}
 await click('设置');await click('浅色');await click('收起列表');await click('展开列表');
 return {product,result:'passed',screenshots:6,checks:['navigation','shortcuts','themes','empty','wizard','native-secure-input','binance-test-warning','valuation','binance-usdm','okx','hl-watch-only','auth-error','withdraw-reject','environment-isolation','disconnect','14-error-messages','stale-assets','empty-balances','offline-recovery','disconnect-cancel-failure-retry','resize']};
}
