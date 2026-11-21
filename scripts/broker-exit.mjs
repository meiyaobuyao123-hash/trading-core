import fs from 'node:fs';import path from 'node:path';import {BrokerClient} from '../dist/client.js';
const dir=path.resolve('.build/broker-exit');fs.mkdirSync(dir,{recursive:true});const pidfile=path.join(dir,'child.pid'),entry=path.join(dir,'broker.mjs');fs.rmSync(pidfile,{force:true});
fs.writeFileSync(entry,`import{spawn}from'node:child_process';import fs from'node:fs';const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});fs.writeFileSync(${JSON.stringify(pidfile)},String(child.pid));setTimeout(()=>process.exit(1),100);`);
const client=new BrokerClient(process.execPath,entry,dir,'com.wenruiwei.tradingagent.claude','unused');
await new Promise(r=>setTimeout(r,500));const pid=Number(fs.readFileSync(pidfile,'utf8'));await client.stop();await new Promise(r=>setTimeout(r,200));let alive=true;try{process.kill(pid,0);}catch{alive=false;}if(alive)throw new Error('orphan remains');
try{await client.view();throw new Error('crashed broker accepted request');}catch(e){if(!e.message.includes('已停止'))throw e;}
console.log(JSON.stringify({crashedBrokerDescendantsCleaned:true,closedPipeRejected:true}));
