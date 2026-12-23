import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {Line} from './line.js'
import {boot} from './station.js'
import {launchDevice} from '../equipment.js'
import {Mes} from '../mes.js'
import {lineExample,validateFlow} from '../flow-model.js'

const pipe=!process.argv.includes('--tcp')
const line=new Line(p=>boot(p,pipe),c=>launchDevice(c,pipe))
const g=lineExample()
const kinds=['barcode','tightening','vision']
for(const [i,n] of g.nodes.entries()){
  n.program.source=n.program.source.replace('T#2s','T#60ms')
  n.devices=[{kind:kinds[i],port:0,trigger:'auto'}]
}
const devices=()=>[...line.units.values()].flatMap(u=>u.devices)
const wait=async predicate=>{
  for(let n=0;n<150;n++){
    if(predicate())return
    await delay(20)
  }
  throw Error('equipment timeout')
}
try{
  await line.deploy(validateFlow(g),1)
  const initial=devices()
  assert.equal(new Set(initial.map(d=>d.pid)).size,3)
  if(!pipe)assert.equal(new Set(initial.map(d=>d.port)).size,3)
  const more=structuredClone(g)
  more.nodes[0].devices.push({kind:'vision',port:0,trigger:'auto'})
  assert.equal(await line.deploy(more,2,async()=>false),false)
  assert.deepEqual(devices(),initial)
  await line.deploy(more,2)
  assert.equal(devices().length,4)
  const extra=devices()[1]
  await line.deploy(g,3)
  assert.equal(extra.online,false)
  assert.deepEqual(devices(),initial)
  const entry=g.nodes[0].id
  assert.throws(()=>line.command({id:entry,type:'input',index:2,value:true,version:3}))
  process.kill(initial[0].pid)
  await wait(()=>!initial[0].online)
  assert.equal(initial[1].online,true)
  assert.throws(()=>line.command({id:entry,type:'feed',version:3}))
  line.command({id:entry,type:'retry',kind:'barcode',version:3})
  await wait(()=>!line.busy)
  assert.notEqual(initial[0].pid,devices()[0].pid)
  const mes=await new Mes(line).init()
  const id=await mes.command({action:'plan',entry,model:'VSF',target:2,seconds:0.25})
  await mes.command({id,action:'start'})
  for(let i=0;i<100&&line.completed<2;i++){
    await line.tick()
    for(const item of line.waitingSignOff())await line.signOff(item)
    for(const [id,u] of line.units)for(const d of u.devices){
      if(d.result?.vin===u.car&&!d.result.ok&&!d.waiting)line.command({id,type:'retry',kind:d.config.kind,version:3})
    }
    await delay(50)
  }
  assert.equal(line.completed,2)
  for(const vehicle of mes.view(id).vehicles){
    const results=vehicle.path.map(p=>p.results[0])
    assert.deepEqual(results.map(r=>r.kind),kinds)
    assert.ok(results.every(r=>r.ok&&r.vin===vehicle.id))
    assert.ok(results[1].torque>=20&&results[1].angle>=90&&results[2].score>=90)
  }
  const current=devices()
  await line.deploy({nodes:[],edges:[]},4)
  assert.ok(current.every(d=>!d.online))
  console.log('MES, 3 CPUs, barcode, Open Protocol, vision · 2 VINs · rollback, restart and teardown OK',pipe?'pipe':'TCP')
}finally{line.close()}
