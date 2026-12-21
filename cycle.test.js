import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {factory,cycle,changeOperation,receive,ids} from './factory.js'

function setup(mode){
  const state=factory('preview'), events=[]
  changeOperation(state,mode)
  function run({step=false,ok=true,rng=0.7}={}){
    cycle(state,r=>receive(state,{...r,ok}),(id,raw)=>events.push([id,raw]),step,()=>rng)
  }
  return {state,events,run}
}
test('auto emits two VIN-linked samples per tick even on tightening retry',()=>{
  const {state,events,run}=setup('auto')
  run({ok:false})
  run({rng:0})
  run()
  assert.deepEqual(events.map(e=>e[0]),['HR','VS','HR','VS','HR','VS'])
  assert.equal(events[3][1],'NG,VSF000001,60.00')
  assert.equal(events[4][1],state.stations[0].last.vin)
  assert.equal(state.serial,2)
  state.paused=true
  run()
  assert.equal(events.length,6)
})
test('manual waits for one step, pause and live suppress generation',()=>{
  const {state,events,run}=setup('manual')
  run()
  assert.equal(state.serial,0)
  run({step:true})
  assert.equal(state.serial,1)
  assert.equal(events.length,0)
  state.paused=true
  run({step:true})
  assert.equal(state.serial,1)
  state.paused=false
  state.mode='live'
  assert.equal(changeOperation(state,'auto'),false)
  run({step:true})
  assert.equal(state.serial,1)
})
test('production holds VIN through NOK, vision NG and successful reinspection',()=>{
  const {state,events,run}=setup('production')
  run({ok:false})
  run()
  assert.equal(events.length,1)
  run({rng:0})
  assert.equal(state.stations[0].done,false)
  run()
  assert.equal(state.stations[0].done,true)
  assert.equal(state.history.length,2)
  run()
  assert.equal(state.stations[1].car,'VSF000001')
  assert.deepEqual(events.map(e=>e[0]),['HR','VS','VS','HR'])
  state.devices=[{role:'client'}]
  assert.equal(changeOperation(state,'production'),false)
})
test('15 unique automatic subscriptions including original TR-01',()=>{
  const flow=['tcp','stations'].flatMap(name=>JSON.parse(readFileSync('node-red/'+name+'.json')))
  assert.equal(new Set(flow.map(n=>n.id)).size,flow.length)
  const tools=flow.filter(n=>n.type==='op node')
  assert.equal(tools.length,15)
  tools.forEach((n,i)=>{
    const c=flow.find(x=>x.id===n.config)
    assert.equal(c.controllerPort,String(4545+i))
    assert.equal(c.name,'VSF '+ids[i])
    assert.ok(n.autoSubscribe)
  })
})
