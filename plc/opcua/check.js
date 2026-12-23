import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import ua from 'node-opcua'
import {Line} from '../line.js'
import {boot} from '../station.js'
import {lineExample,validateFlow} from '../../flow-model.js'
import {startRustOpcua} from './bridge.js'
import {monitor} from '../watch.js'

const line=new Line(p=>boot(p,true))
const port=Number(process.env.E2E_OPCUA_PORT||14841)
const client=ua.OPCUAClient.create({connectionStrategy:{maxRetry:0},endpointMustExist:false})
let stop,session
try{
  const g=validateFlow(lineExample())
  await line.deploy(g,1)
  stop=await startRustOpcua(line,port)
  await client.connect('opc.tcp://127.0.0.1:'+port+'/vsf')
  session=await client.createSession()
  const read=nodeId=>session.read({nodeId,attributeId:ua.AttributeIds.Value})
  const ns=(await read('ns=0;i=2255')).value.value.indexOf('urn:vsf:assembly')
  assert.ok(ns>0)
  const root='ns='+ns+';s=VSF.'
  const ids=JSON.parse((await read(root+'StationIds')).value.value)
  assert.deepEqual(ids,[...line.units.keys()])
  const tag=name=>root+'PLC.'+ids[0]+'.'+name
  const write=(key,dataType,value)=>session.write({nodeId:tag(key),attributeId:ua.AttributeIds.Value,value:{value:{dataType,value}}})
  for(const [name,type,value] of [['Word3','UInt16',65535],['DWord0','UInt32',4000000000],['Float0','Float',-12.5],['String0','String','트림'],['Input16','Boolean',true]]){
    const result=await write(name,ua.DataType[type],value)
    assert.ok(result.isGood(),name+' '+result.toString())
  }
  await line.tick()
  const image=await monitor(line,ids[0])
  assert.equal(image.data.Word3,65535)
  assert.equal(image.data.DWord0,4000000000)
  assert.equal(image.data.Float0,-12.5)
  assert.equal(image.data.String0,'트림')
  assert.ok(image.values.I16)
  await delay(400)
  assert.equal((await read(tag('String0'))).value.value,'트림')
  assert.ok((await read(tag('I'))).value.value[16])
  line.emergency=true
  assert.ok(!(await write('Input16',ua.DataType.Boolean,false)).isGood())
  console.log('PASS async-opcua → Rust PLC · namespace, memory, I/O, interlock')
}finally{
  await session?.close().catch(()=>{})
  await client.disconnect().catch(()=>{})
  stop?.()
  line.close()
}
