import {DatabaseSync} from 'node:sqlite'
import {realpathSync,lstatSync,existsSync,openSync,closeSync,fsyncSync,writeFileSync,fstatSync,readFileSync,constants,mkdirSync} from 'node:fs'
import {resolve} from 'node:path'
import {ensure} from '../market/metrics.js'
import {type Order,type Grant,type Group,ceilings,validateGrant} from './types.js'
export class Ledger{
 readonly db:DatabaseSync
 private readonly directory:string
 private known?:Set<string>
 private withRefs<T>(fn:(fd:number)=>T){
  const fd=openSync(resolve(this.directory,'submitted-cloids'),constants.O_APPEND|constants.O_CREAT|constants.O_RDWR|constants.O_NOFOLLOW,0o600)
  try{
   const s=fstatSync(fd)
   ensure(s.isFile()&&s.nlink===1&&s.uid===process.getuid?.()&&!(s.mode&0o077),'委托索引权限异常')
   return fn(fd)
  }finally{closeSync(fd)}
 }
 trackRef(g:Grant,cloid:string,save=false){
  ensure(/^0x[0-9a-f]{32}$/.test(cloid))
  const ref=[g.environment,g.account,g.market,g.symbol,cloid].join('/')
  this.known??=this.directory===':memory:'?new Set():this.withRefs(fd=>new Set(readFileSync(fd,'utf8').split('\n')))
  if(!this.known.has(ref)&&save){
   if(this.directory!==':memory:')this.withRefs(fd=>{writeFileSync(fd,ref+'\n');fsyncSync(fd)})
   this.known.add(ref)
  }
  return this.known.has(ref)
 }
 constructor(dir:string){
  this.directory=dir
  let file=':memory:'
  if(dir!==':memory:'){
   if(!existsSync(dir))mkdirSync(dir,{mode:0o700})
   const info=lstatSync(dir)
   ensure(realpathSync(dir)===resolve(dir)&&info.isDirectory()&&info.uid===process.getuid?.()&&!(info.mode&0o077),'交易目录不安全')
   file=resolve(dir,'trade.db')
   if(!existsSync(file))closeSync(openSync(file,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600))
   const s=lstatSync(file)
   ensure(s.isFile()&&s.nlink===1&&s.uid===process.getuid?.()&&(s.mode&0o777)===0o600,'交易账本权限异常')
  }
  this.db=new DatabaseSync(file)
  try{
   this.db.exec(`PRAGMA locking_mode=EXCLUSIVE; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF;
   BEGIN EXCLUSIVE;
   CREATE TABLE IF NOT EXISTS grants(id TEXT PRIMARY KEY, body TEXT NOT NULL, stopped INTEGER DEFAULT 0);
   CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY, strategy TEXT, stamp INTEGER, body TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS byStrategy ON orders(strategy,stamp);
   CREATE TABLE IF NOT EXISTS fills(id TEXT, cumulative TEXT, qty TEXT, cost TEXT, fee TEXT, at INTEGER, PRIMARY KEY(id,cumulative));
   CREATE TABLE IF NOT EXISTS daily(day TEXT, bucket TEXT, loss TEXT, PRIMARY KEY(day,bucket));
   CREATE TABLE IF NOT EXISTS prefs(id TEXT PRIMARY KEY,body TEXT);
   CREATE TABLE IF NOT EXISTS audit(seq INTEGER PRIMARY KEY,at INTEGER,ref TEXT,event TEXT);
   COMMIT;`)
  }catch(e){this.db.close();throw e}
 }
 transaction<T>(fn:()=>T){
  this.db.exec('BEGIN IMMEDIATE')
  try{const x=fn();this.db.exec('COMMIT');return x}catch(e){this.db.exec('ROLLBACK');throw e}
 }
 event(at:number,ref:string,kind:string){this.db.prepare('INSERT INTO audit(at,ref,event) VALUES(?,?,?)').run(at,ref,kind)}
 grant(g:Grant,now:number){
  validateGrant(g,now)
  this.db.prepare('INSERT INTO grants(id,body) VALUES(?,?)').run(g.strategy,JSON.stringify(g))
 }
 getGrant(id:string){
  const r=this.db.prepare('SELECT * FROM grants WHERE id=?').get(id);ensure(r,'未授权策略')
  return {g:JSON.parse(String(r.body)) as Grant,stopped:!!r.stopped}
 }
 grants(){return this.db.prepare('SELECT body FROM grants').all().map(x=>JSON.parse(String(x.body)) as Grant)}
 ended(id:string){return this.get<boolean>('end/'+id)===true}
 end(id:string,now:number){
  if(this.ended(id))return
  this.transaction(()=>{this.set('end/'+id,true);this.stop(id);this.event(now,id,'ended')})
 }
 active(){return this.grants().filter(g=>!this.ended(g.strategy))}
 stop(id:string){this.db.prepare('UPDATE grants SET stopped=1 WHERE id=?').run(id)}
 limits(k:Group,v:readonly number[]){
  ensure(Object.hasOwn(ceilings,k)&&Array.isArray(v)&&v.length===5&&v.every((n,j)=>Number.isFinite(n)&&n<=ceilings[k][j]&&(ceilings[k][j]?n>0:n===0)&&(j<3||Number.isInteger(n))),'限额无效')
  this.set('limits/'+k,v)
 }
 set(key:string,val:unknown){this.db.prepare('INSERT OR REPLACE INTO prefs VALUES(?,?)').run(key,JSON.stringify(val))}
 get<T>(key:string):T|undefined{const s=this.db.prepare('SELECT body FROM prefs WHERE id=?').get(key);return s?JSON.parse(String(s.body)):undefined}
 write(row:Order){
  this.db.prepare('INSERT INTO orders VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(row.id,row.intent.strategy,row.stamp,JSON.stringify(row))
 }
 find(id:string):Order|undefined{
  const r=this.db.prepare('SELECT body FROM orders WHERE id=?').get(id)
  return r?JSON.parse(String(r.body)):undefined
 }
 rows(id:string):Order[]{return this.db.prepare('SELECT body FROM orders WHERE strategy=? ORDER BY rowid').all(id).map(x=>JSON.parse(String(x.body)))}
 close(){this.db.close()}
}
