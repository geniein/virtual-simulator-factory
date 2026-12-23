import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {EventEmitter} from 'node:events'
import {toolPeer,textPeer} from './direct.js'
import {frame,mockResult} from './protocol.js'

const nodes=JSON.parse(readFileSync('node-red/tcp-basic.json'))
const session={id:'test',type:'tcp'}
function client(index){
  const fn=nodes.filter(n=>n.type==='function')[index]
  const execute=new Function('msg','context','node',fn.func)
  const context=new Map()
  const call=msg=>execute(msg,context,{error:assert.fail})
  const start=call({status:{fill:'green',_session:session}})
  return {start,inject:()=>call({}),read:data=>call({_session:session,payload:Buffer.from(data)})}
}
class Socket extends EventEmitter{
  writes=[]
  write(data){this.writes.push(data)}
  setTimeout(){}
  destroy(){this.closed=true}
}
test('TCP flow has no HTTP nodes and uses reply sockets',()=>{
  assert.ok(nodes.every(n=>!n.type.startsWith('http')))
  assert.equal(nodes.filter(n=>n.type==='tcp out'&&n.beserver==='reply').length,3)
})
test('exported Open Protocol client negotiates, acknowledges and keeps one session',()=>{
  const socket=new Socket(),push=toolPeer(socket),c=client(0)
  function send(msg,mid){
    assert.deepEqual(msg._session,session)
    assert.equal(msg.payload.toString().slice(4,8),mid)
    socket.emit('data',msg.payload)
  }
  send(c.start[0],'0001')
  send(c.read(socket.writes.shift())[0][0],'0060')
  c.read(socket.writes.shift())
  send(c.inject()[0],'9999')
  const raw=mockResult({at:new Date().toISOString(),ok:true,vin:'TEST',torque:25,angle:115},1).slice(0,-1)
  push(raw)
  const bytes=socket.writes.splice(0).join('')
  c.read(bytes.slice(0,3))
  const [ack,results]=c.read(bytes.slice(3))
  assert.equal(results[0].payload.torque,25)
  assert.equal(results[0].payload.raw,raw)
  send(ack[0],'0062')
  push(raw)
  assert.ok(!socket.closed)
  push(raw)
  assert.ok(!socket.closed)
  send(ack[0],'0062')
  assert.ok(socket.writes.at(-1).includes(raw))
})
test('barcode and camera requests use CR and preserve split or combined responses',()=>{
  for(const [i,id] of ['HR','VS'].entries()){
    const socket=new Socket(),c=client(i+1)
    const push=textPeer(socket,id,kind=>push(kind==='HR'?'VSF000004':'NG,VSF000004,62.0'))
    socket.emit('data',c.inject()[0].payload)
    const raw=socket.writes[0]
    c.read(raw.slice(0,2))
    const [,results]=c.read(raw.slice(2)+raw)
    assert.equal(results.length,2)
    assert.equal(results[0].payload.value,i?'NG':'VSF000004')
  }
})

test('package flow uses automatic lastTightening subscription and two TCP devices',()=>{
  const flow=JSON.parse(readFileSync('node-red/tcp.json'))
  const op=flow.find(n=>n.type==='op node')
  const config=flow.find(n=>n.id===op.config)
  assert.equal(config.type,'op config')
  assert.equal(config.controllerPort,'4545')
  assert.equal(op.midGroup,'61')
  assert.equal(op.autoSubscribe,true)
  assert.equal(op.revision,'1')
  assert.deepEqual(flow.filter(n=>n.type==='tcp in').map(n=>n.port),['9101','9102'])
  for(const n of flow)for(const id of n.wires?.flat()||[])assert.ok(flow.some(item=>item.id===id))
})

test('Open Protocol errors, NoAck, unsubscribe and subscription reset',()=>{
  const socket=new Socket(),push=toolPeer(socket)
  const send=(mid,bytes=frame(mid))=>socket.emit('data',Buffer.from(bytes))
  const reply=(mid,data)=>assert.equal(socket.writes.shift(),frame(mid,data))
  send('0060')
  reply('0004','006001')
  send('0001')
  assert.equal(socket.writes.shift().slice(4,8),'0002')
  send('0060',frame('0060').replace('0060001','0060002'))
  reply('0004','006097')
  send('8888')
  reply('0004','888899')
  send('0060',frame('0060').replace('0060001 ','00600011'))
  reply('0005','0060')
  send('0060')
  reply('0004','006009')
  push('a');push('b')
  assert.deepEqual(socket.writes.splice(0),['a\0','b\0'])
  send('0063')
  reply('0005','0063')
  send('0063')
  reply('0004','006310')
  push('ignored')
  send('0060')
  reply('0005','0060')
  push('first');push('queued')
  assert.deepEqual(socket.writes.splice(0),['first\0'])
  send('0063')
  reply('0005','0063')
  send('0062')
  reply('0004','006201')
})

test('text relay rejects invalid commands and handles CRLF without losing the next request',()=>{
  const socket=new Socket()
  const send=textPeer(socket,'VS',()=>send('OK,TEST,99'))
  socket.emit('data',Buffer.from('BAD\r\nTRG x\r\nTRG\r'))
  assert.deepEqual(socket.writes,['ER,BAD,01\r','ER,TRG,02\r','OK,TEST,99\r'])
})
