// Inspect package resources without starting the production account process.
// Persistence is exercised with synthetic credentials in the fixture broker.
import {BrokerClient} from '../dist/client.js';
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {desktop,fixtureBroker,isolatedRun} from './deepseek-run.mjs';
const runtime=path.join(desktop,'target/aarch64-apple-darwin/release/bundle/macos/DeepSeek Trading Agent.app/Contents/Resources/runtime');
const pkg=path.join(runtime,'trading/node_modules/@trading-agent/trading-core');
const data=path.join(isolatedRun(),'broker-restart');
fs.mkdirSync(data,{mode:0o700});
fs.mkdirSync(path.join(data,'tmp'),{mode:0o700});
const node=path.join(runtime,'node/bin/node');
fs.accessSync(node,fs.constants.X_OK);
fs.accessSync(path.join(pkg,'dist/exchange-helper'),fs.constants.X_OK);
fs.accessSync(path.join(pkg,'dist/broker.mjs'),fs.constants.R_OK);
for (const first of [true,false]) {
  const client=new BrokerClient(node,fixtureBroker,data,'com.wenruiwei.tradingagent.deepseek','unused');
  try {
    if(first)await client.appearance('dark');
    const view=await client.view();
    assert.equal(view.connections.length,0);
    assert.equal(view.settings.appearance,'dark');
  } finally {await client.stop();}
}
console.log('packagedResources=true fixtureBrokerRestart=true productionBrokerStarted=false');
