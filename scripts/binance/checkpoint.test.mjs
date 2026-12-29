import {checkpoint,groups,spread} from './checkpoint.mjs'
import {test} from 'node:test'
import a from 'node:assert/strict'
import {mkdtempSync} from 'node:fs'
test('断点只跳过已提交项目，按来源和项目分别恢复',()=>{
 const base=mkdtempSync('.build/checkpoint-')
 checkpoint(base).save('spot:BTCUSDT:bars',{count:20})
 const again=checkpoint(base)
 a.equal(again.read('spot:BTCUSDT:bars').value.count,20)
 a.equal(again.read('spot:ETHUSDT:bars'),null);a.equal(again.read('usdm:BTCUSDT:bars'),null)
 a.deepEqual(groups(['A','B'],[{baseAsset:'B'},{baseAsset:'C'},{baseAsset:'C'}]),{bundled:2,total:2,missing:['A'],extra:['C']})
 a.ok(spread(100,100.5,101).pass);a.ok(!spread(100,100.51,101).pass);a.ok(spread(100,99,101).pass)
 a.throws(()=>spread(100,101,99))
})
