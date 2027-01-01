import {DatabaseSync} from 'node:sqlite';
import {existsSync,lstatSync,realpathSync,mkdirSync,openSync,closeSync,constants,readdirSync,unlinkSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {ensure} from '../market/metrics.js';
import type {Fields} from './evidence.js';

export class Book{
  readonly db:DatabaseSync;
  private folder?:string;
  private day='';
  constructor(base:string,revision=9){
    let file=':memory:';
    if(base!==file){
      ensure(resolve(base)===base&&realpathSync(base)===base,'数据目录无效');
      const dir=join(base,'strategy');
      if(!existsSync(dir))mkdirSync(dir,{mode:0o700});
      const st=lstatSync(dir);
      ensure(st.isDirectory()&&st.uid===process.getuid!()&&!(st.mode&0o077),'策略目录权限异常');
      this.folder=dir;
      file=join(dir,'paper.sqlite');
      if(!existsSync(file))closeSync(openSync(file,constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW|constants.O_RDWR,0o600));
      for(const path of [file,file+'-journal',file+'-shm',file+'-wal'])if(existsSync(path)){
        const stat=lstatSync(path);
        ensure(stat.isFile()&&stat.uid===st.uid&&stat.nlink===1&&!(stat.mode&0o077),'拒绝不安全的数据库文件');
      }
    }
    this.db=new DatabaseSync(file,{allowExtension:false});
    try{
      ensure(this.db.prepare('PRAGMA quick_check').get()?.quick_check==='ok','数据库损坏，已停止，需从备份恢复并核对');
      this.db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000');
      const prior=Number(this.db.prepare('PRAGMA user_version').get()!.user_version);
      ensure(prior<=revision,'数据库来自更新的版本，请先恢复备份');
      if(prior&&prior!==revision)this.copy('before-'+prior+'-'+randomUUID());
      this.tx(()=>{
        this.db.exec(`CREATE TABLE IF NOT EXISTS drafts(id TEXT PRIMARY KEY, rev INTEGER NOT NULL, value TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS draft_revisions(id TEXT,rev INTEGER,value TEXT,PRIMARY KEY(id,rev));
          CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY,stamp INTEGER,kind TEXT,id TEXT,detail TEXT);
          CREATE TABLE IF NOT EXISTS confirmations(id TEXT PRIMARY KEY,result TEXT);
          CREATE TABLE IF NOT EXISTS strategies(id TEXT PRIMARY KEY,rev INTEGER,value TEXT);
          CREATE TABLE IF NOT EXISTS migration_v9(name TEXT PRIMARY KEY, stamp INTEGER);
          PRAGMA user_version=${revision};`);
        if(revision>=9 && prior>0 && prior<9)this.upgradeSources();
      });
      this.daily();
    }catch(e){this.db.close();throw e}
  }
  private upgradeSources(){
    // The paired, deterministic QA seed is the evidence. Never classify a user
    // alert by price, threshold, symbol, or account alone.
    const old=this.list('strategies');
    const qa=old.filter(r=>r.session==='qa' && r.fields?.symbol==='ETH' && r.fields.market==='perp');
    const seeds=qa.some(r=>r.id==='watch'&&r.kind==='alert'&&r.fields.value===101&&r.fields.repeat===true)
      &&qa.some(r=>r.id==='grid'&&r.kind==='grid'&&r.fields.amount===2400&&r.fields.grids===4&&r.fields.lower===80&&r.fields.upper===120);
    const has=(name:string)=>!!this.db.prepare("SELECT 1 FROM sqlite_master WHERE name=? AND type='table'").get(name);
    for(const r of old){
      if(!r.fields)continue;
      const item=r.fields;
      item.source??=r.preview?.source??(item.market==='cn_stock'?'同花顺':item.market?.endsWith('_stock')?'富途':'hyperliquid');
      if(seeds && qa.includes(r) && ['watch','grid'].includes(r.id)){
        r.testData=true;r.state='已结束';r.next='测试数据，已停止';r.autoPause=false;
        if(has('inbox'))this.db.prepare('UPDATE inbox SET seen=1 WHERE id=?').run(r.id);
      }
      this.db.prepare('UPDATE strategies SET value=? WHERE id=?').run(JSON.stringify(r),r.id);
    }
    if(seeds&&has('paper_curve')){
      this.db.exec("INSERT OR REPLACE INTO migration_v9 VALUES('unverifiedCurve', (SELECT COALESCE(MAX(stamp),0) FROM paper_curve))");
    }
  }
  private copy(suffix:string){
    if(!this.folder)return;
    const name=join(this.folder,'snapshot-'+suffix+'.sqlite');
    if(existsSync(name)){
      ensure(lstatSync(name).isFile()&&lstatSync(name).size>0,'策略备份异常');return;
    }
    closeSync(openSync(name,constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW|constants.O_RDWR,0o600));
    this.db.prepare('VACUUM INTO ?').run(name);
    ensure(!(lstatSync(name).mode&0o077),'备份权限不安全');
  }
  daily(){
    const day=new Date().toISOString().slice(0,10);
    if(day===this.day||!this.folder)return;
    this.copy(day);
    const names=readdirSync(this.folder).filter(x=>/^snapshot-\d{4}-\d\d-\d\d\.sqlite$/.test(x)).sort();
    for(const old of names.slice(0,-7)){
      const f=join(this.folder,old),st=lstatSync(f);
      if(st.isFile()&&st.uid===process.getuid!()&&st.nlink===1&&!(st.mode&0o077))unlinkSync(f);
    }
    this.day=day;
  }
  tx<T>(f:()=>T){
    this.db.exec('BEGIN IMMEDIATE');
    try{const out=f();this.db.exec('COMMIT');return out}
    catch(e){this.db.exec('ROLLBACK');throw e}
  }
  list(table:'drafts'|'strategies'='drafts'):Fields[]{
    return this.db.prepare('SELECT value FROM '+table+' ORDER BY rowid DESC').all().map(r=>JSON.parse(String(r.value)));
  }
  get(id:string,table:'drafts'|'strategies'='drafts'):Fields{
    const value=this.db.prepare('SELECT value FROM '+table+' WHERE id=?').get(id)?.value;
    ensure(value,'没有找到，请先查看状态');return JSON.parse(String(value));
  }
  save(row:Fields,table:'drafts'|'strategies'='drafts'){
    if(table==='strategies'&&row.state==='已结束'&&row.ended==null)row.ended=Date.now();
    const json=JSON.stringify(row);
    const result=this.db.prepare('INSERT INTO '+table+'(id,rev,value) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET rev=excluded.rev,value=excluded.value WHERE rev=excluded.rev-1').run(row.id,row.rev,json);
    ensure(result.changes===1,'版本已更新，请重新查看');
    if(table==='drafts')this.db.prepare('INSERT INTO draft_revisions VALUES(?,?,?)').run(row.id,row.rev,json);
    this.log(row.id,row.state,'版本 '+row.rev+(row.fields?.source?' · '+row.fields.source:''));
  }
  log(id:string,kind:string,detail:string){
    this.db.prepare('INSERT INTO events(stamp,kind,id,detail) VALUES(?,?,?,?)').run(Date.now(),kind,id,detail);
  }
  close(){this.db.close()}
}
