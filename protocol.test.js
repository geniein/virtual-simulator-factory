import test from 'node:test'
import assert from 'node:assert/strict'
import {decoder,frame,parse,mockResult,session} from './protocol.js'

const result=mockResult({vin:'TEST',ok:false,at:'2026-01-01T12:00:00Z',torque:12.34,angle:110},25)
test('fragmentation, coalescing and revision validation',()=>{
  const decode=decoder()
  assert.equal(result.length,232)
  assert.deepEqual(decode(result.slice(0,11)),[])
  const [raw,heart]=decode(result.slice(11)+frame('9999'))
  assert.equal(heart.slice(4,8),'9999')
  const data=parse(raw,'TR-01')
  assert.equal(data.torque,12.34)
  assert.equal(data.angle,110)
  assert.equal(data.ok,false)
  assert.equal(data.id,'0000000025')
  assert.throws(()=>parse(raw.replace('0061001','0061002'),'TR-01'))
  assert.throws(()=>decode('0000'))
})
test('subscribe and acknowledge only after commit',async()=>{
  const calls=[]
  const socket={
    write:msg=>calls.push(msg.slice(4,8)),
    async *[Symbol.asyncIterator](){yield Buffer.from(frame('0002')+frame('0005','0060')+result)}
  }
  await session(socket,async()=>calls.push('save'),()=>calls.push('online'))
  assert.deepEqual(calls,['0001','0060','online','save','0062'])
  calls.length=0
  await assert.rejects(session(socket,async()=>{throw Error('DB')},()=>{}))
  assert.deepEqual(calls,['0001','0060'])
})
