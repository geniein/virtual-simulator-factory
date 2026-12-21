import {createRequire} from 'node:module'
import {EventEmitter} from 'node:events'
import {Duplex} from 'node:stream'
import net from 'node:net'
import {readFileSync} from 'node:fs'
import {toolPeer} from './direct.js'
import {mockResult} from './protocol.js'
import assert from 'node:assert/strict'
import {homedir} from 'node:os'
import {resolve} from 'node:path'

const require=createRequire(resolve(process.env.NODE_RED_HOME||homedir()+'/.node-red','package.json'))
const register=require('node-red-contrib-open-protocol/red/openProtocol.js')
const [,config,op]=JSON.parse(readFileSync('node-red/tcp.json'))
const types={},server=new EventEmitter(),mids=[]
server.setTimeout=()=>{}
server.destroy=()=>{throw Error('mock closed')}
const publish=toolPeer(server)
const socket=new Duplex({read(){},write(bytes,_,done){
  mids.push(bytes.toString().slice(4,8))
  setImmediate(()=>server.emit('data',bytes))
  done()
}})
socket.setTimeout=()=>{}
server.write=bytes=>setImmediate(()=>socket.push(Buffer.from(bytes)))
const original=net.createConnection
net.createConnection=(port,ip,ready)=>{
  assert.equal(port,4545)
  assert.equal(ip,'127.0.0.1')
  setImmediate(ready)
  return socket
}
let controller,received
register({_:s=>s,nodes:{
  registerType:(type,ctor)=>types[type]=ctor,
  getNode:id=>id===config.id?controller:null,
  createNode(node){
    Object.setPrototypeOf(node,EventEmitter.prototype)
    node.status=()=>{}
    node.error=node.warn=console.error
    node.send=([status,result])=>{
      if(status)setImmediate(()=>publish(mockResult({at:new Date().toISOString(),vin:'VSF000001',ok:true,torque:25,angle:115},1).slice(0,-1)))
      if(result)received=result
    }
  }
}})
controller=new types[config.type](config)
new types[op.type](op)
net.createConnection=original
await new Promise(r=>setTimeout(r,500))
console.log('TX',mids,'RX',received?.mid,received?.payload?.tighteningStatus)
controller.emit('close')
assert.deepEqual(mids.slice(0,3),['0001','0060','0062'])
assert.equal(received.payload.torque,25)
assert.equal(received.payload.numberVIN.trim(),'VSF000001')
assert.equal(received.mid,61)
assert.equal(received.payload.angle,115)
