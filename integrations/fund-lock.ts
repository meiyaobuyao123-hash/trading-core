import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import {lstatSync,realpathSync,existsSync,openSync,closeSync,constants} from 'node:fs'
import {setTimeout as sleep} from 'node:timers/promises'
import {ensure} from '../packages/core/src/market/metrics.js'
// Both native pipes take this OS file lock, released automatically on crash.
// It contains no payload. Never hold a lock while waiting for a person.
export async function fundLock<T>(root:string,fn:()=>Promise<T>):Promise<T>{
 ensure(realpathSync(root)===root)
 const file=join(root,'trading','fund-refresh.lock')
 ensure(realpathSync(join(root,'trading'))===join(root,'trading'))
 try{closeSync(openSync(file,constants.O_CREAT|constants.O_WRONLY|constants.O_EXCL|constants.O_NOFOLLOW,0o600))}
 catch(e:any){if(e.code!=='EEXIST')throw e}
 for(const f of [file,file+'-wal',file+'-journal',file+'-shm'])if(existsSync(f)){
  const s=lstatSync(f)
  ensure(s.isFile()&&s.uid===process.getuid!()&&s.nlink===1&&!(s.mode&0o077))
 }
 const lock=new DatabaseSync(file)
 try{
  lock.exec('PRAGMA busy_timeout=0;PRAGMA trusted_schema=OFF')
  for(let i=0;;i++)try{lock.exec('BEGIN IMMEDIATE');break}catch(e:any){
   if(e.errcode!==5||i>=160)throw Error('基金授权正在核对，请稍后再试')
   await sleep(75)
  }
  return await fn()
 }finally{lock.close()}
}
