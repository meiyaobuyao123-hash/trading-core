// Real strategy process, synthetic draft rows at the chat boundary.
import {createInterface} from 'node:readline'
import {Book} from '../packages/core/src/strategy/book.js'
import {Strategy} from '../packages/core/src/strategy/engine.js'
import {advance} from '../packages/core/src/strategy/program.js'
const book=new Book(':memory:')
const engine=new Strategy(book,async()=>{throw Error('unexpected feed')})
for await(const line of createInterface({input:process.stdin})){
 const {op,fields,kind,id,proposal,tick}=JSON.parse(line)
 if(op==='draft')book.save({id,kind,fields,changed:Date.now(),state:'待确认',rev:1})
 try{
 const result=op==='draft'?engine.tradeDraft(id,1):op==='approve'?await engine.issueTrade(id,1,proposal):advance(tick)
 console.log(JSON.stringify(result))
 }catch(e){console.log(JSON.stringify({driverError:e.message}))}
}
book.db.close()
