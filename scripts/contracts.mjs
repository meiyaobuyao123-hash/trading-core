import {build} from 'esbuild';import {mkdir} from 'node:fs/promises';import {spawnSync} from 'node:child_process';
await mkdir('.build/contracts',{recursive:true});
await build({entryPoints:['packages/core/test/contracts.ts'],outfile:'.build/contracts/run.mjs',bundle:true,platform:'node',format:'esm',target:'node24'});
const result=spawnSync(process.execPath,['.build/contracts/run.mjs'],{stdio:'inherit'});process.exitCode=result.status??1;
