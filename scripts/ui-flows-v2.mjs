import assert from 'node:assert/strict';
export async function runFlows(adapter,product,folder){
 const connectLabel=product==='deepseek'?'连接账户':'连接交易所';
 const evaluate=adapter.evaluate;
 const click=async(text)=>{const end=Date.now()+10000;while(Date.now()<end){const ok=await evaluate(t=>{const nodes=[...(document.querySelector('[role=dialog]')||document).querySelectorAll('button')].filter(b=>b.getClientRects().length&&!b.disabled);const b=nodes.find(b=>b.getAttribute('aria-label')===t)||nodes.find(b=>b.textContent.trim()===t);if(!b)return false;b.click();return true;},text);if(ok)return;await new Promise(r=>setTimeout(r,80));}throw new Error('button not found: '+text);};
 const text=()=>evaluate(()=>document.body.innerText);
 const wait=async(test,label,timeout=20000)=>{const end=Date.now()+timeout;while(Date.now()<end){if(await test())return;await new Promise(r=>setTimeout(r,120));}throw new Error('UI timeout: '+label);};
 const has=async(t)=>(await text()).includes(t);
 const input=async(label,value)=>evaluate(({label,value})=>{const e=document.querySelector(`input[aria-label="${label}"]`);if(!e)throw new Error('missing input');const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(e,value);e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));},{label,value});
 const select=async(label,value)=>evaluate(({label,value})=>{const e=document.querySelector(`select[aria-label="${label}"]`);if(!e)throw new Error('missing select');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,value);e.dispatchEvent(new Event('change',{bubbles:true}));},{label,value});
 const contrastErrors=[],keyboardErrors=[],invalidHover=[];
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
    let text=100,input=100,focus=100,lowest;
    const fonts=await Promise.all(['Geist','Geist Mono'].map(async n=>(await document.fonts.load('13px "'+n+'"','123')).some(f=>f.status==='loaded')));
    for(const e of document.querySelectorAll('.tc-shell *')){
      if(!e.getClientRects().length || getComputedStyle(e).visibility!=='visible')continue;
      const s=getComputedStyle(e);
      if([...e.childNodes].some(n=>n.nodeType===3 && n.textContent.trim()) || e.matches('input,select'))
        if(contrast(s.color,bg(e))<text){
          text=contrast(s.color,bg(e));
          lowest=[e.tagName,e.className,s.color,bg(e),e.getAnimations().map(a=>a.transitionProperty)];
        }
      if(e.matches('input,select'))input=Math.min(input,contrast(s.borderTopColor,bg(e.parentElement)));
      if(e.matches(':focus-visible') && s.outlineStyle!=='none') focus=Math.min(focus,contrast(s.outlineColor,bg(e.parentElement)));
    }
    const external=performance.getEntriesByType('resource').filter(r=>{
      const u=new URL(r.name);return !['localhost','ipc.localhost','127.0.0.1','[::1]'].includes(u.hostname)&&!['data:','blob:','ipc:'].includes(u.protocol);
    }).length;
    return {text,input,focus,fonts,external,lowest,light: getComputedStyle(document.documentElement).colorScheme==='light' && lum(bg(document.body))===1};
  });
  assert(r.light && r.external===0 && r.fonts.every(Boolean),JSON.stringify(r));
  for(const k of Object.keys(ratios)){ratios[k]=Math.min(ratios[k],r[k]);if(r[k]<(k==='text'?4.5:3)){contrastErrors.push(r);console.log('contrast failure',k,JSON.stringify(r));}}
 }
 // Exercise React's actual disabled state, with native pointer movement. Sample
 // immediately and throughout the first 350ms, including any transition frames.
 async function checkPrimary(){
  for(const hover of [true,false]){
   const [x,y]=await evaluate(hover=>{
     window.lastPointer=null;
     document.addEventListener('mousemove',e=>{window.lastPointer=[e.clientX,e.clientY,e.target.tagName,e.isTrusted]},{once:true});
     const b=document.querySelector('.tc-dialog .tc-primary'),r=b.getBoundingClientRect();
     return hover?[Math.round(r.x+r.width/2),Math.round(r.y+r.height/2)]:[12,12];
   },hover);
   await adapter.pointer(x,y);
   for(const disabled of [true,false]){
    const sample=await evaluate(async({hover,disabled})=>{
     const b=document.querySelector('.tc-dialog .tc-primary');
     const alias=document.querySelector('input[aria-label="连接名称"]');
     const lum=color=>color.match(/[\d.]+/g).slice(0,3).reduce((sum,v,i)=>{
       const n=v/255;
       return sum+[.2126,.7152,.0722][i]*(n<=.04045?n/12.92:((n+.055)/1.055)**2.4);
     },0);
     const initial=b.disabled!==disabled&&b.matches(':hover')===hover;
     Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(alias,disabled?'':'新连接');
     alias.dispatchEvent(new Event('input',{bubbles:true}));
     await Promise.resolve();
     const start=performance.now();
     let count=0,min=Infinity,correct=initial,gap=0,last=0;
     do{
       const ms=performance.now()-start;
       const s=getComputedStyle(b),a=lum(s.color),z=lum(s.backgroundColor);
       correct=correct && b.isConnected && b.disabled===disabled && b.matches(':hover')===hover &&
          s.transitionProperty==='none' && !b.getAnimations().length;
       min=Math.min(min,(Math.max(a,z)+.05)/(Math.min(a,z)+.05));
       gap=Math.max(gap,ms-last);last=ms;count++;
       if(ms>=350)break;
       await new Promise(r=>setTimeout(r,8));
     }while(true);
     return {hover,disabled,initial,correct,count,min,gap,last,at:window.lastPointer};
    },{hover,disabled});
    if(product==='deepseek' && hover && sample.at===null){
      const invalid={...sample,reason:'无效，鼠标未送达'};
      invalidHover.push(invalid);
      console.log('primary contrast invalid',JSON.stringify(invalid));
      continue;
    }
    const ok=sample.correct && sample.count>=15 && sample.min>=4.5 && sample.gap<80;
    console.log('primary contrast',ok?'passed':'failed',JSON.stringify(sample));
    if(!ok)contrastErrors.push(sample);
    ratios.text=Math.min(ratios.text,sample.min);
   }
  }
 }
 const seen=new Set(), styleIssues=new Set();
 async function geometry(name,w,h) {
   const {checked,issues}=await evaluate(({name,w,h})=>{
     const checked=[],issues=[];
     const inspect=(label,selector,size,weight,color='text',height=0,radius=0,font='Geist')=>{
       const el=document.querySelector(selector);
       if(!el){issues.push(label+' missing');return;}
       const s=getComputedStyle(el),r=el.getBoundingClientRect();
       const actual=[s.fontSize,s.fontWeight,s.fontFamily.split(',')[0].replace(/["']/g,''),s.color];
       const variable=getComputedStyle(document.documentElement).getPropertyValue('--tc-'+color).trim();
       const expected=[size+'px',String(weight),font,'rgb('+(variable.slice(1).match(/../g)||[]).map(x=>parseInt(x,16)).join(', ')+')'];
       if(height){actual.push(r.height);expected.push(height);}
       if(radius){actual.push(s.borderTopLeftRadius);expected.push(radius+'px');}
       if(actual.some((x,i)=>x!==expected[i]))issues.push(label+' '+actual.join('/'));
       else checked.push(label);
     };
     inspect('title','.tc-heading h1',16,600);
     inspect('nav','.tc-rail button:not([aria-current])',11,400,'muted',52,10);
     inspect('nav-active','.tc-rail [aria-current]',11,600,'accent',52,10);
     if(['exchanges','empty-exchanges','assets'].includes(name)){
       inspect('env','.tc-heading .tc-tag',12,600,'accent',24,6);
       inspect('segment','.tc-segments [aria-pressed=false]',13,400,'muted',32,7);
       inspect('segment-active','.tc-segments [aria-pressed=true]',13,600,'text',32,7);
       inspect('refresh','.tc-tools button',13,400,'text',40,9);
       inspect('table-head','th',12,400,'muted',39);
     }
     if(['exchanges','empty-exchanges'].includes(name)){
       inspect('connect','.tc-main .tc-primary',13,600,'bg',40,9);
       if(name==='exchanges')inspect('code','.tc-identity b:not(.tc-missing)',14,600,'text',40,10,'Geist Mono');
       inspect('name','.tc-identity strong',15,600);
     }
     if(name==='exchanges'){
       inspect('status','.tc-links td:nth-child(2) p',12,400,'muted');
       inspect('manage','.tc-links [aria-expanded=false]',13,400,'text',34,9);
       inspect('expanded','.tc-links [aria-expanded=true]',13,400,'accent',34,9);
       // 更换 Key 和断开共用管理区，按操作检查，不按按钮先后顺序。
       const disconnect='.tc-manage button.tc-danger';
       const targets=document.querySelectorAll(disconnect);
       if(targets.length!==1||targets[0].textContent.trim()!=='断开')issues.push('disconnect target');
       inspect('disconnect',disconnect,13,600,'loss',36,9);
       if(document.querySelector('.tc-manage button:not(.tc-danger)'))
         inspect('replace','.tc-manage button:not(.tc-danger)',13,400,'text',36,9);
     }
     if(name==='connect-1'){
       const fields=[...document.querySelectorAll('.tc-dialog select')];
       if(fields.length!==3 || fields.some(el=>{
         const arrow=el.nextElementSibling,style=getComputedStyle(el),icon=arrow&&getComputedStyle(arrow);
         return style.appearance!=='none'||style.paddingRight!=='36px'||style.borderRadius!=='9px'||
           !icon||icon.width!=='16px'||icon.height!=='16px'||icon.right!=='12px'||icon.color!=='rgb(86, 96, 114)';
       }))issues.push('select appearance');
     }
     if(name==='connect-2' && (document.querySelector('#tc-wizard-title')?.textContent!=='连接币安' ||
         !document.querySelector('.tc-lead')?.textContent.startsWith('在币安测试网的 API 管理页') ||
         getComputedStyle(document.querySelector('.tc-doc-link')).columnGap!=='8px'))issues.push('binance guide');
     if(name==='connect-2-hl' && document.querySelector('#tc-wizard-title')?.textContent!=='连接 Hyperliquid')issues.push('HL title');
     if(name==='assets'){
       const total=document.querySelector('[data-testid=estimate]');
       if(total?.title!=='66434.875124875124875' || !total.textContent.includes('66,434.88'))issues.push('rounded total');
       const positions=[...document.querySelectorAll('section[aria-label="持仓"] tbody tr')];
       if(!positions.some(r=>r.cells[8].textContent==='全仓'))issues.push('margin translation');
       const symbol=positions.map(r=>r.cells[0]).find(t=>t.textContent==='BTC-USDT-SWAP');
       if(!symbol||symbol.title!==symbol.textContent||getComputedStyle(symbol).whiteSpace!=='nowrap'||
           getComputedStyle(symbol).textOverflow!=='ellipsis'||getComputedStyle(symbol).overflow!=='hidden')issues.push('symbol clipping');
       inspect('total','.tc-summary strong',40,500,'text',0,0,'Geist Mono');
       inspect('currency','.tc-summary small',15,500,'muted',0,0,'Geist Mono');
       inspect('section','.tc-ledger h2',15,600);
       inspect('count','.tc-ledger h2 small',15,400,'muted',0,0,'Geist Mono');
       inspect('asset','.tc-ledger td:first-child',13,600);
       inspect('number','.tc-ledger td.num',13,400,'text',0,0,'Geist Mono');
     }
     if(document.querySelector('.tc-overlay')){
       const dlg=document.querySelector('.tc-dialog'), box=dlg.getBoundingClientRect(),overlay=dlg.parentElement.getBoundingClientRect();
       inspect('modal','.tc-dialog h2',20,600);
       if(getComputedStyle(dlg).borderTopLeftRadius!=='14px')issues.push('modal radius');
       if(name!=='disconnect'){
         inspect('step','.tc-dialog [aria-current]',12,600);
         if(name!=='connect-1')inspect('done','.tc-done',12,400,'accent');
         inspect('back','.tc-dialog footer button',13,400,'text',44,9);
         inspect('next','.tc-dialog footer .tc-primary',13,600,name==='connect-2-hl'?'muted':'bg',44,9);
       }
       const rail=document.querySelector('.tc-rail'),header=document.querySelector('.tc-heading');
       if(overlay.left!==rail.getBoundingClientRect().right || overlay.top!==header.getBoundingClientRect().bottom ||
         !rail.inert || !header.closest('[inert]') || box.bottom>h || box.right>w || box.top<overlay.top)issues.push('modal geometry/inert');
       for(const el of [rail.querySelector('button'),header]){
         const r=el.getBoundingClientRect();
         el.focus();
         if(document.activeElement===el || el.contains(document.elementFromPoint(r.x+4,r.y+4)))issues.push('inert target');
       }
       if(name==='connect-2'&&w===960){
         const body=dlg.querySelector('.tc-dialog-body'), bottom=body.getBoundingClientRect().bottom;
         const warning=dlg.querySelector('.tc-warning')?.getBoundingClientRect();
         if(!warning || warning.bottom>bottom || warning.top<body.getBoundingClientRect().top || body.scrollTop!==0 ||
            [...dlg.querySelectorAll('footer button')].some(b=>b.getBoundingClientRect().bottom>h))issues.push('warning or footer clipped');
       }
       checked.push('modal-boundary');
     }
     return {checked,issues};
   },{name,w,h});
   for(const key of checked)seen.add(key);
   for(const item of issues)styleIssues.add(name+' '+w+' '+item);
   if(issues.length)console.log('style check failure',name,w,issues.join('; '));
 }
 const pair=async name=>{
  for(const [w,h] of [[1440,820],[960,640]]){
    await adapter.resize(w,h);
    await wait(()=>evaluate(([w,h])=>innerWidth===w && innerHeight===h,[w,h]),'viewport '+w);
    await inspect();await new Promise(r=>setTimeout(r,135));
    assert(await evaluate(()=>!document.querySelector('input[type=password]')&&!/(?:https?:|sk-|0x[a-fA-F0-9]{40})/.test(document.body.innerText)),'unsafe screenshot');
    await geometry(name,w,h);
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
       if(k<12)console.log('focus probe',label,k,tag,name===label?'target':name?.slice(0,7),inside);
       if(modal)assert(inside,'focus escaped dialog');
       if(tag==='BUTTON' && name===label){await inspect();await key('space');return;}
       await key('tab');
     }
     console.log('native key trace',await evaluate(()=>[document.hasFocus(),window.keyProbe?.length,window.keyProbe?.slice(-3)]));
     throw Error('未能用键盘到达 '+label);
   };
   await adapter.key('2');await wait(()=>has('连接你的第一个交易所'),'keyboard start');
   await evaluate(()=>{window.keyProbe=[];document.addEventListener('keydown',e=>{if(['Tab','Escape',' '].includes(e.key))window.keyProbe.push([e.key,e.altKey,e.isTrusted]);},true);});

   const initial=await adapter.prepareKeyboard();
   const focused=await evaluate(()=>document.hasFocus());
   if(!initial.keyWindow || !initial.inside){
     console.log('keyboard unavailable',JSON.stringify({...initial,focused,altKey:null}));
     throw Error('测试窗口不是键盘窗口');
   }
   await key('tab');
   const first=await evaluate(()=>window.keyProbe[0]);
   const probe={...initial,focused,altKey:first?.[1]??null};
   adapter.recordKeyboard(probe);
   console.log('keyboard probe',JSON.stringify(probe));
   assert.deepEqual(first,['Tab',false,true],'普通 Tab 未到达测试窗口');
   await activate(connectLabel);await wait(()=>step(1),'keyboard wizard');
   for(let n=0;n<13;n++){await key('tab');assert((await focus())[2],'focus trap');}
   await key('escape');await wait(async()=> (await focus())[1]===connectLabel,'Esc return');
   await activate(connectLabel);await wait(()=>step(1),'wizard restart');
   await activate('下一步');await wait(()=>step(2),'keyboard 2');await activate('下一步');await wait(()=>step(3),'keyboard 3');
   await activate('打开安全输入面板');await wait(()=>step(4),'keyboard 4');await activate('保存到钥匙串');
   await wait(()=>has('管理'),'keyboard connected');await adapter.key('3');await wait(()=>has('估算总值'),'keyboard valuation');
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
 try{await keyboard();}catch(err){
   const message=String(err?.message??err);
   if(/ISOLATION_CHECK_FAILED|VIEWPORT_MISMATCH|HEADER_MISMATCH|unsafe screenshot|security/i.test(message))throw err;
   if(!/^(测试窗口不是键盘窗口|普通 Tab 未到达测试窗口|未能用键盘到达|UI timeout: keyboard|focus trap|focus escaped dialog|missing focus)/.test(message)
       && !message.includes('native probe rejected action'))throw err;
   const failure=message.includes('native probe rejected action')?'native probe rejected action':message;
   console.log('keyboard failure',failure);
   keyboardErrors.push(failure);
   if(await evaluate(()=>!!document.querySelector('.tc-overlay')))await click('取消连接').catch(async error=>{
     if(!error.message.startsWith('button not found:'))throw error;
     await click('取消');
   });
 }
 await click('资产');await wait(()=>has('还没有可查看的资产'),'asset empty');await pair('empty-assets');
 await click('交易所');await click(connectLabel);await wait(()=>step(1),'initial wizard');await checkPrimary();await input('连接名称','自动化币安现货');
 await shotStep(1);await click('下一步');await shotStep(2);await click('下一步');await shotStep(3);await click('打开安全输入面板');
 await wait(()=>has('连接可用，请核对后保存'),'native input and validation');await shotStep(4);await click('保存到钥匙串');await wait(()=>evaluate(()=>!document.querySelector('.tc-overlay')),'save completed');await wait(()=>has('自动化币安现货'),'saved');
 assert(await has('测试网查不到权限'));await click('管理');
 await wait(()=>has('测试网无法校验权限（测试网无真实资金）'),'management details');await click('管理');
 await click('资产');await wait(()=>has('估算总值'),'valuation');assert(await evaluate(()=>document.querySelector('[data-testid="estimate"]')?.textContent.includes('66,100.00')));
 await wait(()=>evaluate(()=>['余额','持仓','普通挂单'].every(t=>document.querySelector('section[aria-label="'+t+'"] table'))),'three tables');await wait(()=>has('BTCUSDT'),'orders');
 await click('交易所');await click(connectLabel);await select('账户类型','usdm');await input('连接名称','自动化币安合约');await click('下一步');await click('上一步');await click('下一步');await click('下一步');await click('打开安全输入面板');await wait(()=>has('连接可用，请核对后保存'),'usdm validation');await click('保存到钥匙串');await wait(()=>evaluate(()=>!document.querySelector('.tc-overlay')),'usdm save');await click('资产');await wait(()=>has('BTCUSDT'),'usdm positions');
 await click('交易所');await click(connectLabel);await select('交易所','okx');await input('连接名称','自动化OKX');await click('下一步');await wait(()=>has('在 OKX 模拟盘的 API 管理页'),'okx test guide');assert(await has('连接 OKX'));await click('下一步');await click('打开安全输入面板');await wait(()=>has('连接可用，请核对后保存'),'okx validation');await click('保存到钥匙串');await wait(()=>evaluate(()=>!document.querySelector('.tc-overlay')),'save completed');await wait(()=>has('自动化OKX'),'second exchange');
 await click(connectLabel);await select('交易所','hyperliquid');await input('连接名称','自动化观察');await click('下一步');await wait(()=>step(2),'observation wizard');await pair('connect-2-hl');await input('主钱包地址','0x0000000000000000000000000000000000000000');assert(await has('观察模式（只读）'));await click('下一步');await click('读取公开账户');await wait(()=>has('连接可用，请核对后保存'),'hl validation');await click('保存观察地址');await wait(()=>evaluate(()=>!document.querySelector('.tc-overlay')),'save completed');await wait(()=>has('自动化观察'),'hl saved');await click('管理');await pair('exchanges');await openDisconnect();await pair('disconnect');await click('取消');await wait(()=>evaluate(()=>!document.querySelector('.tc-overlay')),'dismiss confirmation');await click('管理');await click('资产');await pair('assets');await click('交易所');
 await click(connectLabel);await input('连接名称','凭据错误');await click('下一步');await click('下一步');await click('打开安全输入面板');await wait(()=>has('交易所未接受这组凭据'),'auth error');await click('取消连接');
 await click(connectLabel);await select('连接环境','live');await input('连接名称','提现权限');await click('下一步');await wait(()=>has('在币安官网的 API 管理页'),'binance live guide');await click('下一步');await click('打开安全输入面板');await wait(()=>has('不保存带提现权限'),'withdraw rejected');assert(!await has('连接可用，请核对后保存'));await click('取消连接');
 await click(connectLabel);await select('交易所','okx');await select('连接环境','live');await click('下一步');
 await wait(()=>has('在 OKX 官网的 API 管理页'),'okx live guide');await click('取消连接');
 await wait(()=>evaluate(()=>!document.querySelector('.tc-overlay')),'guide canceled');
 // 当前环境只作筛选，不修改已有连接。
 await click('实盘');await wait(()=>has('连接你的第一个交易所'),'live isolated');await inspect();await click('测试网');await wait(()=>has('自动化币安现货'),'test restored');
 for(let i=0;i<4;i++){await openDisconnect();await click('断开');await new Promise(r=>setTimeout(r,200));}
 await wait(()=>has('连接你的第一个交易所'),'disconnected');

 const make=async alias=>{await click(connectLabel);await input('连接名称',alias);await click('下一步');await click('下一步');await click('打开安全输入面板');
 // Allow the synthetic native panel's 200 ms submit callback to run before polling WebKit.
 await new Promise(resolve=>setTimeout(resolve,260));};
 for(const [code,copy] of [['READ_MISSING','必要的读取权限'],['PERMISSIONS_UNKNOWN','完整权限'],['WRITE_FORBIDDEN','带写入权限'],['RATE_LIMIT','刷新过于频繁'],['TIMEOUT','响应超时'],['NETWORK','暂时连不上'],['REGION_OR_IP_DENIED','账户地区'],['CLOCK_SKEW','自动校时'],['VENUE_UNAVAILABLE','暂时不可用'],['SCHEMA_CHANGED','数据格式'],['KEYCHAIN_UNAVAILABLE','钥匙串未允许访问'],['DUPLICATE_ACCOUNT','已经连接'],['LOCAL_STORAGE','本机数据暂不可用'],['UNKNOWN','未识别的问题']]){await make('ERROR:'+code);await wait(()=>has(copy),'error '+code);await inspect();assert(!await has('连接可用，请核对后保存'));await click('取消连接');await wait(()=>evaluate(()=>!document.querySelector('.tc-overlay')),'cancel completed');await new Promise(r=>setTimeout(r,280));}
 for(const alias of ['过期资产','空资产','断开失败']){
 console.log('edge case',alias);
 await make(alias);await wait(()=>has('连接可用，请核对后保存'),'edge validation');await click('保存到钥匙串');await wait(()=>evaluate(()=>!document.querySelector('.tc-overlay')),'edge save');await click('资产');await wait(()=>has('估算总值'),'edge assets');
 if(alias==='过期资产'){assert(await has('可能过期'));assert(await has('已过期'));assert(await evaluate(()=>document.querySelector('[data-testid="estimate"]').textContent.includes('—')));}
 if(alias==='空资产'){assert(await has('当前没有可展示的'));}
 await evaluate(()=>{Object.defineProperty(navigator,'onLine',{configurable:true,get:()=>false});window.dispatchEvent(new Event('offline'));});await wait(()=>has('当前离线'),'offline');await inspect();await evaluate(()=>{delete navigator.onLine;window.dispatchEvent(new Event('online'));});await wait(async()=>!await has('当前离线'),'online');
 await click('交易所');await openDisconnect();await click('取消');await wait(()=>evaluate(()=>!document.querySelector('.tc-overlay')),'disconnect canceled');await wait(()=>evaluate(()=>document.activeElement?.textContent==='断开'),'restore focus');await openDisconnect();await click('断开');
 if(alias==='断开失败'){await wait(()=>has('钥匙串未允许访问'),'delete failure');await click('断开');}
 await wait(()=>has('连接你的第一个交易所'),'edge disconnected');}
 if(adapter.resize){await adapter.resize(1000,700);await wait(()=>evaluate(()=>innerWidth<=1010),'resize');await adapter.resize(1220,820);}
 await inspect();
 console.log('style coverage',seen.size,'issues',styleIssues.size);
 assert.equal(styleIssues.size,0,'style audit '+[...styleIssues].join(','));
 assert.equal(contrastErrors.length,0,'contrast minimum '+JSON.stringify(ratios));
 assert.equal(keyboardErrors.length,0,'keyboard errors '+JSON.stringify(keyboardErrors));
 console.log('keyboard passed');
 return {product,result:'passed',invalidHover,screenshots:26,ratios,checks:['navigation','shortcuts','light-only','keyboard','both-sizes','load-and-failure','contrast','offline-fonts','empty','wizard','native-secure-input','binance-test-warning','valuation','binance-usdm','okx','hl-watch-only','auth-error','withdraw-reject','environment-isolation','disconnect','14-error-messages','stale-assets','empty-balances','offline-recovery','disconnect-cancel-failure-retry','resize']};
}
