import test from 'node:test'
import assert from 'node:assert/strict'
import ua from 'node-opcua'
import {Line} from './plc/line.js'
import {bindStations,namespaceURI} from './opcua.js'

test('OPC UA reads live PLC arrays, follows replacement and removes old tags',async()=>{
  const space=ua.AddressSpace.create()
  const line=new Line()
  let detach
  try{
    await ua.generateAddressSpace(space,[ua.nodesets.standard])
    detach=bindStations(space,line)
    const ns=space.getNamespaceIndex(namespaceURI)
    const tag=k=>space.findNode('ns='+ns+';s=VSF.PLC.TR01.'+k)
    const unit={name:'트림',car:'VIN1',enabled:true,devices:[],output:4,link:{image:{online:true,I:[1],Q:[0,0,0,0,1]}}}
    line.units=new Map([['TR01',unit]])
    line.emit('state')
    assert.equal(tag('VIN').readValue().value.value,'VIN1')
    assert.equal(tag('VIN').isWritable(),false)
    assert.equal(tag('I').readValue().value.value.length,64)
    assert.equal(tag('Q').readValue().value.value[4],true)
    line.units=new Map([['TR01',{...unit,name:'트림2',car:'VIN2'}]])
    line.emit('state')
    assert.equal(tag('VIN').readValue().value.value,'VIN2')
    line.units=new Map()
    line.emit('state')
    assert.ok(!tag('VIN'))
  }finally{detach?.();space.shutdown();space.dispose()}
})

import {readFileSync} from 'node:fs'
import {buildOpcua} from './node-red/opcua-flow.js'
test('Node-RED functions read a dynamic 20-station OPC UA image including Repair',async()=>{
  const nodes=JSON.parse(readFileSync('node-red/opcua.json'))
  assert.deepEqual(nodes,buildOpcua())
  const flow=new Map(),line=new Line(),space=ua.AddressSpace.create()
  const [discover,request,collect]=nodes.filter(n=>n.type==='function').map(n=>{
    const fn=new Function('msg','flow','node',n.func)
    return msg=>fn(msg,flow,{status(){}})
  })
  let detach
  try{
    await ua.generateAddressSpace(space,[ua.nodesets.standard])
    space.registerNamespace('urn:test:other')
    detach=bindStations(space,line)
    const addresses=space.getNamespaceArray().map(n=>n.namespaceUri)
    const read=id=>space.findNode(id).readValue()
    function poll(){
      const msg=discover({payload:addresses})
      const batch=request({...msg,payload:read(msg.topic).value.value})
      return {...batch,topic:batch.payload.map(nodeId=>({nodeId})),payload:batch.payload.map(read)}
    }
    assert.equal(collect(poll())[0].payload.stations.length,0)
    const sample=JSON.parse(readFileSync('examples/assembly-20.json'))
    line.units=new Map(sample.nodes.map(({id,name})=>[id,{name,enabled:true,devices:[],link:{image:{online:true}}}]))
    line.emit('state')
    const batch=poll()
    assert.equal(batch.payload.length,213)
    assert.equal(collect(batch)[1].length,22)
    assert.equal(collect(poll())[1].length,0)
    line.units.get('TR01').car='VIN-A'
    const [,changes]=collect(poll())
    assert.equal(changes.length,1)
    assert.equal(changes[0].payload.VIN,'VIN-A')
    batch.payload[1]=new ua.DataValue({statusCode:ua.StatusCodes.BadNotConnected})
    assert.throws(()=>collect(batch),/태그 확인/)
    assert.equal(flow.get('vsfOpcua').stations[0].VIN,'VIN-A')
    line.units=new Map()
    line.emit('state')
    assert.equal(collect(poll())[0].payload.stations.length,0)
  }finally{detach?.();space.shutdown();space.dispose()}
})
