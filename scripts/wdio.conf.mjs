import {fileURLToPath} from 'node:url';
import {testBinary,fixtureBroker,isolatedRun} from './deepseek-run.mjs';

// Re-evaluated in workers. The launcher checks for a new path before spawn,
// and the test binary atomically creates it. Never clear any existing path.
export const config = {
  onPrepare:()=>{isolatedRun(true);},
  runner:'local', specs:[fileURLToPath(new URL('./ui-tauri.spec.mjs',import.meta.url))],
  maxInstances:1, logLevel:'error', framework:'mocha', reporters:['spec'],
  mochaOpts:{timeout:180000},connectionRetryTimeout:30000,connectionRetryCount:0,
  services:[['@wdio/tauri-service',{appBinaryPath:testBinary,driverProvider:'embedded',
    appArgs:['--m1-test-broker='+fixtureBroker,'--m1-test-data='+(process.env.DSH_TEST_APP_RUN??'')],
    captureBackendLogs:false,captureFrontendLogs:false}]],
  capabilities:[{browserName:'tauri','tauri:options':{application:testBinary}}]
};
