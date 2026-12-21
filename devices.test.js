import test from 'node:test'
import assert from 'node:assert/strict'
import {linesFrom,reading,sample} from './devices.js'
import {config} from './tcp.js'

test('UTF-8 split inside a barcode, fragmented CRLF and multiple records',()=>{
  const bytes=Buffer.from('가-1\r\n두번째\r\nABC\r\n')
  const parse=linesFrom('\r\n')
  assert.deepEqual(parse(bytes.subarray(0,1)),[])
  assert.deepEqual(parse(bytes.subarray(1,6)),[])
  assert.deepEqual(parse(bytes.subarray(6)),['가-1','두번째','ABC'])
  assert.throws(()=>parse(Buffer.alloc(4097)))
})
test('scanner preserves leading zeroes, vision distinguishes unknown data',()=>{
  assert.equal(reading('HR','001,ABC').value,'001,ABC')
  assert.equal(reading('VS',sample('VS',4)).value,'NG')
  assert.equal(reading('VS','id,ok',1).value,'OK')
  assert.equal(reading('VS','1,93').value,'판정 미확인')
})
test('explicit endpoints and delimiters',()=>{
  assert.equal(config('HR',{}).role,'mock')
  assert.throws(()=>config('HR',{HR_ROLE:'server'}))
  assert.throws(()=>config('HR',{HR_HOST:'localhost'}))
  assert.equal(config('VS',{VS_ROLE:'client',VS_HOST:'localhost',VS_PORT:'8500',VS_EOL:'LF'}).ending,'\n')
})

import {startDevices} from './tcp.js'
import net from 'node:net'
import {EventEmitter,once} from 'node:events'
import {PassThrough} from 'node:stream'

test('two server inputs persist before display and cannot be triggered as mocks',async t=>{
  const handlers=[],saved=[],events=new EventEmitter()
  t.mock.method(net,'createServer',handler=>{
    handlers.push(handler)
    const server=new EventEmitter()
    server.address=()=>({port:8000})
    server.listen=(_port,_host,ready)=>ready()
    return server
  })
  const db={async query(sql,args){
    if(sql.startsWith('INSERT'))saved.push(args)
    return {rows:[]}
  }}
  const state={}
  const send=await startDevices(state,db,()=>events.emit('change'),{
    HR_HOST:'127.0.0.1',HR_PORT:8000,HR_ROLE:'server',
    VS_HOST:'127.0.0.1',VS_PORT:8001,VS_ROLE:'server',VS_EOL:'LF'
  })
  for(const [i,handle] of handlers.entries()){
    const socket=new PassThrough()
    socket.setKeepAlive=socket.setTimeout=()=>{}
    const done=handle(socket)
    const device=state.devices[i]
    assert.equal(send(device.id),undefined)
    const updated=once(events,'change')
    socket.write(i?'NG,ABC,60\n':'00123\r')
    await updated
    assert.equal(saved[i][2],device.history[0])
    assert.equal(device.history[0].value,i?'NG':'00123')
    socket.end()
    await done
    assert.equal(device.status,'연결 종료')
  }
})
