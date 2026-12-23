import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {Mes} from '../mes.js'
import {Line} from './line.js'
import {boot} from './station.js'
import {validateFlow,lineExample} from '../flow-model.js'
import {setTimeout as delay} from 'node:timers/promises'

const tcp=process.argv.includes('--tcp')
const line=new Line(program=>boot(program,!tcp))
const graph=validateFlow(lineExample())
const [a,b,c]=graph.nodes.map(n=>n.id)
const unit=id=>line.units.get(id)
const cmd=(id,type,value)=>line.command({id,type,value,version:line.version})
try{
  for(const n of graph.nodes)n.program.source=n.program.source.replace('T#2s','T#30ms')
  graph.nodes[1].program={format:'xml',source:await readFile('plc/examples/Batch.xml','utf8')}
  graph.nodes[1].output=0
  await line.deploy(graph,1)
  assert.equal(new Set([...line.units.values()].map(u=>u.link)).size,3)
  assert.throws(()=>cmd(b,'feed'))
  cmd(a,'feed')
  cmd(b,'enable',false)
  await line.tick()
  await delay(60)
  await line.tick()
  assert.equal(unit(a).car,'CAR-00001')
  assert.equal(unit(a).link.image.I[5],0)
  cmd(b,'enable',true)
  await line.tick()
  assert.equal(unit(b).car,'CAR-00001')
  cmd(a,'feed')
  cmd(c,'enable',false)
  await line.tick()
  await delay(60)
  await line.tick()
  assert.equal(unit(b).link.image.Q[0],1)
  assert.equal(unit(b).car,'CAR-00001')
  assert.equal(unit(a).car,'CAR-00002')
  const first=unit(a).link
  const bad=structuredClone(graph)
  bad.nodes[0].program.source='invalid'
  await assert.rejects(line.deploy(bad,2))
  assert.equal(unit(a).link,first)
  await assert.rejects(line.deploy({nodes:[],edges:[]},2))
  assert.equal(await line.deploy(graph,2,async()=>false),false)
  assert.equal(line.version,1)
  cmd(c,'enable',true)
  for(let i=0;i<12&&line.completed<2;i++){
    await line.tick()
    for(const item of line.waitingSignOff())await line.signOff(item)
    await delay(45)
  }
  assert.equal(line.completed,2)
  graph.nodes[0].program.source=graph.nodes[0].program.source.replace('30ms','90ms')
  const last=unit(c).link
  await line.deploy(graph,2)
  assert.notEqual(first,unit(a).link)
  assert.equal(last,unit(c).link)
  const mes=await new Mes(line).init()
  const id=await mes.command({action:'plan',model:'SUV',entry:a,target:2,seconds:0.25,sequence:['white','blue']})
  await mes.command({action:'start',id})
  await line.tick()
  const firstVin=unit(a).car
  await mes.command({action:'line-stop'})
  await line.tick()
  assert.equal(unit(a).link.image.I[6],0)
  await mes.command({action:'line-reset'})
  assert.equal(unit(a).car,firstVin)
  await mes.command({action:'line-start'})
  for(let i=0;i<45&&mes.view(id).orders[0].status!=='done';i++){
    await line.tick()
    for(const item of line.waitingSignOff())await line.signOff(item)
    await delay(45)
  }
  assert.equal(mes.view(id).orders[0].completed,2)
  assert.ok(mes.view(id).vehicles.every(car=>car.path.length===3))
  assert.deepEqual(mes.view(id).vehicles.map(c=>c.spec),['white','blue'])
  console.log('STOP → RESET → START · VIN preserved')
  console.log('MES → 3 stations → 2 completed, 6 station visits OK')
  await line.deploy({nodes:[],edges:[]},3)
  assert.equal(line.units.size,0)
  console.log('3 Rust CPUs · ST/LD · interlock · 2 vehicles · rollback · redeploy OK',tcp?'TCP':'pipe')
}finally{line.close()}
