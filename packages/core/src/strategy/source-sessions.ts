import type {Book} from './book.js'
import {groups,type Group,namesFor} from '../registry.js'
import {ensure} from '../market/metrics.js'

export class SourceSessions{
 constructor(private book:Book){
  book.db.exec('CREATE TABLE IF NOT EXISTS data_sessions(id TEXT PRIMARY KEY, known TEXT);CREATE TABLE IF NOT EXISTS data_cards(id INTEGER PRIMARY KEY, session TEXT, source TEXT, online INTEGER, done INTEGER DEFAULT 0, UNIQUE(session,source))')
 }
 private valid(session:string){
  ensure(typeof session==='string'&&/^[a-zA-Z0-9_.:-]{1,160}$/.test(session),'缺少会话编号')
 }
 update(session:string,connected:Group[]){
  this.valid(session)
  const active=groups.filter(k=>connected.includes(k)),next=JSON.stringify(active)
  const before=this.book.db.prepare('SELECT known FROM data_sessions WHERE id=?').get(session)?.known
  if(next===before)return []
  this.book.db.prepare('INSERT OR REPLACE INTO data_sessions VALUES(?,?)').run(session,next)
  if(!before)return []
  const old=JSON.parse(String(before))
  return groups.filter(k=>old.includes(k)!==active.includes(k)).map(k=>({source:k,connected:active.includes(k)}))
 }
 request(session:string,source:Group){
  this.valid(session)
  ensure(groups.includes(source),'未知数据源')
  return this.book.db.prepare('INSERT OR IGNORE INTO data_cards(session,source) VALUES(?,?)').run(session,source).changes===1
 }
 pending(){
   return this.book.db.prepare('SELECT data_cards.id,source,known,online FROM data_cards LEFT JOIN data_sessions ON session=data_sessions.id WHERE done=0 ORDER BY data_cards.id DESC LIMIT 8').all().map(r=>({id:r.id,source:r.source,connected:r.online!=null?r.online===1:JSON.parse(String(r.known??'[]')).includes(r.source),name:namesFor[r.source as Group]}))
 }
 status(source:Group,connected:boolean){
   this.book.db.prepare('UPDATE data_cards SET online=? WHERE source=? AND done=0').run(connected?1:0,source)
 }
 finish(id:number){
   ensure(Number.isSafeInteger(id),'无效卡片')
   this.book.db.prepare('UPDATE data_cards SET done=1 WHERE id=?').run(id)
 }
}
