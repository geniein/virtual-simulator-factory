import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {Line} from './line.js'
import {boot} from './station.js'
import {launchDevice} from '../equipment.js'
import {Mes} from '../mes.js'
import {Faults} from '../faults.js'
import {overview} from '../scada.js'
import {reworkExample,validateFlow} from '../flow-model.js'


const pipe=!process.argv.includes('--tcp')
const line=new Line(p=>boot(p,pipe),c=>launchDevice(c,pipe))
const graph=validateFlow(reworkExample())
for(const n of graph.nodes)n.program.source=n.program.source.replace('T#2s','T#50ms')
try{
  await line.deploy(graph,1)
  const mes=await new Mes(line).init(),faults=await new Faults(line).init()
  const [entry,station]=line.units.values()
  const id=await mes.command({action:'plan',model:'MIX',entry:entry.id,target:3,seconds:.25,
    sequence:['흰색 / 기본형','고급형','청색 / 전기차']})
  await mes.command({action:'start',id})
  const repair=line.units.get('demo-repair')
  const fault=(u,action)=>faults.command({action,target:'tightening:'+u.id,version:1,code:'HIGH'})
  await fault(station,'inject')
  await fault(repair,'inject')
  let diverted=false,repeated=false,bypass=false,blocked=false
  for(let i=0;i<350&&line.completed<3;i++){
    await line.tick()
    await delay(45)
    const q=mes.quality(),item=q.queue[0]
    if(item&&!diverted){
      assert.equal(overview(line,{}).stations[repair.id].state,'수리 대기')
      assert.equal(repair.devices[0].result??null,null)
      await fault(station,'recover')
      diverted=true
    }
    for(const sign of line.waitingSignOff()){
      if(item&&!repeated)bypass=true
      await mes.command({action:'sign-off',...sign})
    }
    // Random NG on the following VIN can occupy the branch before a clean VIN passes.
    if(item&&line.failed(station)&&!repeated){
      assert.notEqual(station.car,item.vin)
      assert.equal(repair.car,item.vin)
      blocked=true
    }
    if(item?.available&&(bypass||blocked)){
      if(item.round&&!repeated){
        assert.equal(repair.devices[0].result.code,'HIGH')
        await fault(repair,'recover')
        repeated=true
      }
      const cmd={...item,version:1,action:'repair',note:'체결부 교체'}
      await mes.command(cmd)
      await assert.rejects(mes.command(cmd))
    }
    for(const u of line.units.values())if(!u.repair&&!u.reject&&line.failed(u))
      line.command({type:'retry',id:u.id,kind:u.devices[0].config.kind,version:1})
  }
  const first=mes.view(id).vehicles[0]
  assert.ok(diverted&&repeated&&(bypass||blocked))
  assert.equal(first.path[2].repairs.length>=2,true)
  assert.equal(first.path[2].attempts[1].step,1)
  assert.equal(first.path[3].id,'demo-2')
  assert.equal(line.completed,3)
  console.log('PASS · NG diversion,',bypass?'main line bypass':'occupied repair blocked following NG',', failed reinspection, repair, merge, 3 SIGN OFF')
}finally{line.close()}
