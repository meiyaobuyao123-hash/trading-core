import {it,expect} from 'vitest'
import {noticeFor} from '../src/license.js'
const day=86400000
it('短卡按购买时长跳过提醒档位',()=>{
 const s={state:'ACTIVE',activatedAt:1,deadline:7*day+1,offlineUntil:31*day}
 expect(noticeFor(s,day)).toBe('')
 expect(noticeFor(s,day*6+1)).toContain('即将到期')
 expect(noticeFor({...s,activatedAt:1-365*day},day+1)).toContain('剩余 6 天')
})
