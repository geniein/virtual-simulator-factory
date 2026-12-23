import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {setTimeout as wait} from 'node:timers/promises'
import {monitor,splitter,describe} from './wire.js'
import {missing} from './node-red/check-live.js'
import {integratedLayout,integratedFlow} from './node-red/integrated-flow.js'
import {frame} from './protocol.js'
import {plcStream} from './modbus.js'

class Peer extends EventEmitter{
  writes=[]
  write(b){this.writes.push(b)}
  destroy(){this.destroyed=true}
}
const req=Buffer.from('000100000006010300000001','hex')
test('fragments and coalesced frames preserve raw protocol bytes',()=>{
  const ua=Buffer.alloc(28)
  ua.write('MSGF')
  ua.writeUInt32LE(28,4)
  ua.writeUInt32LE(77,20)
  ua[24]=1
  ua.writeUInt16LE(634,26)
  assert.equal(describe('opcua',ua).key,77)
  for(const [kind,data] of Object.entries({modbus:req,opcua:ua,barcode:Buffer.from('LON\r'),
    vision:Buffer.from('NG,123,15,H\r'),tightening:Buffer.from(frame('0004','006009'))})){
    const split=splitter(kind)
    assert.deepEqual(split(data.subarray(0,2)),[])
    assert.deepEqual(split(Buffer.concat([data.subarray(2),data])),[data,data])
  }
  assert.equal(describe('tightening',Buffer.from(frame('0004','006009'))).error,'09')
  assert.equal(describe('modbus',Buffer.from('000100000003018302','hex')).error,'EX 2')
  assert.throws(()=>splitter('opcua')(Buffer.alloc(8)))
})
test('external Modbus response delay, loss, disconnect and new session after recovery',async()=>{
  const w=monitor()
  const p={port:1502,clients:new Set(),kind:'modbus',mode:'normal'}
  w.ports.set(p.port,p)
  const set=mode=>w.configure({port:p.port,mode,delay:20})
  const connect=()=>{
    const client=new Peer(),target=new Peer()
    const consume=plcStream({units:new Map()})
    target.write=b=>consume(b,data=>target.emit('data',data))
    w.attach(p,client,target)
    return client
  }
  const a=connect()
  set('delay')
  a.emit('data',req)
  assert.equal(a.writes.length,0)
  await wait(45)
  assert.equal(a.writes.length,1)
  assert.ok(w.snapshot().events.at(-1).ms>=20)
  set('loss')
  a.emit('data',req)
  assert.equal(a.writes.length,1)
  assert.equal(w.snapshot().events.at(-1).dir,'DROP')
  set('offline')
  assert.ok(a.destroyed)
  assert.equal(w.snapshot().ports[0].count,0)
  set('normal')
  const b=connect()
  b.emit('data',req)
  assert.equal(b.writes[0].toString('hex'),'0001000000050103020000')
  assert.equal(w.snapshot().events.at(-1).sid,2)
  assert.throws(()=>set('other'))
})
test('live check rejects stale, disconnected or unchanged device data',()=>{
  const flow=new Map(),nodes=integratedFlow()
  const fn=name=>new Function('msg','flow','node',nodes.find(n=>n.name===name).func)
  const router=fn('통합 제어'),status=fn('통신별 수신 횟수')
  const {nodes:stations}=integratedLayout()
  const ports=[1502,4840,...stations.flatMap(n=>n.devices.map(d=>d.port))].map(port=>({port,mode:'normal',count:1}))
  flow.set('vsfOpcua',{at:new Date().toISOString(),stations:stations.map(()=>({Online:true}))})
  for(const n of stations){
    for(const kind of ['plc',...n.devices.map(d=>d.kind)])
      router({payload:{code:n.id,kind,online:true,version:1,raw:'test',torque:10,angle:20}},flow,{})
  }
  const {payload}=status({},flow)
  assert.deepEqual(missing(payload,ports),[])
  assert.equal(missing(payload,ports,payload.received).length,28)
  ports[2].count=0
  assert.deepEqual(missing(payload,ports),['TR01_barcode'])
  assert.ok(missing({...payload,at:payload.at+6000},ports).includes('OPC UA'))
})
