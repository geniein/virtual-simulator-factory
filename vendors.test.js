import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {validateFlow} from './flow-model.js'
import {Line} from './plc/line.js'
import {listenVendor} from './plc/vendors/index.js'
import {splitter} from './wire.js'

const example=()=>JSON.parse(readFileSync('examples/vendors.json'))
test('vendor endpoints validate IP, overlapping device ports and mapping',()=>{
  const g=example()
  assert.deepEqual(validateFlow(g),g)
  for(const item of [{host:'0.0.0.0'},{host:'127.1.1.999'},{base:-1},{kind:'unknown'},{port:1102}]){
    const next=example()
    Object.assign(next.nodes[0].vendor,item)
    assert.throws(()=>validateFlow(next))
  }
  g.nodes[1].devices=[{kind:'vision',port:44818}]
  assert.throws(()=>validateFlow(g))
})
test('failed deploy closes staged ports only and a saved replacement retires old listeners',async()=>{
  const active=new Set()
  const line=new Line(async()=>({link:{image:{online:true}},close(){}}),null,async(l,id,v)=>{
    active.add(v.port)
    return {close:()=>active.delete(v.port)}
  })
  try{
    const g=example()
    await line.deploy(g,1)
    g.nodes[0].vendor={...g.nodes[0].vendor,port:5001}
    assert.equal(await line.deploy(g,2,async()=>false),false)
    assert.deepEqual(active,new Set([5000,1102,44818]))
    await line.deploy(g,2)
    assert.deepEqual(active,new Set([5001,1102,44818]))
    await line.deploy({nodes:[],edges:[]},3)
    assert.equal(active.size,0)
  }finally{line.close()}
})
test('direct port belongs to the PLC and releases once',async()=>{
  const commands=[]
  const link={image:{online:true},rpc:async cmd=>{commands.push(cmd);return '2 5000'}}
  const handle=await listenVendor({},'id',example().nodes[0].vendor,link)
  await handle.close()
  await handle.close()
  assert.deepEqual(commands,['OPEN mc 127.0.0.1 5000 100','CLOSE 2'])
})
test('Rust Modbus per-station address bounds',()=>{
  const g=example()
  Object.assign(g.nodes[0].vendor,{kind:'modbus',port:15020,base:65472})
  assert.deepEqual(validateFlow(g),g)
  g.nodes[0].vendor.base++
  assert.throws(()=>validateFlow(g))
})
test('monitor preserves fragmented and batched vendor frames',()=>{
  for(const [kind,hex] of Object.entries({cip:'65000400'+'00'.repeat(20)+'01000000',
    mc:'500000ffff03000c000a0001040100000000900300',s7:'0300001611e00000000100c1020100c2020102c0010a'})){
    const split=splitter(kind),b=Buffer.from(hex,'hex')
    assert.deepEqual(split(b.subarray(0,5)),[])
    assert.deepEqual(split(Buffer.concat([b.subarray(5),b])),[b,b])
  }
})
