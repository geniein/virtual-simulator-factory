import test from 'node:test'
import assert from 'node:assert/strict'
import {Line} from './plc/line.js'
import {Mes} from './mes.js'
import {overview} from './scada.js'
import {lineExample,validateFlow} from './flow-model.js'
import {connect,insert,key} from './editor-model.js'

function cpu(){
  const link={image:{online:true},write(mask,value,done){
    const I=Array.from({length:7},(_,i)=>Number((value>>BigInt(i))&1n))
    done(link.image={online:true,I,Q:[0,0,0,0,I[0]&&I[5]&&I[6]]})
  }}
  return {link,close(){}}
}
const cv={type:'conveyor',capacity:2,speed:0.5,length:10}
const fifo={type:'buffer',capacity:2}
async function fixture(config,db){
  const g=lineExample()
  g.nodes.pop()
  g.edges=[{...g.edges[0],transport:config}]
  let now=100
  const line=new Line(cpu)
  line.clock=()=>now
  await line.deploy(validateFlow(g),1)
  const mes=await new Mes(line,db,()=>now).init()
  const [lane]=line.lanes.values(),[a,b]=line.units.values()
  const feed=()=>line.command({type:'feed',id:a.id,version:1})
  const tick=async(ms=0)=>{now+=ms;await line.tick()}
  const mode=mode=>mes.command({action:'transport',mode,id:lane.id,version:1})
  return {line,mes,g,lane,a,b,feed,tick,mode}
}

test('conveyor takes 20 running seconds, freezes on stop or fault and holds at busy destination',async()=>{
  const {line,lane,a,b,feed,tick,mode,g}=await fixture(cv)
  feed();await tick()
  assert.equal(lane.queue[0].position,0)
  assert.equal(b.car,null)
  await tick(5000)
  assert.equal(lane.queue[0].position,.25)
  await mode('FAULT');await tick(30000)
  assert.equal(a.link.image.I[5],0)
  assert.equal(lane.queue[0].position,.25)
  await mode('STOP');await tick(5000);await mode('RUN')
  await line.control('stop');await tick(60000);await line.control('start')
  await tick(5000)
  assert.equal(lane.queue[0].position,.5)
  feed();await tick()
  b.enabled=false
  await tick(10000)
  assert.deepEqual(lane.queue.map(v=>v.position),[1,.5])
  assert.equal(a.link.image.I[5],0)
  await assert.rejects(line.deploy({...g,edges:[]},2))
  assert.equal(overview(line,{}).lanes[0].queue.length,2)
  b.enabled=true
  await tick()
  assert.equal(b.car,'CAR-00001')
  assert.equal(lane.queue.length,1)
  await tick(9999)
  assert.ok(lane.queue[0].position<1)
  await tick(1)
  assert.equal(lane.queue[0].position,1)
  await line.signOff(line.waitingSignOff()[0])
  await tick()
  assert.equal(b.car,'CAR-00002')
})
test('FIFO blocks full upstream, retains sequence, and does not count in-transit vehicles as shipped',async()=>{
  const {line,mes,lane,a,b,tick,mode}=await fixture(fifo)
  const id=await mes.command({action:'plan',entry:a.id,model:'SUV',target:3,seconds:0.25})
  await mes.command({action:'start',id})
  b.enabled=false
  await tick();await tick(250);await tick(250)
  const vins=mes.view(id).vehicles.map(c=>c.id)
  assert.equal(a.link.image.I[5],0)
  assert.deepEqual(lane.queue.map(v=>v.vin),vins.slice(0,2))
  assert.equal(a.car,vins[2])
  assert.equal(mes.view(id).orders[0].wip,3)
  await mode('STOP');b.enabled=true;await tick(1000)
  assert.equal(b.car,null)
  await mode('RUN')
  for(const vin of vins){
    await tick();await tick()
    assert.equal(b.car,vin)
    await mes.command({action:'sign-off',...line.waitingSignOff()[0]})
  }
  assert.equal(mes.view(id).orders[0].completed,3)
  for(const c of mes.view(id).vehicles)assert.deepEqual(c.path.map(p=>p.id),[a.id,lane.id,b.id])
})
test('MES restart restores conveyor WIP at its last checkpoint',async()=>{
  const rows=new Map()
  const db={async query(sql,args){
    if(sql.startsWith('INSERT'))rows.set(args[0],{data:JSON.parse(args[1])})
    return {rows:[...rows.values()]}
  }}
  const s=await fixture(cv,db)
  const id=await s.mes.command({action:'plan',entry:s.a.id,model:'EV',target:1,seconds:1})
  await s.mes.command({action:'start',id})
  await s.tick();await s.tick(8000)
  const r=await fixture(cv,db)
  assert.equal(r.lane.queue[0].position,.4)
  assert.equal(r.mes.view(id).orders[0].completed,0)
  await r.tick();await r.tick(12000)
  assert.equal(r.b.car,s.lane.queue[0].vin)
})
test('graph validation, reconnect and clipboard retain valid transport properties',()=>{
  const g=lineExample()
  g.edges[0].transport=cv
  const out=connect(g,'demo-0','demo-2',key(g.edges[0]))
  assert.deepEqual(out.edges.at(-1).transport,cv)
  assert.deepEqual(insert(g,g,{x:0,y:0}).graph.edges[2].transport,cv)
  for(const patch of [{capacity:0},{speed:0},{type:'invalid'},{length:-1}]){
    g.edges[0].transport={...cv,...patch}
    assert.throws(()=>validateFlow(g))
  }
})
