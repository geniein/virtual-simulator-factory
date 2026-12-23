// Three specs share the same physical devices. Force a failed second bolt and repeat it.
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {Line} from './line.js'
import {boot} from './station.js'
import {launchDevice} from '../equipment.js'
import {Mes} from '../mes.js'
import {Faults} from '../faults.js'
import {overview} from '../scada.js'
import {lineExample} from '../flow-model.js'
import {recipes} from '../recipes.js'

const pipe=!process.argv.includes('--tcp')
const line=new Line(p=>boot(p,pipe),c=>launchDevice(c,pipe))
const graph=lineExample(true)
for(const n of graph.nodes)n.program.source=n.program.source.replace('T#2s','T#50ms')
try{
  await line.deploy(graph,1)
  const mes=await new Mes(line).init(),faults=await new Faults(line).init()
  const [entry,station]=line.units.values()
  const id=await mes.command({action:'plan',model:'MIX',entry:entry.id,target:3,seconds:.25,
    sequence:['흰색 / 기본형','고급형','청색 / 전기차']})
  await mes.command({action:'start',id})
  const target='tightening:'+station.id
  let injected=false,recovered=false
  for(let i=0;i<180&&line.completed<3;i++){
    await line.tick()
    await delay(45)
    const tool=station.devices[0],r=tool.result
    if(station.car&&r?.vin===station.car&&!tool.waiting){
      const v=overview(line,{}).stations[station.id].vehicle
      assert.equal(v.recipe.torque,r.target)
      if(r.step<r.count||!r.ok)assert.equal(station.link.image.I[3],0)
      if(!injected&&r.step===1&&r.ok){
        injected=true
        await faults.command({action:'inject',version:1,target,code:'HIGH'})
        continue
      }
      if(injected&&!recovered){
        assert.equal(r.step,2)
        assert.equal(r.code,'HIGH')
        assert.equal(faults.active.get(target).code,'HIGH')
        await faults.command({action:'recover',version:1,target})
        recovered=true
        continue
      }
    }
    for(const u of line.units.values())for(const d of u.devices){
      if(u.car&&d.result?.vin===u.car&&!d.result.ok&&!d.waiting)
        line.command({type:'retry',id:u.id,kind:d.config.kind,version:1})
    }
    for(const item of line.waitingSignOff())await mes.command({action:'sign-off',...item})
  }
  assert.ok(injected&&recovered)
  assert.equal(line.completed,3)
  const {vehicles}=mes.view(id)
  for(const [i,car] of vehicles.entries()){
    const expected=recipes[i]
    const [,bolts,vision]=car.path
    assert.deepEqual(car.recipe,expected)
    const hits=bolts.attempts.filter(a=>a.ok)
    assert.deepEqual(hits.map(a=>a.step),Array.from({length:expected.count},(_,i)=>i+1))
    assert.ok(hits.every(a=>a.target===expected.torque&&Math.abs(a.torque-a.target)<=5))
    assert.equal(vision.results[0].vision,expected.vision)
    assert.ok(vision.results[0].score>=expected.threshold)
    console.log(car.spec,hits.length,'OK',expected.torque,'Nm',vision.results[0].vision)
  }
  const attempts=vehicles[0].path[1].attempts
  const failed=attempts.findIndex(r=>r.code==='HIGH')
  assert.ok(failed>=0)
  assert.equal(attempts[failed+1].step,2)
  console.log('PASS · mixed models, 18 accepted tightenings, NG retry and 3 SIGN OFF',pipe?'pipe':'TCP')
}finally{line.close()}
