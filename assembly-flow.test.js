import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {buildFlow,layout} from './node-red/assembly-flow.js'
import {plcStream} from './modbus.js'
import {validateFlow} from './flow-model.js'

const read=f=>JSON.parse(readFileSync(f))
const graph=read('examples/assembly-20-nodered.json')
const nodes=read('node-red/assembly-20.json')
const byId=new Map(nodes.map(n=>[n.id,n]))
const of=t=>nodes.filter(n=>n.type===t)
const next=(n,i=0)=>byId.get(n.wires[i][0])
const flow=new Map()
function run(n,payload,context=new Map()){
  return new Function('msg','flow','context','node',n.func)(payload,flow,context,{status(){}})
}

test('20 stations and repair with unique device bindings',()=>{
  validateFlow(graph)
  assert.deepEqual(graph,layout())
  assert.deepEqual(nodes,buildFlow())
  assert.equal(nodes.length,byId.size)
  for(const n of nodes)for(const id of n.wires?.flat()||[])assert.ok(byId.has(id))
  assert.equal(of('tcp in').length,21)
  assert.equal(of('op node').length,7)
  const live=layout()
  live.nodes.flatMap(n=>n.devices)[0].port=49999
  assert.ok(buildFlow(live).some(n=>n.port==='49999'||n.controllerPort==='49999'))
})

test('FC03 responses route VINs to all station outputs and suppress unchanged debug',()=>{
  const units=graph.nodes.map((n,i)=>({...n,car:'VIN'+i,devices:n.devices.map(config=>({config,port:config.port})),
    link:{image:{online:true,I:[true],Q:[false,true]}},output:1}))
  const stream=plcStream({units,running:true,blocked:()=>'',defects:()=>[]})
  let index=0
  for(const read of of('modbus-read')){
    const buf=Buffer.from('000100000006010300000000','hex')
    buf.writeUInt16BE(+read.adr,8)
    buf.writeUInt16BE(+read.quantity,10)
    stream(buf,response=>{
      const payload=Array.from({length:+read.quantity},(_,i)=>response.readUInt16BE(9+i*2))
      const decoder=next(read)
      run(decoder,{payload}).forEach((msg,j)=>{
        const station=next(decoder,j)
        const [out,debug]=run(station,msg)
        assert.equal(out.topic,'vsf/assembly/'+units[index].id+'/plc')
        assert.equal(debug.payload.vin,units[index++].car)
        assert.equal(out.payload.transfer,true)
        assert.equal(run(station,msg)[1],null)
      })
      payload[4]++
      assert.throws(()=>run(decoder,{payload}),/포트 불일치/)
    })
  }
  assert.equal(index,21)
})

test('TCP fragments, multiple frames, missing VIN and MID 0061',()=>{
  for(const input of of('tcp in')){
    const fn=next(input),ctx=new Map()
    const vision=fn.name==='비전'
    const send=s=>run(fn,{payload:Buffer.from(s)},ctx)[0]
    assert.deepEqual(send(vision?'OK,VI':'VI'),[])
    const [a,b]=send(vision?'N,98,HV\rNG,VIN2,22,HV\r':'N\rNOREAD\r')
    assert.equal(a.payload.vin,'VIN')
    assert.equal(b.payload.ok,false)
    assert.equal(b.payload.vin,vision?'VIN2':null)
    assert.equal(run(next(fn),a)[0].payload.code,input.name.split(' ')[0])
  }
  for(const input of of('op node')){
    const fn=next(input,1)
    const msg=run(fn,{payload:{torque:'23.2',angle:42,numberVIN:'VIN  ',tighteningStatus:1}})
    const [out]=run(next(fn),msg)
    assert.equal(out.topic,'vsf/assembly/'+input.name.split(' ')[0]+'/tightening')
    assert.equal(out.payload.torque,23.2)
    assert.equal(out.payload.vin,'VIN')
    assert.equal(out.payload.ok,true)
  }
})
