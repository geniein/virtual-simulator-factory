import {readFileSync} from 'node:fs'
import {once} from 'node:events'
import net from 'node:net'
import assert from 'node:assert/strict'
import {validateFlow} from '../flow-model.js'
import {Line} from './line.js'
import {boot} from './station.js'
import {monitor} from './watch.js'
import {splitter} from '../wire.js'
import {writeBank} from './data.js'
import {writeInput} from './io.js'
import {plcStream} from '../modbus.js'
const tcp=process.argv.includes('--tcp')
const line=new Line(p=>boot(p,!tcp),undefined,tcp?undefined:async()=>({close(){}}))
const graph=validateFlow(JSON.parse(readFileSync('examples/vendors.json')))
const clients=[]
async function client(u){
  const {kind,host,port}=u.vendor
  if(!tcp){
    return async b=>Buffer.from(await u.link.rpc('FRAME '+kind+' '+(u.vendor.base===''?'-':u.vendor.base)+' '+b.toString('hex')),'hex')
  }
  const s=net.connect(port,host)
  clients.push(s)
  s.setTimeout(4000,()=>s.destroy(Error('response timeout')))
  await once(s,'connect')
  const split=splitter(kind)
  return async b=>{
    s.write(b)
    while(true){
      const [chunk]=await once(s,'data')
      const [reply]=split(chunk)
      if(reply)return reply
    }
  }
}
const hex=s=>Buffer.from(s.replaceAll(' ',''),'hex')
try{
  await line.deploy(graph,1)
  const units=[...line.units.values()]
  const [mc,s7,cip]=await Promise.all(units.map(client))
  const m=p=>mc(hex('500000ffff0300'+p))
  assert.equal((await m('0e000a0001140000640000a801006400')).readUInt16LE(9),0)
  assert.equal((await m('0c000a0001040000640000a80100')).readUInt16LE(11),100)
  assert.equal((await m('0d000a000114010000000090010010')).readUInt16LE(9),0)
  assert.equal((await s7(hex('0300001611e00000000100c1020100c2020102c0010a')))[5],208)
  assert.equal((await s7(hex('0300001902f08032010000000100080000f0000001000103c0')))[19],240)
  const s=p=>s7(hex(p))
  assert.equal((await s('0300002502f080320100000002000e00060501120a10020002000184000000000400100065'))[21],255)
  assert.equal((await s('0300001f02f080320100000003000e00000401120a10020002000184000000')).readUInt16BE(25),101)
  assert.equal((await s('0300002402f080320100000004000e00050501120a100100010000830000000003000101'))[21],255)
  const registered=await cip(hex('65000400'+'00'.repeat(20)+'01000000'))
  const rr=async data=>{
    const b=Buffer.concat([Buffer.alloc(24),hex('000000000000020000000000b2000000'),hex(data)])
    b[0]=111
    b.writeUInt16LE(b.length-24,2)
    registered.copy(b,4,4,8)
    b.writeUInt16LE(b.length-40,38)
    return (await cip(b)).subarray(40)
  }
  const tag='049105576f72643300'
  assert.equal((await rr('4d'+tag+'c30001006600'))[2],0)
  assert.equal((await rr('4c'+tag+'0100')).readUInt16LE(6),102)
  assert.equal((await rr('4d0291024d30c1000100ff'))[2],0)
  const routed=await rr('5202200624010a0e0c00'+'4c'+tag+'010001000100')
  assert.equal(routed.readUInt16LE(6),102)
  const multi=await rr('0a0220022401020006001200'+'4c'+tag+'01004c039103513136000100')
  assert.equal(multi[2],0)
  assert.equal(multi.readUInt16LE(16),102)
  await line.tick()
  for(const [i,u] of units.entries()){
    const watch=await monitor(line,u.id)
    assert.equal(watch.data.Word3,100+i)
    assert.equal(watch.values.Q16,true)
    const b=hex('000100000006010300000001')
    b.writeUInt16BE(10016+64*i,8)
    plcStream(line)(b,reply=>assert.equal(reply.readUInt16BE(9),100+i))
  }
  assert.equal((await m('0c000a00010401001000009d0100'))[11],16)
  assert.equal((await s('0300001f02f080320100000003000e00000401120a10010001000082000010'))[25],1)
  assert.equal((await rr('4c039103513136000100'))[6],255)
  // A backend patch between scans must preserve other clients' bytes and bits.
  await m('0e000a0001140000640000a801003412')
  assert.equal(writeBank(line,units[0],17,hex('3456')),0)
  assert.equal(writeInput(line,units[0],17,1,1n),0)
  await line.tick()
  const mixed=await monitor(line,units[0].id)
  assert.equal(mixed.data.Word3,0x1234)
  assert.equal(mixed.data.Word4,0x3456)
  assert.ok(mixed.values.I16&&mixed.values.I17)
  if(!tcp){
    const mb=async p=>Buffer.from(await units[0].link.rpc('FRAME modbus 10000 '+p),'hex')
    assert.equal((await mb('000100000006010327200002')).subarray(9).toString('hex'),'12343456')
    await mb('000100000006010527200000')
    await line.tick()
    assert.equal((await m('0c000a00010401001000009d0100'))[11],0)
  }
  line.emergency=true
  line.publish()
  await line.tick()
  assert.ok((await m('0e000a0001140000640000a801000000')).readUInt16LE(9))
  assert.equal((await s('0300002502f080320100000002000e00060501120a10020002000184000000000400100000'))[21],3)
  assert.notEqual((await rr('4d'+tag+'c30001000000'))[2],0)
  console.log('PASS MC 3E / S7 / CIP → Rust Word3, M0 → Q16, Modbus, interlocks',tcp?'TCP':'pipe')
}finally{for(const s of clients)s.destroy();line.close()}
