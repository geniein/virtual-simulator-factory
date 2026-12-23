import test from 'node:test'
import assert from 'node:assert/strict'
import {lineExample,validateFlow} from './flow-model.js'
import {insert} from './editor-model.js'
import {cycleChange,timerMs} from './recipes.js'
import {Line} from './plc/line.js'
import {Mes} from './mes.js'
import {equipmentView} from './plc/operations.js'
import {cycleReport} from './production.js'

function cpu(){
  const link={image:{online:true},write(mask,bits,done){
    const I=Array.from({length:10},(_,i)=>Number(bits>>BigInt(i)&1n))
    done(link.image={online:true,I,Q:[0,0,0,0,I[0]&&I[5]&&I[6]]})
  }}
  return {link,close(){link.image={online:false}}}
}

test('timer and equipment settings survive import, references are remapped and cycles rejected',()=>{
  const g=lineExample(true)
  const [a,b,c]=g.nodes
  b.permitFrom=a.id
  b.devices[0].recipe={torque:45,count:2}
  c.devices[0].recipe={vision:'HV',threshold:98}
  Object.assign(a,cycleChange(a,1250))
  const {nodes}=insert({nodes:[],edges:[]},validateFlow(g),{x:0,y:0}).graph
  assert.equal(timerMs(nodes[0].program),1250)
  assert.equal(nodes[1].permitFrom,nodes[0].id)
  assert.deepEqual(nodes[2].devices[0].recipe,c.devices[0].recipe)
  a.permitFrom=b.id
  assert.throws(()=>validateFlow(g),/순환/)
  delete a.permitFrom
  b.devices[0].recipe.count=0
  assert.throws(()=>validateFlow(g),/수량/)
  b.devices[0].recipe.count=4
  c.devices[0].recipe.threshold=101
  assert.throws(()=>validateFlow(g),/비전/)
})

test('linked permits drop I6, independent downstream can ship; E-stop release never restarts',async()=>{
  const g=lineExample()
  g.nodes[1].permitFrom=g.nodes[0].id
  const line=new Line(cpu)
  await line.deploy(g,1)
  const mes=await new Mes(line).init()
  const [a,b,c]=line.units.values()
  const op=(operation,value)=>mes.command({action:'equipment',operation,version:1,station:a.id,value})
  b.car='HOLD'
  c.car='FREE'
  await op('guard',true)
  await line.tick()
  assert.equal(b.link.image.I[6],0)
  assert.match(equipmentView(line).stations[1].reason,/안전문/)
  assert.equal(c.link.image.I[6],1)
  await line.signOff({version:1,station:c.id,vin:c.car})
  await op('permit',false)
  await op('guard',false)
  await line.tick()
  assert.equal(b.car,'HOLD')
  await op('permit',true)
  await line.tick()
  assert.equal(c.car,'HOLD')
  await op('emergency')
  await assert.rejects(line.control('start'))
  await op('release')
  assert.equal(line.running,false)
  await line.control('start')
  await line.tick()
  assert.equal(line.waitingSignOff()[0].vin,'HOLD')
})

test('minimum dwell resets on stop, cannot override PLC output; report excludes manual signoff as bottleneck',async()=>{
  const g=lineExample()
  const a=g.nodes[0]
  a.program={format:'xml',source:'<stub/>'}
  Object.assign(a,cycleChange(a,1000))
  let now=0
  const line=new Line(cpu)
  line.clock=()=>now
  await line.deploy(validateFlow(g),1)
  const [first,second,end]=line.units.values()
  first.car='VIN'
  await line.tick()
  now=500
  await line.control('stop')
  now=2000
  await line.control('start')
  await line.tick()
  now+=999
  await line.tick()
  assert.equal(first.car,'VIN')
  now++
  await line.tick()
  assert.equal(second.car,'VIN')
  const rows=cycleReport(line.units,[{path:[{id:first.id,at:0,left:2000},{id:end.id,at:2000,left:10000}]}])
  assert.equal(rows[0].planned,1000)
  assert.equal(rows[0].average,2000)
  assert.ok(rows[0].bottleneck&&!rows[2].bottleneck)
})
