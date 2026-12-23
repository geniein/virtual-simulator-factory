import test from 'node:test'
import assert from 'node:assert/strict'
import {Line} from './plc/line.js'
import {Mes} from './mes.js'
import {Faults} from './faults.js'
import {lineExample} from './flow-model.js'
import {overview} from './scada.js'

const target='conveyor:demo-0:demo-1'
const config={name:'시험',entry:'demo-0',target:3,model:'SUV',interval:2,speed:5,
  rates:{vision:2,tightening:1},events:[{target,at:3,duration:2,code:'JAM'}]}
async function setup(){
  let now=1000
  const line=new Line(()=>({close(){},link:{image:{online:true},write(mask,bits,cb){
    const I=Array.from({length:7},(_,i)=>Number(bits>>BigInt(i)&1n))
    cb(this.image={online:true,I,Q:[0,0,0,0,I[0]&&I[6]&&I[5]]})
  }}}))
  line.running=false
  line.clock=()=>now
  const g=lineExample()
  g.edges[0].transport={type:'conveyor',capacity:3,length:10,speed:1}
  await line.deploy(g,1)
  const mes=await new Mes(line,null,line.clock).init()
  const faults=await new Faults(line,null,line.clock).init()
  return {line,mes,faults,advance:ms=>{now+=ms}}
}

test('ANDON dispatch, operator and physical recovery are separate',async()=>{
  const {faults,line,advance}=await setup()
  await faults.command({version:1,action:'inject',target,code:'JAM'})
  const alarm=faults.history[0],id=alarm.id
  await faults.command({action:'call',id,team:'보전',version:1})
  await assert.rejects(faults.command({action:'work',id}))
  advance(500)
  await faults.command({action:'accept',id,operator:'A'})
  assert.equal(alarm.ack,1500)
  await faults.command({action:'work',id})
  await assert.rejects(faults.command({action:'finish',id,note:'조치'}))
  await faults.command({action:'recover',target,version:1})
  assert.equal(overview(line,{}).calls.length,1)
  await faults.command({action:'finish',id,note:'이송 확인'})
  assert.equal(faults.view().calls.length,0)
  assert.equal(alarm.call.note,'이송 확인')
  await faults.command({action:'call',target:'plc:demo-0',team:'생산',note:'지원',version:1})
  assert.equal(faults.view().calls.length,1)
  assert.equal(faults.active.size,0)
})
test('scenario pauses simulation time, adjusts rate, clears injection and stops without discarding WIP',async()=>{
  const {line,mes,advance,faults}=await setup()
  const id=await mes.command({action:'scenario-start',config,version:1})
  await line.tick()
  advance(600)
  await mes.scenario.step()
  assert.equal(faults.active.size,1)
  await line.control('stop')
  advance(5000)
  await mes.scenario.step()
  assert.equal(mes.scenario.elapsed(),3000)
  await mes.command({action:'speed',value:0.5,version:1})
  await line.control('start')
  advance(3999)
  await mes.scenario.step()
  assert.equal(faults.active.size,1)
  advance(1)
  await mes.scenario.step()
  assert.equal(faults.active.size,0)
  await mes.command({action:'scenario-stop',id})
  assert.equal(line.running,false)
  assert.equal(line.speed,1)
  assert.equal(mes.jobs.size,1)
  assert.equal(mes.orders[0].status,'paused')
})
test('invalid schedule cannot launch a plan; conveyor and MES use scaled elapsed time',async()=>{
  const {line,mes,advance}=await setup()
  await assert.rejects(mes.command({action:'scenario-start',version:1,config:{...config,events:[...config.events,...config.events]}}))
  assert.equal(mes.orders.length,0)
  await mes.command({action:'scenario-start',config,version:1})
  await line.tick()
  advance(200)
  await line.tick()
  const lane=[...line.lanes.values()][0]
  assert.equal(lane.queue[0].position,0.1)
  await mes.command({action:'speed',value:2,version:1})
  advance(499)
  await line.tick()
  assert.equal(mes.jobs.size,1)
  advance(1)
  await line.tick()
  assert.equal(mes.jobs.size,2)
  assert.equal(lane.queue[0].position,0.2)
})

test('manual ANDON calls keep their workflow and history across reload without creating a hardware fault',async()=>{
  const {line}=await setup()
  const rows=new Map()
  const db={async query(sql,args){
    if(sql.startsWith('INSERT'))rows.set(args[0],JSON.parse(args[1]))
    return {rows:[...rows.values()].map(data=>({data:structuredClone(data)}))}
  }}
  const first=await new Faults(line,db).init()
  await first.command({action:'call',version:1,team:'품질',target:'plc:demo-0',note:'육안 확인 요청'})
  const id=first.view().calls[0].id
  const next=await new Faults(line,db).init()
  assert.equal(next.active.size,0)
  assert.equal(next.view().calls[0].id,id)
  await next.command({action:'accept',id,operator:'담당자'})
  await next.command({action:'work',id})
  await next.command({action:'finish',id,note:'확인 완료'})
  const last=await new Faults(line,db).init()
  assert.equal(last.view().calls.length,0)
  assert.equal(last.history[0].call.note,'확인 완료')
})
