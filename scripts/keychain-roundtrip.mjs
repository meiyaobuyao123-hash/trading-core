import {execFileSync} from 'node:child_process';import {randomUUID} from 'node:crypto';import path from 'node:path';import fs from 'node:fs';
const root=process.cwd(),parent=path.dirname(root),results=[];
for(const [name,bundle,helper]of [
 ['claude','com.wenruiwei.tradingagent.claude',path.join(parent,'claude-client/.build/exchange-helper')],
 ['deepseek','com.wenruiwei.tradingagent.deepseek',path.join(parent,'deepseek-agent/desktop/.build/resources/trading/node_modules/@trading-agent/trading-core/dist/exchange-helper')]]){
 const account='binance.test.'+randomUUID(),synthetic={apiKey:'M1_SYNTHETIC_'+randomUUID(),secret:'M1_SYNTHETIC_'+randomUUID()};
 const op=(operation,input)=>JSON.parse(execFileSync(helper,[operation,bundle,account],{input:JSON.stringify(input??{}),encoding:'utf8'}));
 try{if(!op('put',synthetic).ok)throw new Error('synthetic put failed');const read=op('get');if(read.credential?.apiKey!==synthetic.apiKey||read.credential?.secret!==synthetic.secret)throw new Error('synthetic roundtrip failed');results.push({product:name,roundtrip:true});}
 finally{if(!op('delete').ok)throw new Error('synthetic cleanup failed');if(op('get').credential)throw new Error('synthetic item remains');}
}
fs.mkdirSync('test-artifacts',{recursive:true});fs.writeFileSync('test-artifacts/keychain-roundtrip.json',JSON.stringify(results,null,2));console.log(JSON.stringify(results));
