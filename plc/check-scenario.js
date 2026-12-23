import {production,oee} from '../production.js'
import {readFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {Line} from './line.js'
import {boot} from './station.js'
import {launchDevice} from '../equipment.js'
import {Mes} from '../mes.js'
import {Faults} from '../faults.js'
import {validateFlow} from '../flow-model.js'
const read=name=>JSON.parse(readFileSync('examples/'+name+'.json'))
const pipe=!process.argv.includes('--tcp')
import {stationImage} from '../modbus.js'
import {writeInput} from './io.js'
const integrated=process.argv.includes('--integrated')
const streams=new Map()
const line=new Line(p=>boot(p,pipe),d=>launchDevice(d,pipe,s=>streams.set(d.port,s)))
const flow=new Map()
const nodes=integrated?JSON.parse(readFileSync('node-red/assembly-20-control.json')):[]
const router=nodes.find(n=>n.name==='통합 제어')
const run=router&&new Function('msg','flow','node',router.func)
const batches=nodes.filter(n=>n.func?.includes('function decodePLC')).map(n=>new Function('msg',n.func))
let requests=0
function poll(start){
  const units=[...line.units.values()]
  if(start){
    flow.set('vsfOpcua',{at:new Date().toISOString(),stations:units.map(u=>({Name:u.name}))})
    const commands=run({payload:{action:'start'}},flow,{status(){}})[1]
    assert.equal(commands.length,2)
    for(const {payload:{address,value}} of commands)
      assert.equal(writeInput(line,units[(address-10000)/64],16,16,BigInt(value)),0)
  }
  const image=stationImage(line)
  batches.forEach((decode,b)=>decode({payload:image.slice(b*120,b*120+120)}).forEach(({payload},j)=>{
    const code=units[b*5+j].id
    const outputs=run({payload:{...payload,code,kind:'plc'}},flow,{})
    outputs?.forEach((messages,i)=>{
      const tcp=nodes.find(n=>n.id===router.wires[i][0])
      for(const m of messages){
        streams.get(Number(tcp.port)).write(m.payload)
        requests++
      }
    })
  }))
}
try{
  line.running=false
  await line.deploy(validateFlow(read(integrated?'assembly-20-control':'assembly-20')),1)
  if(integrated){
    assert.ok(pipe)
    poll(true)
  }
  const mes=await new Mes(line).init()
  const faults=await new Faults(line).init()
  line.run()
  const id=await mes.command({action:'scenario-start',config:read('assembly-scenario'),version:1})
  const order=mes.orders.find(o=>o.id===id)
  for(let i=0;i<(integrated?1000:600)&&mes.scenario.order;i++){
    await delay(100)
    if(integrated&&i%10===0)poll(false)
    if(i%50===0)console.log(mes.scenario.elapsed(),order.completed,order.events[0].state,mes.scenario.error)
  }
  if(integrated){
    assert.equal(requests,105)
    assert.equal(flow.get('vins').length,5)
    console.log('PASS',requests,'external triggers')
  }
  assert.equal(order.outcome,'완료')
  assert.equal(order.completed,5)
  assert.equal(line.speed,1)
  assert.equal(line.running,false)
  assert.equal(order.events[0].state,'복구')
  assert.ok(order.events[0].raised>=20000)
  assert.ok(order.events[0].cleared-order.events[0].raised>=15000)
  assert.ok(faults.history.some(a=>a.code==='CPU_STOP'&&a.cleared))
  assert.ok(order.cars.every(c=>c.inspection?.ng===0))
  const {cycles,session}=production(mes)
  assert.equal(session.count,5)
  assert.equal(session.good,5)
  assert.ok(oee(session).total>0)
  assert.ok(cycles.some(r=>r.slowest))
  assert.ok(cycles.filter(r=>!r.repair).every(r=>r.sampled===5))
  console.log('PASS 5 VINs, 20 stations, 5×, 07 outage/recovery and auto sign-off',pipe?'pipe':'TCP')
}finally{line.close()}
