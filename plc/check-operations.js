import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {Line} from './line.js'
import {boot} from './station.js'
import {launchDevice} from '../equipment.js'
import {Mes} from '../mes.js'
import {equipmentView} from './operations.js'
import {production} from '../production.js'
import {lineExample,validateFlow} from '../flow-model.js'
import {cycleChange} from '../recipes.js'

const pipe=!process.argv.includes('--tcp')
const line=new Line(p=>boot(p,pipe),c=>launchDevice(c,pipe))
try{
  const g=lineExample(true)
  for(const n of g.nodes)Object.assign(n,cycleChange(n,150))
  g.nodes[1].devices[0].recipe={torque:54,count:3}
  g.nodes[2].devices[0].recipe={vision:'OPTION',threshold:98}
  await line.deploy(validateFlow(g),1)
  const mes=await new Mes(line).init()
  const [entry,tool,camera]=line.units.values()
  const op=(operation,u,kind,value)=>mes.command({action:'equipment',operation,station:u?.id,kind,value,version:1,
    pid:equipmentView(line).stations.find(s=>s.id===u?.id)?.apps.find(a=>a.kind===kind)?.pid})
  const first=tool.devices[0].pid
  await op('stop',tool,'tightening')
  assert.ok(line.blocked(tool))
  assert.equal(line.blocked(camera),'')
  await op('start',tool,'tightening')
  assert.notEqual(tool.devices[0].pid,first)
  const p=entry.pid
  await op('restart',entry,'plc')
  assert.notEqual(entry.pid,p)
  await op('stop',camera,'plc')
  assert.ok(line.blocked(camera))
  await op('start',camera,'plc')
  await op('restart',camera,'vision')
  await op('guard',entry,null,true)
  const id=await mes.command({action:'plan',entry:entry.id,model:'SUV',target:1,seconds:1})
  await mes.command({action:'start',id})
  await line.tick()
  assert.equal(mes.jobs.size,0)
  await op('guard',entry,null,false)
  await line.tick()
  const vin=entry.car
  assert.ok(vin)
  await op('emergency')
  await assert.rejects(line.control('start'))
  await op('release')
  assert.ok(!line.running)
  assert.equal(entry.car,vin)
  await line.control('start')
  for(let i=0;i<160&&!line.completed;i++){
    await line.tick()
    await delay(35)
    for(const u of line.units.values())if(line.failed(u))
      line.command({type:'retry',id:u.id,kind:u.devices[0].config.kind,version:1})
    for(const item of line.waitingSignOff())await mes.command({action:'sign-off',...item})
  }
  const car=mes.view(id).vehicles[0]
  assert.ok(car.done)
  const hits=car.path[1].attempts.filter(a=>a.ok)
  assert.deepEqual(hits.map(a=>a.step),[1,2,3])
  assert.ok(hits.every(a=>a.target===54))
  const image=car.path[2].results[0]
  assert.equal(image.vision,'OPTION')
  assert.ok(image.score>=98&&image.threshold===98)
  assert.ok(production(mes).cycles.every(c=>c.average>=150&&c.planned===150))
  console.log('PASS · app control, interlocks, 54 Nm × 3, OPTION ≥98, 150 ms cycle, SIGN OFF',pipe?'pipe':'TCP')
}finally{line.close()}
