import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {integratedFlow,integratedLayout} from './node-red/integrated-flow.js'
import {validateFlow} from './flow-model.js'
import {drive,advance,load,sensors,space} from './plc/transport.js'

test('integrated example routes commands only after discovery and gates automatic inspection',()=>{
  const graph=integratedLayout(),nodes=integratedFlow(graph)
  validateFlow(graph)
  for(const [path,data] of [['examples',graph],['node-red',nodes]])
    assert.deepEqual(JSON.parse(readFileSync(path+'/assembly-20-control.json')),data)
  const ids=new Set(nodes.map(n=>n.id))
  assert.equal(ids.size,nodes.length)
  for(const n of nodes){
    if(n.func)new Function('msg','flow','node','context',n.func)
    for(const dest of n.wires?.flat()||[])assert.ok(ids.has(dest))
  }
  const router=nodes.find(n=>n.name==='통합 제어')
  const run=new Function('msg','flow','node',router.func)
  const flow=new Map()
  const send=payload=>run({payload},flow,{status(){}})
  const scan={code:'TR01',online:true,enabled:true,running:true,kind:'plc',barcodeReady:true,vin:'VIN01'}
  assert.equal(send(scan),undefined)
  assert.throws(()=>send({action:'start'}))
  flow.set('vsfOpcua',{at:new Date().toISOString(),stations:graph.nodes.map(n=>({Name:n.name,id:'id-'+n.id}))})
  flow.set('vsfUaNs',4)
  assert.deepEqual(send({action:'start'})[1].map(m=>m.payload.address),[10384,10768])
  assert.equal(send({...scan,interlock:true}),undefined)
  assert.equal(send(scan).flat()[0].payload.toString(),'LON\r')
  assert.equal(send(scan).flat().length,0)
  assert.equal(send({action:'hold',code:'CH06',value:true})[2][0].topic,'ns=4;s=VSF.PLC.id-CH06.Input32')
  assert.equal(send({action:'tool',code:'TR05',mid:18,value:2}).flat()[0].payload.parameterSetID,2)
  assert.equal(send({action:'history',vin:'VIN01'})[0].payload.events.length,1)
  assert.deepEqual(send({action:'stop'})[1].map(m=>m.payload.value),[0,0])
  assert.equal(send({...scan,vin:'VIN02'}),undefined)
})

test('conveyor speed, conflicting commands, interlock, entry and exit sensors',()=>{
  const lane={from:'a',mode:'RUN',config:{plc:true,type:'conveyor',capacity:2,length:10,speed:1},queue:[]}
  const Q=[]
  const line={running:true,units:new Map([['a',{link:{image:{Q}}}]]),blocked:()=>false}
  drive(lane,line)
  assert.equal(space(lane),false)
  Q[16]=Q[17]=true
  drive(lane,line)
  load(lane,'VIN',0)
  assert.equal(sensors(lane).entry,true)
  advance(lane,2000)
  assert.equal(lane.queue[0].position,.1)
  Q[18]=true
  drive(lane,line)
  assert.equal(sensors(lane).motor,false)
  Q[17]=false
  line.emergency=true
  drive(lane,line)
  assert.equal(lane.factor,0)
  line.emergency=false
  drive(lane,line)
  assert.equal(lane.factor,2)
  advance(lane,6500)
  assert.equal(sensors(lane).exit,true)
  lane.mode='FAULT'
  assert.equal(sensors(lane).motor,false)
  assert.equal(sensors(lane).fault,true)
})
