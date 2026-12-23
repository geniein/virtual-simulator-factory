import test from 'node:test'
import assert from 'node:assert/strict'
import {Line} from './plc/line.js'
import {lineExample} from './flow-model.js'
import {Mes} from './mes.js'
import {Faults} from './faults.js'
import {production,cycleReport,oee} from './production.js'

const plan={action:'plan',model:'SUV',entry:'demo-0',target:4,seconds:1}
const start=()=>({close(){},link:{image:{online:true},write(mask,value,done){
  const I=Array.from({length:7},(_,i)=>Number(value>>BigInt(i)&1n))
  done(this.image={I,Q:[0,0,0,0,I[0]&&I[5]&&I[6]],online:true})
}}})
const graph=lineExample()
graph.edges[0].transport={type:'conveyor',capacity:1,length:5,speed:1}
async function setup(db){
  let t=1000
  const line=new Line(start)
  line.running=false
  line.clock=()=>t
  await line.deploy(graph,1)
  const mes=await new Mes(line,db,line.clock).init()
  const faults=await new Faults(line).init()
  return {line,mes,faults,tick:async ms=>{t+=ms;await line.tick()}}
}
test('reset requires STOP and fresh confirmation, clears in-transit and station WIP and allows redeploy',async()=>{
  const {line,mes,faults,tick}=await setup()
  const id=await mes.command(plan)
  await mes.command({action:'start',id})
  await line.control('start')
  await tick(1000);await tick(1000)
  const reset=()=>({action:'simulation-reset',token:mes.view().reset.token})
  await assert.rejects(mes.command(reset()),/STOP/)
  await line.control('stop')
  const stale=reset()
  await mes.command(plan)
  await assert.rejects(mes.command(stale),/변경/)
  const lane=[...line.lanes.values()][0]
  assert.equal(lane.queue.length,1)
  assert.equal(mes.view().reset.vehicles,2)
  const u=line.units.get(plan.entry)
  u.manual=32n
  lane.mode='FAULT'
  faults.plans.set('plc:demo-0',{version:1})
  await mes.command(reset())
  assert.equal(u.manual,0n)
  assert.equal(u.car,null)
  assert.equal(lane.queue.length,0)
  assert.equal(lane.mode,'RUN')
  assert.equal(faults.plans.size,0)
  assert.equal(line.running,false)
  assert.equal(mes.jobs.size,0)
  assert.ok(mes.view(id).vehicles.every(c=>c.removedAt&&!c.done))
  assert.ok(mes.view().orders.every(o=>o.archivedAt&&o.status==='cancelled'&&!o.wip))
  assert.equal(production(mes).issued,0)
  await assert.rejects(mes.command({action:'start',id}))
  await line.deploy(lineExample(),2)
  const next=await mes.command(plan)
  await mes.command({action:'start',id:next})
  await line.control('start')
  await tick(1000)
  assert.equal(production(mes).wip,1)
})
test('reset storage failure retains WIP; successful reset does not resurrect it on restart',async()=>{
  let records=[],broken=true
  const db={async query(sql,args){
    if(sql.includes('jsonb_array_elements')){
      if(broken)throw Error('DB unavailable')
      records=JSON.parse(args[0])
    }else if(args)records=[JSON.parse(args[1])]
    return {rows:records.map(data=>({data:structuredClone(data)}))}
  }}
  const {line,mes,tick}=await setup(db)
  const id=await mes.command(plan)
  await mes.command({action:'start',id})
  await line.control('start')
  await tick(1000)
  await line.control('stop')
  const cmd={action:'simulation-reset',token:mes.resetPreview().token}
  await assert.rejects(mes.command(cmd),/DB unavailable/)
  assert.equal(mes.jobs.size,1)
  assert.equal([...line.lanes.values()][0].queue.length,1)
  broken=false
  await mes.command(cmd)
  const again=await setup(db)
  assert.equal(again.mes.jobs.size,0)
  assert.equal(again.mes.view(id).vehicles.length,1)
  assert.equal(production(again.mes).target,0)
  clearInterval(mes.retry);clearInterval(again.mes.retry)
})
test('rolling 60 minute output, per-VIN NG, target, and RUN time exclude STOP',async()=>{
  const {line,mes,tick}=await setup()
  await line.control('start')
  await tick(3000)
  await line.control('stop')
  await tick(1000)
  const now=mes.clock()
  mes.orders=[{id:'o',model:'SUV',target:5,completed:3,status:'running',cars:[
    {done:now-3600000,inspection:{ng:0}},
    {done:now-300000,inspection:{ng:4}},
    {done:now,path:[{attempts:[{ok:true}]}]},
    {inspection:{ng:0}}
  ]}]
  const d=production(mes)
  assert.deepEqual([d.run,d.elapsed,d.uph,d.completed,d.target,d.issued,d.wip,d.ng,d.inspected],[3000,4000,2,3,5,4,1,1,4])
  assert.deepEqual(d.buckets.slice(-2),[1,1])
})
test('OEE uses virtual time, excludes STOP from performance and caps excess speed',async()=>{
  const {line,mes,tick}=await setup()
  line.setSpeed(5)
  await line.control('start')
  await tick(2000)
  await line.control('stop')
  await tick(500)
  const session=production(mes).session
  assert.equal(session.run,10000)
  assert.equal(session.elapsed,12500)
  assert.equal(oee(session).total,null)
  const sample={...session,count:4,good:3}
  const report=oee(sample,2000)
  assert.deepEqual([report.availability,report.performance,report.quality],[0.8,0.8,0.75])
  assert.ok(Math.abs(report.total-0.48)<1e-9)
  assert.ok(Math.abs(oee(sample,5000).total-0.6)<1e-9)
})

test('waiting and downtime separate long occupancy from slow work',async()=>{
  const {mes,line,tick}=await setup()
  const [a,b]=[...line.units.values()]
  const v={id:a.id,at:1000}
  const car={id:'unit',path:[v]}
  mes.jobs.set(car.id,{car})
  const u={id:a.id,car:car.id}
  mes.sample(u,'blockedMs')
  await tick(800)
  mes.sample(u,'stoppedMs')
  await tick(200)
  mes.sample(u,null)
  v.left=2500
  car.path.push({id:b.id,at:2500,left:3500,blockedMs:0,stoppedMs:0})
  const [first,second]=cycleReport(line.units,[car])
  assert.equal(first.blocked,800)
  assert.equal(first.stopped,200)
  assert.equal(first.net,500)
  assert.ok(first.bottleneck&&second.slowest)
})
