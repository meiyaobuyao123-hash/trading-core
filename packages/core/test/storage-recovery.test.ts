import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {it,expect} from 'vitest';
import {FileRepository} from '../src/storage.js';
import {blank} from './fixtures.js';
it('拒绝异常存储，修复后可以继续使用',()=>{
 const dir=fs.mkdtempSync(path.join(process.cwd(),'.build/store-'));
 try{
  const repo=new FileRepository(dir);
  for(const payload of ['{','{}','{"schemaVersion":2,"connections":[]}']){
   fs.writeFileSync(path.join(dir,'connections.json'),payload);
   expect(()=>repo.load()).toThrow();
  }
  repo.save(blank());expect(repo.load()).toEqual(blank());
  fs.writeFileSync(path.join(dir,'cache.json'),'{}');expect(()=>repo.load()).toThrow();
  fs.unlinkSync(path.join(dir,'cache.json'));
  fs.symlinkSync(dir,path.join(dir,'linked'));expect(()=>new FileRepository(path.join(dir,'linked'))).toThrow();
  fs.symlinkSync(path.join(dir,'connections.json'),path.join(dir,'connections.json.tmp'));expect(()=>repo.save(blank())).toThrow();
  const audit=path.join(dir,'audit.log');repo.audit('saved','bad');expect(fs.existsSync(audit)).toBe(false);
  fs.writeFileSync(audit,Buffer.alloc(520000));repo.audit('saved',randomUUID());expect(fs.statSync(audit).size).toBeLessThan(1000);
  fs.unlinkSync(audit);fs.symlinkSync(dir,audit);expect(()=>repo.audit('saved',randomUUID())).toThrow();
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
