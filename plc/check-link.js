// Uses real WebSocket framing and the release CPU over a local pipe, without binding ports.
import {Duplex,duplexPair} from 'node:stream'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {WebSocket} from 'ws'
import assert from 'node:assert/strict'
import {PlcLink} from './link.js'
import {watchPLC} from '../flow-api.js'

const cpu=spawn('plc/target/release/vsf-plc',['plc/target/check.ir','--pipe'])
const transport=Duplex.from({readable:cpu.stdout,writable:cpu.stdin})
const link=new PlcLink()
const [a,b]=duplexPair()
const client=new WebSocket(null,undefined,{}),server=new WebSocket(null,undefined,{})
client._isServer=false
client.setSocket(a,Buffer.alloc(0),{maxPayload:65536})
server.setSocket(b,Buffer.alloc(0),{maxPayload:512})
const timeout=setTimeout(()=>{console.error('PLC timeout');process.exit(1)},5000)
try{
  const first=once(link,'image')
  link.attach(transport)
  await first
  const event=once(client,'message')
  watchPLC(server,link,0)
  assert.equal(JSON.parse((await event)[0]).online,true)
  for(const [index,value,expected] of [[6,true,0],[0,true,1],[1,true,3],[63,true,3],[0,false,0]]){
    client.send(JSON.stringify({type:'write',index,value}))
    let image
    do{image=JSON.parse((await once(client,'message'))[0])}while(image.I[index]!==Number(value))
    assert.equal(image.Q[0]+2*image.Q[1],expected)
  }
  assert.equal(link.image.I[63],1)
  console.log('WebSocket → Node → Rust → output OK')
}finally{
  clearTimeout(timeout)
  client.terminate();server.terminate()
  const exit=once(cpu,'exit')
  transport.end()
  await exit
}
