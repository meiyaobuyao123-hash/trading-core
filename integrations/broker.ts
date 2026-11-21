import { createInterface } from 'node:readline';
import path from 'node:path';
import { FileRepository, NativeCredentials, Adapter, TradingService, respond } from '../packages/core/src/index.js';
const [data, bundle, helper] = process.argv.slice(2);
if (!data || !path.isAbsolute(data) || !helper || !path.isAbsolute(helper)
  || !['com.wenruiwei.tradingagent.claude', 'com.wenruiwei.tradingagent.deepseek'].includes(bundle)) process.exit(2);
const service = new TradingService(new FileRepository(path.join(data, 'trading')), new NativeCredentials(helper, bundle),
  (input, id, secret) => new Adapter(input, id, secret));
let stopping = false;
const stop = async () => { if (stopping) return; stopping = true; await service.stop(); process.exit(0); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);
process.on('uncaughtException', stop); process.on('unhandledRejection', stop);
process.stdin.on('end', stop);
const parent = process.ppid; const watch = setInterval(() => { if (process.ppid !== parent) void stop(); }, 1000); watch.unref();
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on('line', line => {
  if (line.length > 16_384 || stopping) return;
  let request: any; try { request = JSON.parse(line); } catch { return; }
  void respond(service, request).then(response => { if (!stopping) process.stdout.write(JSON.stringify(response) + '\n'); });
});
