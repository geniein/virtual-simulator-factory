import test from 'node:test'
import assert from 'node:assert/strict'
import {Line} from './plc/line.js'
import {lineExample,validateFlow} from './flow-model.js'
import {watchPLC} from './flow-api.js'
import {EventEmitter} from 'node:events'

function simulated(){
  const link={image:{online:true},write(mask,input,done){
    const I=Array.from({length:64},(_,i)=>Number(input>>BigInt(i)&1n))
    done(link.image={online:true,I,Q:[0,0,0,0,1]})
  }}
  return {link,close(){},enabled:true,manual:0n,car:null}
}
test('dual feed merge admits only one car per slot and prevents double movement',async()=>{
  const g=lineExample()
  g.edges[0].to=g.nodes[2].id
  const l=new Line(simulated)
  await l.deploy(validateFlow(g),1)
  for(const n of g.nodes.slice(0,2))l.command({id:n.id,type:'feed',version:1})
  await l.tick()
  const cars=()=>Array.from(l.units.values(),u=>u.car)
  assert.deepEqual(cars(),[null,'CAR-00002','CAR-00001'])
  await l.tick()
  assert.equal(l.completed,0)
  const [approval]=l.waitingSignOff()
  assert.equal(approval.vin,'CAR-00001')
  await l.tick()
  assert.deepEqual(cars(),[null,'CAR-00002','CAR-00001'])
  await assert.rejects(l.signOff({...approval,vin:'CAR-00002'}))
  await assert.rejects(l.signOff({...approval,version:0}))
  await l.control('stop')
  await assert.rejects(l.signOff(approval))
  await l.control('start')
  await l.signOff(approval)
  await assert.rejects(l.signOff(approval))
  assert.deepEqual(cars(),[null,'CAR-00002',null])
  assert.equal(l.completed,1)
  l.close()
})
test('WebSocket isolates CPU inputs and rejects stale and automatic input writes',async()=>{
  const l=new Line(simulated)
  await l.deploy(lineExample(),1)
  const ws=Object.assign(new EventEmitter(),{readyState:1,bufferedAmount:0,send(s){this.data=JSON.parse(s)}})
  const shared=Object.assign(new EventEmitter(),{image:{online:false}})
  watchPLC(ws,shared,0,l)
  const send=(index,version)=>ws.emit('message',JSON.stringify({id:'demo-0',type:'input',index,version,value:true}))
  for(const index of [0,5,6]){send(index,1);assert.ok(ws.data.error)}
  send(1,0)
  assert.ok(ws.data.error)
  send(63,1)
  await l.tick()
  assert.equal(ws.data.stations['demo-0'].I[63],1)
  assert.equal(ws.data.stations['demo-1'].I[63],0)
  ws.emit('close')
  assert.equal(l.listenerCount('state'),0)
  l.close()
})

test('PLC-triggered camera rejects stale VIN and NG until retry succeeds',async()=>{
  const g=lineExample()
  g.nodes=g.nodes.slice(0,1)
  g.edges=[]
  g.nodes[0].devices=[{kind:'vision',trigger:'plc',port:0}]
  const requests=[]
  const line=new Line(simulated,config=>({
    config,online:true,request(vin){requests.push(vin)},close(){}
  }))
  await line.deploy(validateFlow(g),1)
  const u=line.units.get('demo-0'),d=u.devices[0]
  const cmd={id:'demo-0',version:1}
  line.command({...cmd,type:'feed'})
  const vin=u.car
  d.result={vin:'other',ok:true}
  await line.tick()
  assert.equal(requests.length,0)
  assert.equal(u.link.image.I[4],0)
  u.link.image.Q[3]=1
  await line.tick()
  assert.deepEqual(requests,[vin])
  d.result={vin,ok:false}
  await line.tick()
  assert.equal(line.completed,0)
  assert.throws(()=>line.command({...cmd,type:'input',index:4,value:true}))
  await assert.rejects(line.deploy({nodes:[{...g.nodes[0],devices:[]}],edges:[]},2))
  line.command({...cmd,type:'retry',kind:'vision'})
  assert.deepEqual(requests,[vin,vin])
  d.result={vin,ok:true}
  await line.tick()
  await line.signOff(line.waitingSignOff()[0])
  assert.equal(line.completed,1)
  line.close()
})
test('fixed port uniqueness and automatic reassignment on copy',async()=>{
  const {insert,cutout}=await import('./editor-model.js')
  const g=lineExample()
  g.nodes[0].devices=[{kind:'barcode',port:9201}]
  g.nodes[1].devices=[{kind:'vision',port:9201}]
  assert.throws(()=>validateFlow(g))
  g.nodes[1].devices=[]
  const {graph}=insert(g,cutout(g,['demo-0']),{x:0,y:0})
  assert.equal(graph.nodes.at(-1).devices[0].port,0)
  assert.equal(graph.nodes[0].devices[0].port,9201)
})
