import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { readFile, mkdir, copyFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
await mkdir(path.join(root, 'dist'), { recursive: true });
await import('./protocols.mjs');
await copyFile(path.join(root,'.build/readonly/NOTICE.txt'),path.join(root,'dist/NOTICE.txt'));
const common = { bundle: true, format: 'esm', target: 'node24', absWorkingDir: root };
execFileSync(process.execPath, [path.join(root, 'node_modules/typescript/bin/tsc'), '-p', path.join(root, 'tsconfig.build.json')], {stdio:'inherit',cwd:root});
// Declaration-only TypeScript output preserves the JSON import but omits its target.
await copyFile(path.join(root,'packages/core/src/entrances.json'),path.join(root,'dist/types/packages/core/src/entrances.json'));
const platform={}
if(process.env.MA_PERSONAL_BUILD==='1'&&!process.env.MONEYAGENT_SALE){
 const directory=path.join(root,'packages/ui/src/platform')
 for(const file of await (await import('node:fs/promises')).readdir(directory)){
   if(!/^[a-z]+\.(png|ico)$/.test(file))continue
   const type=file.endsWith('.ico')?'x-icon':'png'
   platform[file.split('.')[0]]='data:image/'+type+';base64,'+(await (await import('node:fs/promises')).readFile(path.join(directory,file))).toString('base64')
 }
}
await Promise.all([
  build({...common,minifySyntax:true,entryPoints:['integrations/trade-broker.ts'],outfile:'dist/trade-broker.mjs',platform:'node',
    define:{LOCAL_BINANCE_FIXTURE:'undefined',LIVE_TRADING:JSON.stringify(process.env.MA_PERSONAL_BUILD==='1'&&!process.env.MONEYAGENT_SALE&&process.env.LIVE_TRADING==='1')}}),
  build({...common,entryPoints:['packages/core/src/registry.ts'],outfile:'dist/source-registry.mjs',platform:'node'}),
  build({ ...common, minifySyntax:true, define:{PERSONAL_RUNTIME:'true'},entryPoints:['integrations/data-broker.ts'], outfile:'dist/data-personal.mjs',platform:'node',packages:'external'}),
  build({ ...common, entryPoints: ['integrations/data-broker.ts'], outfile: 'dist/data-broker.mjs', platform: 'node', packages:'external' }),
  build({ ...common, entryPoints: ['integrations/catalog-worker.ts'], outfile:'dist/catalog-worker.mjs', platform:'node' }),
  build({ ...common, entryPoints: ['integrations/public-broker.ts'], outfile: 'dist/public-broker.mjs', platform: 'node' }),
  build({ ...common, entryPoints: ['packages/core/src/index.ts'], outfile: 'dist/core.js', platform: 'node', packages: 'external' }),
  build({ ...common, entryPoints: ['integrations/broker.ts'], outfile: 'dist/broker.mjs', platform: 'node', packages: 'external' }),
  build({ ...common, entryPoints: ['integrations/client.ts'], outfile: 'dist/client.js', platform: 'node' }),
  build({ ...common, define:{MA_PLATFORM_ICONS:JSON.stringify(platform)},entryPoints: ['packages/ui/src/index.tsx'], outfile: 'dist/ui.js', platform: 'browser', external: ['react', 'react-dom', 'react/jsx-runtime'] })
]);
if (process.platform === 'darwin') {
  await mkdir(path.join(root, '.build/clang'), { recursive: true });
  // 个人版沿用已发布的钥匙串访问者，禁止构建时自动生成新身份。
  const hash=async p=>createHash('sha256').update(await readFile(p)).digest('hex');
  const helper=path.join(root,'dist/trade-helper')
  if(process.env.MA_PERSONAL_BUILD==='1'&&!process.env.MONEYAGENT_SALE&&process.env.LIVE_TRADING==='1'){
    const trusted=path.join(root,'.build/pinned/trade-helper')
    if(await hash(path.join(root,'native/trade-helper.swift'))!=='4dda5899ef3743d871e07b2d7f997dbfbec97744fc2766d94fbafc0bc8ebcd12'||await hash(trusted)!=='0b0f63b7ff4781139984bd11257a1dc5172757fc5d29df48a0383cba3d53d2dd')throw Error('交易助手身份未核实')
    const renew=path.join(root,'.build/pinned/renew-helper')
    if(await hash(path.join(root,'native/renew-helper.swift'))!=='980b4ec7afe2ee847bf0e802f661dde287ff1e51062a6431fbfb6d6432bfa037'||await hash(renew)!=='b306ea306b174610fe50665aebf3f1b2c346a8b4120ed8febdc0a077dd84daae')throw Error('轮换助手身份未核实')
    await copyFile(trusted,helper)
    if(await hash(helper)!=='0b0f63b7ff4781139984bd11257a1dc5172757fc5d29df48a0383cba3d53d2dd')throw Error('交易助手复制失败')
  }else await (await import('node:fs/promises')).rm(helper,{force:true})
  const pin=path.join(root,'.build/pinned/provider-helper');
  const dest=path.join(root,'dist/provider-helper');
  const want='1c7a30c0175e336a393681436a7f4bd6696d25a84ceb269ff7adbae61a808691';
  if(await hash(path.join(root,'native/provider-helper.swift'))!=='7674fd8df82ab38bf3216712bfc03795ba203ea1e8e82a49318a7bda89772fdb') throw Error('数据源助手变更需要评审');
  if(await hash(pin)!==want) throw Error('数据源助手未封存或指纹不符');
  await copyFile(pin,dest);
  if(await hash(dest)!==want) throw Error('数据源助手复制失败');
  execFileSync('/usr/bin/xcrun', ['swiftc','-O','-module-cache-path',path.join(root,'.build/clang'),path.join(root,'native/data-helper.swift'),'-o',path.join(root,'dist/data-helper')],{stdio:'inherit'});
  execFileSync('/usr/bin/xcrun', ['swiftc', '-O', '-module-cache-path', path.join(root, '.build/clang'),
    path.join(root, 'native/exchange-helper.swift'), '-o', path.join(root, 'dist/exchange-helper')], { stdio: 'inherit' });
}
const fs = await import('node:fs/promises');
const styles = await Promise.all(['material','style'].map(name=>fs.readFile(path.join(root,'packages/ui/src',name+'.css'),'utf8')));
await fs.writeFile(path.join(root,'dist/style.css'),styles.join('\n'));
