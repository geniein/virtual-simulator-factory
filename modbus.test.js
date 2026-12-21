import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {factory} from './factory.js'
import {nextTightening} from './bridge.js'
import {plcStream} from './modbus.js'

const flow=JSON.parse(readFileSync('node-red/modbus.json'))
function setup(){
  const state=factory('simulation'),next=nextTightening(),calls=[],responses=[]
  const consume=plcStream(state,next,id=>calls.push(id))
  function send(hex){consume(Buffer.from(hex,'hex'),buf=>responses.push(buf))}
  state.stations[0].online=true
  return {state,next,calls,responses,send}
}
test('FC03 fragmented request, 90 registers decoded by exported function',()=>{
  const {state,send,responses}=setup()
  Object.assign(state.stations[0],{car:'VSF',done:true,last:{ok:true,angle:125,torque:25.32}})
  state.stations[14].last={ok:false,torque:12,angle:95}
  send('00ff00000006010300')
  assert.equal(responses.length,0)
  send('00005a')
  const r=responses[0]
  assert.equal(r.subarray(0,9).toString('hex'),'00ff000000b70103b4')
  const payload=Array.from({length:90},(_,i)=>r.readUInt16BE(9+i*2))
  const decode=new Function('msg',flow.find(n=>n.type==='function').func)
  const data=decode({payload}).payload
  assert.equal(data[0].last.torque,25.32)
  assert.equal(data[1].last,null)
  assert.equal(data[14].station,'FN-05')
  assert.equal(data[14].last.result,'NOK')
  assert.equal(data[14].last.angle,95)
})
test('FC06 combined commands echo and share the simulation queue',()=>{
  const {next,send,responses,calls}=setup()
  const cmd='1234000000060106006400'
  send(cmd+'02'+cmd+'01'+cmd+'03'+cmd+'04')
  assert.equal(responses[0].toString('hex'),cmd+'02')
  assert.equal(responses[1].subarray(7).toString('hex'),'8606')
  assert.equal(next.apply({station:'TR-01'}).ok,false)
  assert.deepEqual(calls,['HR','VS'])
})
test('Modbus rejects invalid requests and live writes',()=>{
  const {state,send,responses,calls}=setup()
  state.mode='live'
  for(const pdu of ['0600640003','0600640005','0300590002','0300000000','1000000001'])
    send('00010000000601'+pdu)
  assert.deepEqual(responses.map(r=>r.subarray(7).toString('hex')),['8602','8603','8302','8303','9001'])
  assert.deepEqual(calls,[])
  assert.throws(()=>send('00010000010001'))
})
test('exported Modbus flow matches endpoint and register mapping',()=>{
  const client=flow.find(n=>n.type==='modbus-client')
  assert.equal(client.tcpPort,'1502')
  for(const n of flow){
    if(n.server)assert.equal(n.server,client.id)
    for(const id of n.wires?.flat()||[])assert.ok(flow.some(item=>item.id===id))
  }
  assert.equal(flow.find(n=>n.type==='modbus-read').quantity,'90')
  assert.equal(flow.find(n=>n.type==='modbus-write').adr,'100')
})
