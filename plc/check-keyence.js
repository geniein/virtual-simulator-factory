import assert from 'node:assert/strict'
import {once} from 'node:events'
import net from 'node:net'
import {readFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import {Line} from './line.js'
import {boot} from './station.js'
import {launchDevice} from '../equipment.js'
import {Mes} from '../mes.js'
import {validateFlow} from '../flow-model.js'
import {linesFrom} from '../devices.js'

const pipe=!process.argv.includes('--tcp')
const streams=new Map()
const line=new Line(p=>boot(p,pipe),c=>launchDevice(c,pipe,s=>streams.set(c.kind,s)))
const read=file=>JSON.parse(readFileSync(file))
const graph=validateFlow(read('examples/keyence.json'))
const nodes=read('node-red/keyence.json')
const clients=[]
async function wait(check){
  for(let n=0;n<200;n++){if(check())return;await delay(10)}
  throw Error('KEYENCE timeout')
}
async function client(u){
  const d=u.devices[0],kind=d.config.kind
  const socket=pipe?streams.get(kind):net.connect(d.port,'127.0.0.1')
  if(!pipe){clients.push(socket);await once(socket,'connect')}
  const split=linesFrom('\r'),rows=[]
  socket.on('data',chunk=>{
    for(const raw of split(chunk))if(!raw.startsWith('FAULT ')&&!['BUSY','LOCAL','REMOTE','CLEARED'].includes(raw))rows.push(raw)
  })
  const tcp=nodes.find(n=>n.type==='tcp request'&&Number(n.port)===d.config.port)
  const func=nodes.find(n=>n.id===tcp.wires[0][0])
  const parse=new Function('msg',func.func)
  return async command=>{
    const button=nodes.find(n=>n.type==='inject'&&n.name===command&&n.wires[0][0]===tcp.id)
    socket.write(JSON.parse(button.payload))
    await wait(()=>rows.length)
    return parse({payload:Buffer.from(rows.shift())}).payload
  }
}
try{
  line.running=false
  await line.deploy(graph,1)
  const [hr,vs]=line.units.values()
  const scan=await client(hr),camera=await client(vs)
  const mes=await new Mes(line).init()
  assert.equal((await scan('LON')).code,'06')
  assert.equal((await camera('TRG')).code,'06')
  assert.equal((await scan('LOFF')).command,'LOFF')
  assert.equal((await scan('RESET')).command,'RESET')
  const id=await mes.command({action:'plan',entry:hr.id,model:'SUV',recipe:'basic',target:1,seconds:1})
  await mes.command({action:'start',id})
  await line.control('start')
  await line.tick()
  const vin=hr.car
  assert.ok(vin&&hr.devices[0].armed)
  await line.control('stop')
  assert.equal((await scan('LON')).code,'06')
  await line.control('start')
  await line.tick()
  await hr.devices[0].inject('NOREAD')
  assert.equal((await scan('LON')).raw,'NOREAD')
  await wait(()=>hr.devices[0].result?.ok===false)
  assert.equal((await scan('RESET')).command,'RESET')
  await wait(()=>hr.devices[0].retryResult)
  await line.tick()
  assert.equal((await scan('LON')).vin,vin)
  assert.equal((await scan('LON')).code,'06')
  for(let i=0;i<10&&!vs.devices[0].armed;i++)await line.tick()
  assert.equal(vs.car,vin)
  assert.equal((await camera('PW,003')).command,'PW')
  assert.equal((await camera('PR')).program,'003')
  assert.equal((await camera('TRG')).code,'07')
  assert.ok(vs.devices[0].armed)
  assert.equal((await camera('PW,001')).command,'PW')
  for(let i=0;i<10;i++){
    const result=await camera('TRG')
    assert.equal(result.vin,vin)
    assert.equal(result.mode,'GENERAL')
    await wait(()=>!vs.devices[0].waiting&&!!vs.devices[0].result)
    if(result.ok)break
    assert.equal((await camera('RESET')).command,'RESET')
    await wait(()=>vs.devices[0].retryResult)
    await line.tick()
  }
  await line.tick()
  assert.ok(vs.signOffReady)
  await line.signOff({station:vs.id,vin,version:1})
  assert.equal(mes.view(id).orders[0].completed,1)
  assert.deepEqual(mes.view(id).vehicles[0].path[0].attempts.map(a=>a.ok),[false,true])
  assert.equal((await camera('TRG')).code,'06')
  console.log('PASS KEYENCE profile · STOP, LON, duplicate, PW/PR, TRG, VIN, SIGN OFF',vin,pipe?'pipe':'TCP')
}finally{
  for(const s of clients)s.destroy()
  line.close()
}
