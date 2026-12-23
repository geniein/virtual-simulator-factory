import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {Line} from './line.js'
import {boot} from './station.js'
import {launchDevice} from '../equipment.js'
import {lineExample} from '../flow-model.js'
import {Faults} from '../faults.js'
import {overview} from '../scada.js'

const pipe=!process.argv.includes('--tcp')
const line=new Line(p=>boot(p,pipe),c=>launchDevice(c,pipe))
const graph=lineExample(true)
graph.edges[0].transport={type:'conveyor',capacity:2,length:10,speed:1}
const faults=await new Faults(line).init()
const request=(target,code)=>faults.command({action:code?'inject':'recover',version:1,target,code})
const wait=async condition=>{
  for(let i=0;i<220;i++){
    faults.sync()
    if(condition())return
    await delay(20)
  }
  throw Error('timeout '+JSON.stringify(faults.view().targets))
}
try{
  await line.deploy(graph,1)
  const [a,b,c]=[...line.units.values()]
  const plc='plc:'+a.id
  await request(plc,'CPU_STOP')
  const scans=a.link.image.scans
  await line.tick()
  assert.equal(a.link.image.scans,scans)
  assert.equal(a.link.image.I[6],0)
  const alarm=faults.active.get(plc)
  assert.equal(alarm.code,'CPU_STOP')
  await faults.command({action:'ack',id:alarm.id})
  await line.tick()
  assert.ok(faults.active.get(plc).ack)
  assert.throws(()=>line.command({type:'feed',id:a.id,version:1}))
  await request(plc)
  assert.ok(alarm.cleared)
  await request(plc,'STUCK_ON')
  assert.equal(a.link.image.I[0],1)
  await request(plc)
  line.command({type:'feed',id:a.id,version:1})
  await request(plc,'STUCK_OFF')
  await line.tick()
  assert.equal(a.link.image.I[0],0)
  const pid=a.pid
  await request(plc,'DROP')
  assert.equal(faults.active.get(plc).code,'DROP')
  await request(plc)
  assert.notEqual(a.pid,pid)
  assert.ok(a.car)
  console.log('PLC scan freeze, sensor faults, disconnect, ACK and restart OK')
  b.car='CAR-B'
  c.car='CAR-C'
  for(const [u,codes] of [[a,['NOREAD','WRONG','SILENT']],[b,['HIGH','LOW','DELAY','DROP']],[c,['NG','CAMERA']]]){
    const target=u.devices[0].config.kind+':'+u.id
    for(const code of codes){
      await wait(()=>!u.devices[0].waiting)
      await request(target,code)
      await wait(()=>faults.active.get(target)?.code===code)
      const s=overview(line,{}).stations[u.id]
      assert.ok(s.alarm)
      if(code==='HIGH')assert.ok(s.devices[0].result.torque>30)
      if(code==='LOW')assert.ok(s.devices[0].result.torque<20)
      if(code==='WRONG')assert.notEqual(s.devices[0].result.raw,u.car)
      if(code==='CAMERA')assert.equal(s.devices[0].result.score,0)
      if(code==='DELAY')await wait(()=>!u.devices[0].waiting)
      if(code==='SILENT')assert.equal(u.devices[0].online,false)
      await request(target)
      await wait(()=>!u.devices[0].waiting)
      assert.ok(u.devices[0].online)
      console.log(target,code,'OK')
    }
  }
  const prior=c.devices[0]
  const key='vision:'+c.id
  await faults.command({action:'inject',version:1,target:key,code:'LOSS',autoReconnect:true})
  await wait(()=>faults.active.get(key)?.code==='LOSS')
  await faults.evaluate()
  await delay(2050)
  await faults.evaluate()
  assert.notEqual(c.devices[0].pid,prior.pid)
  assert.ok(c.devices[0].online)
  assert.equal(c.car,'CAR-C')
  assert.ok(!faults.reconnect.has(key))
  console.log('Vision response loss and auto recovery OK')
  const lane='conveyor:'+a.id+':'+b.id
  await request(lane,'JAM')
  await line.tick()
  assert.equal(a.link.image.I[5],0)
  assert.equal(faults.active.get(lane).code,'JAM')
  await request(lane)
  assert.equal(line.lanes.values().next().value.mode,'RUN')
  console.log('Conveyor jam, interlock and recovery OK',pipe?'pipe':'TCP')
}finally{line.close()}
