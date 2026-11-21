import fs from 'node:fs';import path from 'node:path';import {execFileSync} from 'node:child_process';import {build} from 'esbuild';
const root=process.cwd();fs.mkdirSync('.build',{recursive:true});
const source=fs.readFileSync('native/exchange-helper.swift','utf8');
const test=source.replace('panel.center(); panel.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true)',`panel.center(); panel.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true)
        DispatchQueue.main.asyncAfter(deadline:.now()+0.2){
            precondition(self.fields.count == (self.venue == "okx" ? 3 : 2))
            self.fields["apiKey"]?.stringValue="SYNTHETIC_NOT_A_REAL_KEY"
            self.fields["secret"]?.stringValue="SYNTHETIC_NOT_A_REAL_SECRET"
            self.fields["passphrase"]?.stringValue="SYNTHETIC_PASSPHRASE"
            self.submit()
        }`);
fs.writeFileSync('.build/exchange-helper-test.swift',test);
execFileSync('/usr/bin/xcrun',['swiftc','-module-cache-path',path.resolve('.build/clang'),'.build/exchange-helper-test.swift','-o','.build/test-exchange-helper','-Xlinker','-sectcreate','-Xlinker','__TEXT','-Xlinker','__info_plist','-Xlinker',path.resolve('../claude-client/.build/exchange-info.plist')],{stdio:'inherit'});
await build({entryPoints:['packages/core/test/broker-fixture.ts'],outfile:'.build/test-broker.mjs',bundle:true,platform:'node',format:'esm',target:'node24',packages:'external',plugins:[{name:'helper-location',setup(b){b.onLoad({filter:/broker-fixture\.ts$/},()=>({contents:fs.readFileSync('packages/core/test/broker-fixture.ts','utf8').replace('__TEST_HELPER__',path.join(root,'.build/test-exchange-helper')),loader:'ts'}));}}]});
