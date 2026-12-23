import test from 'node:test'
import assert from 'node:assert/strict'
import {duplexPair} from 'node:stream'
import {once} from 'node:events'
import {MqttClient} from 'mqtt'
import packet from 'mqtt-packet'
import {publishLine} from './mqtt.js'
import {validateFlow,lineExample} from './flow-model.js'
import {Line} from './plc/line.js'
import {equipmentView} from './plc/operations.js'

test('hierarchy survives deploy, MQTT encodes paths and sends live state and results', {timeout:4000},async()=>{
  const graph=lineExample()
  Object.assign(graph.nodes[0],{factory:'울산/1',lineName:' A+# '})
  assert.throws(()=>validateFlow({...graph,nodes:[{...graph.nodes[0],factory:' '}]}))
  const line=new Line(()=>({link:{image:{online:true}},close(){}}))
  await line.deploy(validateFlow(graph),1)
  const stations=equipmentView(line).stations
  assert.equal(stations[0].lineName,'A+#')
  assert.equal(stations[1].factory,'의장 공장')
  const [clientSide,peer]=duplexPair()
  const parser=packet.parser()
  const messages=[]
  parser.on('packet',p=>{
    if(p.cmd==='connect')peer.write(packet.generate({cmd:'connack',returnCode:0,sessionPresent:false}))
    if(p.cmd==='publish')messages.push({topic:p.topic,data:JSON.parse(p.payload)})
  })
  peer.on('data',buf=>parser.parse(buf))
  const client=new MqttClient(()=>clientSide,{reconnectPeriod:0,keepalive:0})
  const stop=publishLine(line,client)
  const drain=()=>new Promise(resolve=>setImmediate(resolve))
  try{
    await once(client,'connect')
    await drain()
    assert.equal(messages.length,4)
    assert.match(messages[1].topic,/%2F1\/A%2B%23\//)
    line.publish()
    await drain()
    assert.equal(messages.length,4)
    line.units.get('demo-0').car='VIN-A'
    line.publish()
    line.emit('result',{station:'demo-0',kind:'vision',result:{vin:'VIN-A',ok:false}})
    await drain()
    assert.equal(messages[4].data.vin,'VIN-A')
    assert.equal(messages[5].data.result.ok,false)
    assert.ok(messages[5].topic.endsWith('/result/vision'))
  }finally{stop();client.end(true);peer.destroy();line.close()}
})
