import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {setTimeout as delay} from 'node:timers/promises'
import {boot} from './station.js'
import {monitor} from './watch.js'

for(const format of ['st','xml']){
  const source=await readFile('plc/examples/Batch.'+format,'utf8')
  const u=await boot({format,source},!process.argv.includes('--tcp'))
  try{
    const line={units:new Map([['p',u]])}
    const write=value=>new Promise(done=>u.link.write(1n,value,done))
    for(const n of [1,2]){
      await write(1n)
      await delay(80)
      const d=await monitor(line,'p')
      assert.equal(d.blocks.find(b=>b.type==='TON').value,30)
      assert.equal(d.blocks.find(b=>b.type==='CTU').value,n)
      assert.equal(d.values.Q1,n===2)
      assert.equal(d.values.I0,true)
      console.log(format,d.blocks)
      await write(0n)
    }
  }finally{u.close()}
}
