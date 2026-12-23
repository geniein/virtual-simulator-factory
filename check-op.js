import {createRequire} from 'node:module'
import {EventEmitter} from 'node:events'
import {Duplex} from 'node:stream'
import net from 'node:net'
import {readFileSync} from 'node:fs'
import {toolPeer} from './direct.js'
import {spawn} from 'node:child_process'
import {frame,mockResult} from './protocol.js'
import assert from 'node:assert/strict'
import {homedir} from 'node:os'
import {resolve} from 'node:path'

const require=createRequire(resolve(process.env.NODE_RED_HOME||homedir()+'/.node-red','package.json'))
const register=require('node-red-contrib-open-protocol/red/openProtocol.js')
const [,config,op]=JSON.parse(readFileSync('node-red/tcp.json'))
const types={},server=new EventEmitter(),mids=[],revisions=[]
server.setTimeout=()=>{}
server.destroy=()=>{throw Error('mock closed')}
const rust=process.argv.includes('--rust')?spawn('plc/target/release/vsf-tightening',['--pipe']):null
const publish=rust?()=>rust.stdin.write(frame('9000','VSF000001|NG=0')):toolPeer(server)
const socket=new Duplex({read(){},write(bytes,_,done){
  if(bytes.toString().slice(4,8)==='0001')revisions.push(Number(bytes.toString().slice(8,11)))
  mids.push(bytes.toString().slice(4,8))
  if(rust)rust.stdin.write(bytes)
  else setImmediate(()=>server.emit('data',bytes))
  done()
}})
if(rust)rust.stdout.on('data',chunk=>socket.push(chunk))
socket.setTimeout=()=>{}
server.write=bytes=>setImmediate(()=>socket.push(Buffer.from(bytes)))
const original=net.createConnection
net.createConnection=(port,ip,ready)=>{
  assert.equal(port,4545)
  assert.equal(ip,'127.0.0.1')
  setImmediate(ready)
  return socket
}
let controller,received,subscribed=false
register({_:s=>s,nodes:{
  registerType:(type,ctor)=>types[type]=ctor,
  getNode:id=>id===config.id?controller:null,
  createNode(node){
    Object.setPrototypeOf(node,EventEmitter.prototype)
    node.status=()=>{}
    node.error=node.warn=console.error
    node.send=message=>{
      if(!Array.isArray(message)){node.emit('ack',message);return}
      const [status,result]=message
      if(status&&rust){subscribed=true;return}
      if(status)setImmediate(()=>publish(mockResult({at:new Date().toISOString(),vin:'VSF000001',ok:true,torque:25,angle:115},1).slice(0,-1)))
      if(result)received=result
    }
  }
}})
try{
  controller=new types[config.type](config)
  new types[op.type](op)
  if(rust){
    const flow=JSON.parse(readFileSync('node-red/control.json'))
    for(let i=0;i<100&&!subscribed;i++)await new Promise(r=>setTimeout(r,25))
    assert.ok(subscribed)
    for(const [mid,payload] of [[42,{}],[18,{parameterSetID:2}],[50,{numberVIN:'VSF000001'.padEnd(25)}],[43,{}]]){
      const sample=flow.find(n=>n.type==='op node'&&n.midGroup===String(mid))
      const cmd=new types[op.type]({...sample,config:config.id})
      const ack=new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error('MID '+mid+' timeout')),3000)
        cmd.once('ack',msg=>{clearTimeout(timer);resolve(msg)})
      })
      cmd.emit('input',{payload})
      const msg=await ack
      assert.ok(!msg.error,msg.error)
      assert.equal(msg.mid,5)
    }
    rust.stdin.write(frame('9000','|NG=0'))
  }
  for(let i=0;i<100&&(!received||!mids.includes('0062'));i++)await new Promise(r=>setTimeout(r,25))
}finally{
  net.createConnection=original
  controller?.emit('close')
  rust?.kill()
}
console.log('TX',mids,'RX',received?.mid,received?.payload?.tighteningStatus)
// The plugin negotiates down from its newest communication-start revision.
assert.equal(revisions.at(-1),1)
assert.deepEqual(revisions,Array.from({length:revisions[0]},(_,i)=>revisions[0]-i))
const expected=rust?['0060','0042','0018','0050','0043','0062']:['0060','0062']
assert.deepEqual(mids.slice(revisions.length,revisions.length+expected.length),expected)
if(rust)assert.ok(received.payload.torque>=27&&received.payload.torque<=33)
else assert.equal(received.payload.torque,25)
assert.equal(received.payload.numberVIN.trim(),'VSF000001')
assert.equal(received.mid,61)
if(rust)assert.ok(received.payload.angle>=100&&received.payload.angle<=140)
else assert.equal(received.payload.angle,115)
