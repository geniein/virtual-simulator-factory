import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import ua from 'node-opcua'
import {bindStations,namespaceURI} from '../opcua.js'
import {plcStream} from '../modbus.js'
import {validateFlow,lineExample} from '../flow-model.js'
import {Line} from './line.js'
import {launchDevice} from '../equipment.js'
import {Mes} from '../mes.js'
import {boot} from './station.js'

const line=new Line(p=>boot(p,true),c=>launchDevice(c,true))
const space=ua.AddressSpace.create()
let detach
try{
  const graph=lineExample()
  graph.nodes=graph.nodes.slice(0,2)
  graph.edges=[]
  for(const [i,n] of graph.nodes.entries()){
    const format=i?'xml':'st'
    const source=readFileSync('plc/examples/Batch.'+format,'utf8').replaceAll('%IX0.0','%IX2.0')
    n.program={format,source}
  }
  await line.deploy(validateFlow(graph),1)
  await ua.generateAddressSpace(space,[ua.nodesets.standard])
  detach=bindStations(space,line)
  const ns=space.getNamespaceIndex(namespaceURI)
  const consume=plcStream(line)
  function request(fc,address,value){
    const bytes=Buffer.from('000100000006010000000000','hex')
    bytes[7]=fc
    bytes.writeUInt16BE(address,8)
    bytes.writeUInt16BE(value,10)
    let reply
    consume(bytes,buf=>reply=buf)
    assert.equal(reply[7],fc)
    return reply
  }
  const context=ua.SessionContext.defaultContext
  for(const [i,u] of [...line.units.values()].entries()){
    const tag=name=>space.findNode('ns='+ns+';s=VSF.PLC.'+u.id+'.'+name)
    const base=10000+64*i
    const write=(name,value,dataType=ua.DataType.Boolean)=>tag(name).writeValue(context,new ua.DataValue({value:{dataType,value}}))
    assert.equal(JSON.parse(tag('AddressMap').readValue().value.value).base,base)
    assert.equal(await write('Input16',true),ua.StatusCodes.Good)
    assert.equal(request(3,base,1).readUInt16BE(9),1)
    await line.tick();await delay(60);await line.tick()
    assert.equal(tag('Q').readValue().value.value[0],true)
    request(5,base+16,0)
    await line.tick()
    assert.equal(tag('Input16').readValue().value.value,false)
    assert.equal(u.link.image.Q[0],0)
    request(6,base,1)
    await line.tick();await delay(60);await line.tick()
    assert.equal(request(4,base+4,1).readUInt16BE(9)&3,3)
    assert.equal(await write('Word0',0,ua.DataType.UInt16),ua.StatusCodes.Good)
    assert.equal(request(1,base+16,1)[9],0)
    u.guardOpen=true
    assert.equal(await write('Input16',true),ua.StatusCodes.BadInvalidState)
    assert.equal(request(1,base+16,1)[9],0)
    console.log('PASS',u.program.format,'OPC UA ↔ Modbus → Rust I16 → TON, CTU, Q0, Q1')
  }
  await line.deploy(validateFlow(JSON.parse(readFileSync('examples/control.json'))),2)
  const [u]=line.units.values()
  const mes=await new Mes(line).init()
  const id=await mes.command({action:'plan',entry:u.id,model:'SUV',target:1,seconds:1})
  await mes.command({action:'start',id})
  await line.tick()
  const vin=u.car
  assert.ok(vin)
  assert.equal(u.link.image.Q[2],0)
  assert.ok(!u.devices[0].result)
  request(5,10016,0xff00)
  for(let n=0;n<100&&!u.signOffReady;n++){
    await line.tick()
    const d=u.devices[0]
    if(!d.waiting&&d.result&&!d.result.ok)line.command({type:'retry',kind:'tightening',version:2,id:u.id})
    await delay(30)
  }
  assert.ok(u.signOffReady)
  assert.equal(u.devices[0].result.vin,vin)
  assert.equal(u.devices[0].result.pset,'001')
  await line.signOff({station:u.id,vin,version:2})
  assert.equal(line.completed,1)
  console.log('PASS control.json · MES → FC05 → PLC Q2 → MID 0061 → SIGN OFF')
}finally{detach?.();line.close();space.shutdown();space.dispose()}
