import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import ua from 'node-opcua'
import {Line} from './line.js'
import {boot} from './station.js'
import {monitor} from './watch.js'
import {lineExample,validateFlow} from '../flow-model.js'
import {bindStations,namespaceURI} from '../opcua.js'
import {plcStream} from '../modbus.js'

const line=new Line(p=>boot(p,true))
const space=ua.AddressSpace.create()
const nodes=JSON.parse(readFileSync('node-red/memory.json'))
const fn=name=>new Function('msg',nodes.find(n=>n.name===name).func)
const encode=fn('FC16 인코딩'),decode=fn('데이터 변환')
let detach
try{
  await line.deploy(validateFlow(lineExample()),1)
  await ua.generateAddressSpace(space,[ua.nodesets.standard])
  detach=bindStations(space,line)
  const ns=space.getNamespaceIndex(namespaceURI)
  const [id,second]=line.units.keys()
  const tag=(name,key=id)=>space.findNode('ns='+ns+';s=VSF.PLC.'+key+'.'+name)
  const consume=plcStream(line)
  function request(fc,address,value,words){
    const bytes=Buffer.alloc(words?13+words.length*2:12)
    bytes.writeUInt16BE(bytes.length-6,4)
    bytes[6]=1
    bytes[7]=fc
    bytes.writeUInt16BE(address,8)
    bytes.writeUInt16BE(value,10)
    if(words){
      bytes[12]=words.length*2
      words.forEach((word,i)=>bytes.writeUInt16BE(word,13+2*i))
    }
    let result
    consume(bytes,b=>result=b.subarray(7))
    return result
  }
  function read(){
    const data=request(3,10016,48)
    assert.equal(data[0],3)
    return decode({payload:Array.from({length:48},(_,i)=>data.readUInt16BE(2+i*2))}).payload
  }
  const write=(name,value)=>tag(name).writeValue(ua.SessionContext.defaultContext,
    new ua.DataValue({value:{dataType:tag(name).readValue().value.dataType,value}}))
  for(const n of nodes.filter(n=>n.type==='inject'&&n.name.startsWith('Modbus'))){
    const payload=JSON.parse(n.payload)
    const {fc,address,quantity,value}=encode({payload}).payload
    assert.equal(request(fc,address,quantity,value)[0],16)
    assert.equal(tag(payload.name).readValue().value.value,payload.value)
    assert.equal((await monitor(line,id)).data[payload.name],payload.value)
  }
  for(const n of nodes.filter(n=>n.type==='inject'&&n.name.startsWith('OPC UA'))){
    const msg=fn('태그 확인')({payload:JSON.parse(n.payload)})
    const query=fn('공정 조회')({...msg,payload:space.getNamespaceArray().map(s=>s.namespaceUri)})
    const out=fn('첫 PLC 태그')({...query,payload:space.findNode(query.topic).readValue().value.value})
    assert.equal(space.findNode(out.topic),tag(msg.field.name))
    assert.equal(ua.DataType[out.datatype],tag(msg.field.name).readValue().value.dataType)
  }
  for(const [k,v] of Object.entries({Word10:65535,DWord3:4294967295,Float3:-0.125,String1:'가나다라마바사아'})){
    assert.equal(await write(k,v),ua.StatusCodes.Good)
    assert.equal(read()[k],v)
    assert.notEqual(tag(k,second).readValue().value.value,v)
  }
  assert.equal(request(6,10016,42)[0],6)
  const before=read()
  assert.deepEqual((await monitor(line,id)).data,before)
  assert.equal(await write('String1','가나다라마바사아자'),ua.StatusCodes.BadOutOfRange)
  assert.equal(request(6,10024,1)[1],2)
  assert.equal(request(16,10032,2,[0x7f80,0])[1],3)
  assert.equal(request(16,10040,12,[0xff00,...Array(11).fill(0)])[1],3)
  assert.equal(request(3,10063,2)[1],2)
  line.emergency=true
  assert.equal(request(6,10016,1)[1],6)
  assert.equal(await write('Word3',9),ua.StatusCodes.BadInvalidState)
  assert.deepEqual(read(),before)
  console.log('PASS Node-RED functions ↔ Modbus ↔ OPC UA ↔ Rust WATCHDATA · 18 tags')
}finally{detach?.();line.close();space.shutdown();space.dispose()}
