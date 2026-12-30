// Test-side path checks. The wrapper owns cleanup, never WDIO or a broker.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const testID = 'com.wenruiwei.tradingagent.deepseek.test';
export const desktop = fileURLToPath(new URL('../../deepseek-agent/desktop/', import.meta.url));
const testTarget = process.env.DSH_UI_SEPARATE_TARGET==='1' ? 'target/ui-review' : 'target';
// Use only an exact, paired test/release name; a display-name change must never launch production.
const readConfig = suffix => JSON.parse(fs.readFileSync(path.join(desktop,'src-tauri','tauri'+suffix+'.conf.json'),'utf8'));
const production=readConfig(''), test=readConfig('.test');
if(!['DeepSeek Trading Agent','MoneyAgent'].includes(production.productName) ||
   test.productName!==production.productName+' Test' || test.identifier!==testID ||
   production.identifier!==testID.slice(0,-5)+'.licensetest')throw Error('测试包名称或标识不匹配');
export const testBinary = path.join(desktop,testTarget,'aarch64-apple-darwin/debug/bundle/macos',test.productName+'.app','Contents/MacOS/deepseek-harness-desktop');
export const releaseRuntime = path.join(desktop,'target/aarch64-apple-darwin/release/bundle/macos',production.productName+'.app','Contents/Resources/runtime');
export const fixtureBroker = path.join(desktop,'.build/m1-fixture/test-broker.mjs');
const root = path.join(os.userInfo().homedir,'Library/Application Support',testID);
function checked(dir) {
  const st = fs.lstatSync(dir);
  if (!st.isDirectory() || st.uid !== process.getuid() || (st.mode & 0o7777)!==0o700 ||
      fs.realpathSync.native(dir)!==dir) throw Error('拒绝不安全的测试目录');
}
export function isolatedRun(app=false, complete=false) {
  const dir = app ? process.env.DSH_TEST_APP_RUN : process.env.DSH_TEST_RUN;
  if (!dir || !/^run-[a-f0-9]{32}$/.test(path.basename(dir)) ||
      path.join(root,path.basename(dir))!==dir) throw Error('请使用独立验收脚本');
  checked(root);
  if (app && !complete) {
    // Only Rust creates the app directory. Reject dangling links as well.
    if (fs.lstatSync(dir,{throwIfNoEntry:false})) throw Error('要求全新目录');
  } else {
    checked(dir);
    if(complete){
      const stamp=path.join(dir,'.test-owner');
      const owner=process.env.DSH_TEST_OWNER;
      if(!/^[a-f0-9]{32}$/.test(owner??'') || !fs.lstatSync(stamp).isFile() ||
          fs.readFileSync(stamp,'utf8')!==owner)throw Error('不是本轮退出后的测试目录');
    }
  }
  return dir;
}
