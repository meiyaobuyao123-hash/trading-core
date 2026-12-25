import assert from 'node:assert/strict';
export async function runFlows(adapter,product,folder){
 const evaluate=adapter.evaluate;
 const click=async(text)=>{const end=Date.now()+10000;while(Date.now()<end){const ok=await evaluate(t=>{const nodes=[...(document.querySelector('[role=dialog]')||document).querySelectorAll('button')].filter(b=>b.getClientRects().length&&!b.disabled);const b=nodes.find(b=>b.getAttribute('aria-label')===t)||nodes.find(b=>b.textContent.trim()===t);if(!b)return false;b.click();return true;},text);if(ok)return;await new Promise(r=>setTimeout(r,80));}throw new Error('button not found: '+text);};
 const text=()=>evaluate(()=>document.body.innerText);
 const wait=async(test,label,timeout=20000)=>{const end=Date.now()+timeout;while(Date.now()<end){if(await test())return;await new Promise(r=>setTimeout(r,120));}throw new Error('UI timeout: '+label);};
 const has=async(t)=>(await text()).includes(t);
 const input=async(label,value)=>evaluate(({label,value})=>{const e=document.querySelector(`input[aria-label="${label}"]`);if(!e)throw new Error('missing input');const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(e,value);e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));},{label,value});
 const select=async(label,value)=>evaluate(({label,value})=>{const e=document.querySelector(`select[aria-label="${label}"]`);if(!e)throw new Error('missing select');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,value);e.dispatchEvent(new Event('change',{bubbles:true}));},{label,value});
 const ratios={text:100,input:100,focus:100};
 async function inspect(){
  const r=await evaluate(async()=>{
    const parts=s=>s.match(/[\d.]+/g).map(Number);
    const lum=s=>parts(s).slice(0,3).reduce((sum,v,i)=>{
      const n=v/255;return sum+[.2126,.7152,.0722][i]*(n<=.04045?n/12.92:((n+.055)/1.055)**2.4);
    },0);
    const contrast=(a,b)=>(Math.max(lum(a),lum(b))+.05)/(Math.min(lum(a),lum(b))+.05);
    const bg=e=>{
      const v=getComputedStyle(e).backgroundColor;
      return parts(v)[3]===0 && e.parentElement ? bg(e.parentElement) : v;
    };
    let text=100,input=100,focus=100;
    const fonts=await Promise.all(['Geist','Geist Mono'].map(async n=>(await document.fonts.load('13px "'+n+'"','123')).some(f=>f.status==='loaded')));
    for(const e of document.querySelectorAll('.tc-shell *')){
      if(!e.getClientRects().length || getComputedStyle(e).visibility!=='visible')continue;
      const s=getComputedStyle(e);
      if([...e.childNodes].some(n=>n.nodeType===3 && n.textContent.trim()) || e.matches('input,select'))
        text=Math.min(text,contrast(s.color,bg(e)));
      if(e.matches('input,select'))input=Math.min(input,contrast(s.borderTopColor,bg(e.parentElement)));
      if(e.matches(':focus-visible') && s.outlineStyle!=='none') focus=Math.min(focus,contrast(s.outlineColor,bg(e.parentElement)));
    }
    const external=performance.getEntriesByType('resource').filter(r=>{
      const u=new URL(r.name);return !['localhost','ipc.localhost','127.0.0.1','[::1]'].includes(u.hostname)&&!['data:','blob:','ipc:'].includes(u.protocol);
    }).length;
    return {text,input,focus,fonts,external,light: getComputedStyle(document.documentElement).colorScheme==='light' && lum(bg(document.body))===1};
  });
  assert(r.light && r.external===0 && r.fonts.every(Boolean),JSON.stringify(r));
  for(const k of Object.keys(ratios)){ratios[k]=Math.min(ratios[k],r[k]);assert(r[k]>=(k==='text'?4.5:3),JSON.stringify(r));}
 }
 const pair=async name=>{
  for(const [w,h] of [[1440,900],[960,640]]){
    await adapter.resize(w,h);
    await wait(()=>evaluate(([w,h])=>innerWidth===w && innerHeight===h,[w,h]),'viewport '+w);
    await inspect();await new Promise(r=>setTimeout(r,135));
    assert(await evaluate(()=>!document.querySelector('input[type=password]')&&!/(?:https?:|sk-|0x[a-fA-F0-9]{40})/.test(document.body.innerText)),'unsafe screenshot');
    await adapter.screenshot(folder+'/'+name+'-'+w+'x'+h+'.png',w,h);
  }
 };
 const step=n=>evaluate(n=>document.querySelector('.tc-dialog li:nth-child('+n+')[aria-current="step"]')!==null,n);
 const shotStep=async n=>{await wait(()=>step(n),'wizard step '+n);await pair('connect-'+n);};
 const openDisconnect=async()=>{
   if(!await evaluate(()=>!!document.querySelector('.tc-manage')))await click('管理');
   await click('断开');await wait(()=>evaluate(()=>document.querySelector('[role=dialog]')?.getAttribute('aria-label')==='确认断开' && document.activeElement?.textContent==='取消'),'cancel has focus');
 };
 async function keyboard(){
   const key=adapter.nativeKey;
   const focus=()=>evaluate(()=>[document.activeElement?.tagName,document.activeElement?.textContent.trim().slice(0,14),!!document.activeElement?.closest('[role=dialog]')]);
   const activate=async label=>{
     const modal=await evaluate(()=>!!document.querySelector('[role=dialog]'));
     for(let k=0;k<30;k++){
       const [tag,name,inside]=await focus();
       if(modal)assert(inside,'focus escaped dialog');
       if(tag==='BUTTON' && name===label){await inspect();await key('space');return;}
       await key('tab');
     }
     throw Error('未能用键盘到达 '+label);
   };
   await adapter.key('2');await wait(()=>has('连接你的第一个交易所'),'keyboard start');
   await activate('连接交易所');await wait(()=>step(1),'keyboard wizard');
   for(let n=0;n<13;n++){await key('tab');assert((await focus())[2],'focus trap');}
   await key('escape');await wait(async()=> (await focus())[1]==='连接交易所','Esc return');
   await activate('连接交易所');await wait(()=>step(1),'wizard restart');
   await activate('下一步');await wait(()=>step(2),'keyboard 2');await activate('下一步');await wait(()=>step(3),'keyboard 3');
   await activate('打开安全输入面板');await wait(()=>step(4),'keyboard 4');await activate('保存到钥匙串');
   await wait(()=>has('管理'),'keyboard connected');await adapter.key('3');await wait(()=>has('USDT 估算总值'),'keyboard valuation');
   await adapter.key('2');await wait(()=>has('管理'),'keyboard back');await activate('管理');await wait(()=>has('断开'),'keyboard manage');
   await activate('断开');await wait(async()=> (await focus())[1]==='取消','safe focus');await activate('断开');
   await wait(()=>has('连接你的第一个交易所'),'keyboard disconnected');
   assert(ratios.focus<100 && ratios.input<100,'missing focus/input sample');
 }
 await wait(()=>has('正在启动'),'bootstrap');
 await pair('startup');
 await evaluate(()=>window.showStartupError('本地服务未就绪，请检查日志。','logs/'));
 await wait(()=>has('Agent 没有启动成功'),'startup failure');await pair('failure');
 await click('查看原因');await wait(()=>has('日志位置'),'failure details');
 for(const [key,title] of [['2','交易所'],['3','资产'],[',','设置'],['1','Agent']]){await adapter.key(key);await wait(()=>evaluate(t=>!![...document.querySelectorAll('h1')].find(x=>x.textContent===t),title),'shortcut '+title);}

 await click('设置');await wait(()=>has('模型与 Agent'),'settings');await pair('settings');
 await click('交易所');await wait(()=>has('连接你的第一个交易所'),'exchange empty');await pair('empty-exchanges');
 await click('资产');await wait(()=>has('还没有可查看的资产'),'asset empty');await pair('empty-assets');
 await click('交易所');await click('连接交易所');await input('连接名称','自动化币安现货');
 await shotStep(1);await click('下一步');await shotStep(2);await click('下一步');await shotStep(3);await click('打开安全输入面板');
 await wait(()=>has('连接可用，请核对后保存'),'native input and validation');await shotStep(4);await click('保存到钥匙串');await wait(()=>evaluate(()=>!document.querySelector('.tc-overlay')),'save completed');await wait(()=>has('自动化币安现货'),'saved');assert(await has('测试网无法校验权限（测试网无真实资金）'));
 await click('资产');await wait(()=>has('USDT 估算总值'),'valuation');assert(await evaluate(()=>document.querySelector('[data-testid="estimate"]')?.textContent.includes('66100.00')));
 await wait(()=>evaluate(()=>['余额','持仓','普通挂单'].every(t=>document.querySelector('section[aria-label="'+t+'"] table'))),'three tables');await wait(()=>has('BTCUSDT'),'orders');
 await click('交易所');await click('连接交易所');await select('账户类型','usdm');await input('连接名称','自动化币安合约');await click('下一步');await click('返回');await click('下一步');await click('下一步');await click('打开安全输入面板');await wait(()=>has('连接可用，请核对后保存'),'usdm validation');await click('保存到钥匙串');await wait(()=>evaluate(()=>!document.querySelector('.tc-overlay')),'usdm save');await click('资产');await wait(()=>has('BTCUSDT'),'usdm positions');
 await click('交易所');await click('连接交易所');await select('交易所','okx');await input('连接名称','自动化OKX');await click('下一步');await click('下一步');await click('打开安全输入面板');await wait(()=>has('连接可用，请核对后保存'),'okx validation');await click('保存到钥匙串');await wait(()=>evaluate(()=>!document.querySelector('.tc-overlay')),'save completed');await wait(()=>has('自动化OKX'),'second exchange');
 await click('连接交易所');await select('交易所','hyperliquid');await input('连接名称','自动化观察');await click('下一步');await input('主钱包地址','0x0000000000000000000000000000000000000000');assert(await has('观察模式（只读）'));await click('下一步');await click('读取公开账户');await wait(()=>has('连接可用，请核对后保存'),'hl validation');await click('保存观察地址');await wait(()=>evaluate(()=>!document.querySelector('.tc-overlay')),'save completed');await wait(()=>has('自动化观察'),'hl saved');await click('管理');await pair('exchanges');await click('管理');await click('资产');await pair('assets');await click('交易所');
 await click('连接交易所');await input('连接名称','凭据错误');await click('下一步');await click('下一步');await click('打开安全输入面板');await wait(()=>has('交易所未接受这组凭据'),'auth error');await click('取消连接');
 await click('连接交易所');await select('连接环境','live');await input('连接名称','提现权限');await click('下一步');await click('下一步');await click('打开安全输入面板');await wait(()=>has('不保存带提现权限'),'withdraw rejected');assert(!await has('连接可用，请核对后保存'));await click('取消连接');
 // 当前环境只作筛选，不修改已有连接。
 await click('实盘');await wait(()=>has('连接你的第一个交易所'),'live isolated');await inspect();await click('测试网');await wait(()=>has('自动化币安现货'),'test restored');
 for(let i=0;i<4;i++){await openDisconnect();await click('断开');await new Promise(r=>setTimeout(r,200));}
 await wait(()=>has('连接你的第一个交易所'),'disconnected');

 const make=async alias=>{await click('连接交易所');await input('连接名称',alias);await click('下一步');await click('下一步');await click('打开安全输入面板');};
 for(const [code,copy] of [['READ_MISSING','必要的读取权限'],['PERMISSIONS_UNKNOWN','完整权限'],['WRITE_FORBIDDEN','带写入权限'],['RATE_LIMIT','刷新过于频繁'],['TIMEOUT','响应超时'],['NETWORK','暂时连不上'],['REGION_OR_IP_DENIED','账户地区'],['CLOCK_SKEW','自动校时'],['VENUE_UNAVAILABLE','暂时不可用'],['SCHEMA_CHANGED','数据格式'],['KEYCHAIN_UNAVAILABLE','钥匙串未允许访问'],['DUPLICATE_ACCOUNT','已经连接'],['LOCAL_STORAGE','本机数据暂不可用'],['UNKNOWN','未识别的问题']]){await make('ERROR:'+code);await wait(()=>has(copy),'error '+code);await inspect();assert(!await has('连接可用，请核对后保存'));await click('取消连接');}
 for(const alias of ['过期资产','空资产','断开失败']){await make(alias);await wait(()=>has('连接可用，请核对后保存'),'edge validation');await click('保存到钥匙串');await wait(()=>evaluate(()=>!document.querySelector('.tc-overlay')),'edge save');await click('资产');await wait(()=>has('USDT 估算总值'),'edge assets');
 if(alias==='过期资产'){assert(await has('可能过期'));assert(await has('已过期'));assert(await evaluate(()=>document.querySelector('[data-testid="estimate"]').textContent.includes('—')));}
 if(alias==='空资产'){assert(await has('当前没有可展示的'));}
 await evaluate(()=>{Object.defineProperty(navigator,'onLine',{configurable:true,get:()=>false});window.dispatchEvent(new Event('offline'));});await wait(()=>has('当前离线'),'offline');await inspect();await evaluate(()=>{delete navigator.onLine;window.dispatchEvent(new Event('online'));});await wait(async()=>!await has('当前离线'),'online');
 await click('交易所');await openDisconnect();await click('取消');await wait(()=>evaluate(()=>!document.querySelector('.tc-overlay')),'disconnect canceled');await wait(()=>evaluate(()=>document.activeElement?.textContent==='断开'),'restore focus');await openDisconnect();await click('断开');
 if(alias==='断开失败'){await wait(()=>has('钥匙串未允许访问'),'delete failure');await click('断开');}
 await wait(()=>has('连接你的第一个交易所'),'edge disconnected');}
 if(adapter.resize){await adapter.resize(1000,700);await wait(()=>evaluate(()=>innerWidth<=1010),'resize');await adapter.resize(1220,820);}
 await keyboard();await inspect();
 return {product,result:'passed',screenshots:22,ratios,checks:['navigation','shortcuts','light-only','keyboard','both-sizes','load-and-failure','contrast','offline-fonts','empty','wizard','native-secure-input','binance-test-warning','valuation','binance-usdm','okx','hl-watch-only','auth-error','withdraw-reject','environment-isolation','disconnect','14-error-messages','stale-assets','empty-balances','offline-recovery','disconnect-cancel-failure-retry','resize']};
}
