import test from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import {Line} from './plc/line.js'
import {lineExample} from './flow-model.js'
import {Faults,faultApi} from './faults.js'
import {overview} from './scada.js'

const target='conveyor:demo-0:demo-1'
const injection={target,code:'JAM',version:1}
async function setup(db){
  let now=1000,roll=.7
  const line=new Line(async()=>({link:{image:{online:true}},close(){}}))
  const g=lineExample()
  g.edges[0].transport={type:'conveyor',capacity:2,length:10,speed:1}
  await line.deploy(g,1)
  const f=await new Faults(line,db,()=>now,()=>roll).init()
  return {line,f,g,async step(ms,r=.7){now+=ms;roll=r;f.sync();await f.evaluate()}}
}
test('one occurrence per continuous fault, ACK is idempotent, PostgreSQL adapter reloads history',async()=>{
  const rows=new Map()
  const db={async query(sql,args){
    if(sql.startsWith('INSERT'))rows.set(args[0],{data:JSON.parse(args[1])})
    return {rows:[...rows.values()]}
  }}
  const {line,f,step}=await setup(db)
  await f.command({...injection,action:'inject'})
  const a=f.active.get(target)
  await step(500)
  await f.command({action:'ack',id:a.id})
  await step(500)
  await f.command({action:'ack',id:a.id})
  assert.equal(a.ack,1500)
  assert.equal(a.cleared,null)
  assert.equal(f.history.length,1)
  assert.equal(overview(line,{}).alarms[0].id,a.id)
  assert.equal(line.transportState()[0].mode,'FAULT')
  await f.command({...injection,action:'recover'})
  assert.equal(a.cleared,2000)
  await f.flush()
  assert.equal(f.active.size,0)
  const restored=await setup(db)
  assert.equal(restored.f.history[0].ack,1500)
  await f.command({...injection,action:'inject'})
  assert.notEqual(f.active.get(target).id,a.id)
})
test('schedule, probability, cancellation and version checks',async()=>{
  const {f,line,g,step}=await setup()
  await f.command({...injection,action:'schedule',at:3000})
  await step(1999)
  assert.equal(f.active.size,0)
  await step(1)
  assert.equal(f.active.get(target).raised,3000)
  await f.command({...injection,action:'recover'})
  await f.command({...injection,action:'probability',chance:10})
  await step(1000,.11)
  assert.equal(f.active.size,0)
  await step(1000,.09)
  assert.equal(f.active.size,1)
  assert.equal(f.plans.size,0)
  await f.command({...injection,action:'schedule',at:7000})
  await f.command({...injection,action:'cancel'})
  assert.equal(f.plans.size,0)
  await f.command({...injection,action:'schedule',at:7000})
  await line.deploy(g,2)
  assert.equal(f.plans.size,0)
  await assert.rejects(f.command({...injection,action:'inject'}))
})
test('alarm detection observes failed results and holds alarm during recheck without an injection',async()=>{
  const {f,line}=await setup()
  const u=line.units.get('demo-0')
  u.car='CAR-A'
  const d={config:{kind:'vision'},online:true,result:{vin:u.car,ok:false}}
  u.devices.push(d)
  f.sync()
  assert.equal(f.history[0].code,'NG')
  d.waiting=true
  d.result=null
  f.sync()
  assert.equal(f.active.size,1)
  d.waiting=false
  d.result={vin:u.car,ok:true}
  f.sync()
  assert.equal(f.active.size,0)
})
test('fault endpoint rejects missing header and unsupported fault codes',async()=>{
  const {f}=await setup()
  const handle=faultApi(f)
  async function post(code,headers={}){
    const req=Readable.from([Buffer.from(JSON.stringify({...injection,action:'inject',code}))])
    Object.assign(req,{url:'/api/faults',method:'POST',headers})
    let status
    await handle(req,{writeHead(n){status=n;return this},end(){}})
    return status
  }
  assert.equal(await post('JAM'),405)
  assert.equal(await post('HIGH',{'x-vsf':'1'}),400)
  assert.equal(await post('JAM',{'x-vsf':'1'}),200)
})
