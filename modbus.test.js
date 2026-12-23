import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {plcStream,registers} from './modbus.js'

const flow=JSON.parse(readFileSync('node-red/modbus.json'))
function setup(){
  const line={units:new Map()},responses=[]
  const consume=plcStream(line)
  function send(hex){consume(Buffer.from(hex,'hex'),buf=>responses.push(buf))}
  return {line,responses,send}
}
test('FC03 reads current deployment and pads unused slots without creating equipment',()=>{
  const {line,send,responses}=setup()
  assert.ok(registers(line).every(v=>v===0))
  line.units.set('actual',{link:{image:{online:true}},car:'VIN',signOffReady:true,
    devices:[{config:{kind:'tightening'},result:{vin:'VIN',ok:true,angle:125,torque:25.32}}]})
  send('00ff00000006010300')
  assert.equal(responses.length,0)
  send('000078')
  const r=responses[0]
  assert.equal(r.subarray(0,9).toString('hex'),'00ff000000f30103f0')
  const payload=Array.from({length:120},(_,i)=>r.readUInt16BE(9+i*2))
  const decode=new Function('msg',flow.find(n=>n.type==='function').func)
  const data=decode({payload}).payload
  assert.equal(data[0].last.torque,25.32)
  assert.equal(data[0].done,true)
  assert.equal(data[0].occupied,true)
  assert.equal(data[1].last,null)
  assert.equal(line.units.size,1)
})
test('Modbus rejects invalid reads and writes outside the mapped area',()=>{
  const {send,responses}=setup()
  for(const pdu of ['0600640003','0300770002','0300000000','1000000001'])
    send('00010000000601'+pdu)
  assert.deepEqual(responses.map(r=>r.subarray(7).toString('hex')),['8602','8302','8303','9002'])
  assert.throws(()=>send('00010000010001'))
})
test('exported Modbus flow matches deployment register mapping',()=>{
  const client=flow.find(n=>n.type==='modbus-client')
  assert.equal(client.tcpPort,'1502')
  for(const n of flow){
    if(n.server)assert.equal(n.server,client.id)
    for(const id of n.wires?.flat()||[])assert.ok(flow.some(item=>item.id===id))
  }
  assert.equal(flow.find(n=>n.type==='modbus-read').quantity,'120')
  assert.ok(!flow.some(n=>n.type==='modbus-write'))
})

test('shared PLC image: FC01/02/03/04/05/06/15/16, bounds and atomic rejection',()=>{
  const {line,send,responses}=setup()
  const u={manual:0n,link:{image:{online:true,I:[1,0,1],Q:[0,1]}}}
  line.units.set('station',u)
  line.units.set('other',{...u})
  const ask=hex=>{
    send('00120000'+(1+hex.length/2).toString(16).padStart(4,'0')+'01'+hex)
    return responses.shift().subarray(7).toString('hex')
  }
  // Unit 1, protocol offsets 10000 (0x2710) and 10016 (0x2720).
  assert.equal(ask('052720ff00'),'052720ff00')
  assert.equal(ask('0127200001'),'010101')
  assert.equal(ask('0227100003'),'020105')
  assert.equal(ask('0427100005'),'040a00050000000000000002')
  assert.equal(ask('0627108000'),'0627108000')
  assert.equal(ask('0f27200009025501'),'0f27200009')
  assert.equal(ask('0327100001'),'03028155')
  assert.equal(ask('102710000306ffff12348000'),'1027100003')
  assert.equal(ask('0127200030'),'0106ffff34120080')
  assert.equal(ask('0327500001'),'03020000')
  const before=u.manual
  assert.equal(ask('052710ff00'),'8502')
  assert.equal(ask('0527201234'),'8503')
  assert.equal(ask('0f274f00020103'),'8f02')
  assert.equal(ask('10271200020400000000'),'9002')
  assert.equal(ask('1027100002040000'),'9003')
  line.emergency=true
  assert.equal(ask('0627100000'),'8606')
  assert.equal(u.manual,before)
})
