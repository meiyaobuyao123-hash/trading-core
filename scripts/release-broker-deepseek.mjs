import {BrokerClient} from '../dist/client.js';import path from 'node:path';import os from 'node:os';import fs from 'node:fs';
const runtime=path.resolve('../deepseek-agent/desktop/target/aarch64-apple-darwin/release/bundle/macos/DeepSeek Trading Agent.app/Contents/Resources/runtime');const pkg=path.join(runtime,'trading/node_modules/@trading-agent/trading-core');
const data=path.join(os.homedir(),'Library/Application Support/com.wenruiwei.tradingagent.deepseek/diagnostics');
const packageVersion=JSON.parse(fs.readFileSync(path.join(pkg,'package.json'),'utf8')).version;
fs.accessSync(path.join(runtime,'node/bin/node'),fs.constants.X_OK);fs.accessSync(path.join(pkg,'dist/exchange-helper'),fs.constants.X_OK);
const client=new BrokerClient(path.join(runtime,'node/bin/node'),path.join(pkg,'dist/broker.mjs'),data,'com.wenruiwei.tradingagent.deepseek',path.join(pkg,'dist/exchange-helper'));
try{const view=await client.view();if(view.connections.length!==0||view.settings.appearance!=='dark')throw new Error('packaged broker state mismatch');console.log(JSON.stringify({packagedBroker:true,settingsPersist:true,version:packageVersion,credentialRead:false}));}finally{await client.stop();}
