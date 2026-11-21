import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
export async function regression(app,page){
 await page.evaluate(()=>window.dispatchEvent(new CustomEvent('trading:navigate',{detail:'agent'})));
 await page.waitForFunction(()=>!document.querySelector('#agent-panel').hidden);
 const count=await page.evaluate(async()=>(await window.desktop.bootstrap()).conversations.length);
 // 让界面选择这个新会话；没有提交prompt或调用SDK。
 await page.click('#new-chat');await page.waitForFunction(async n=>(await window.desktop.bootstrap()).conversations.length>n,count);await page.waitForTimeout(150);const boot=await page.evaluate(()=>window.desktop.bootstrap()),id=boot.conversations[0].id;
 const emit=async(type,text,extra={})=>app.evaluate(({BrowserWindow},event)=>BrowserWindow.getAllWindows()[0].webContents.send('client:event',event),{id:extra.id??randomUUID(),conversationId:id,type,text,...extra});
 const stream=randomUUID();await emit('text','模拟流式',{id:stream});await emit('text','回复',{id:stream});await page.waitForFunction(()=>document.querySelector('#messages').textContent.includes('模拟流式回复'));
 await emit('thinking','模拟思考');await emit('tool-start','仅合成参数',{toolId:'tool-test',toolName:'Read'});await emit('tool-end','合成结果',{toolId:'tool-test',toolName:'Read'});
 await page.waitForFunction(()=>document.querySelector('.tool .badge')?.textContent==='已完成');
 for(const selector of ['#deny-permission','#allow-permission']){await emit('permission','仅测试审批，不执行命令',{toolName:'Write',requestId:randomUUID()});await page.waitForFunction(()=>document.querySelector('#permission-dialog').open);await page.click(selector);await page.waitForFunction(()=>!document.querySelector('#permission-dialog').open);}
 await page.evaluate(()=>window.dispatchEvent(new CustomEvent('trading:navigate',{detail:'exchanges'})));await page.evaluate(()=>window.dispatchEvent(new CustomEvent('trading:navigate',{detail:'agent'})));assert((await page.locator('#messages').innerText()).includes('模拟流式回复'));
 await page.evaluate(()=>window.desktop.stop());await emit('done','模拟完成');
 const noKey=await page.evaluate(id=>window.desktop.send(id,'无密钥拦截验证'),id);assert.equal(noKey.ok,false);assert.match(noKey.error,/未设置 API Key/);
 await page.click('#settings-button');await page.waitForFunction(()=>document.querySelector('#settings-dialog').open);assert(await page.locator('#api-key').isDisabled());await page.click('#close-settings');
 await page.evaluate(()=>window.trading.appearance('dark'));
 return {syntheticStreaming:true,tools:true,approvalAllowAndDeny:true,conversationPreserved:true,stop:true,noKeyBlocked:true,modelSettings:true};
}
