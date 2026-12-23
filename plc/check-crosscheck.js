// Offline cross-check of the same VIN assertions. Never used as a fallback by test:e2e.
import {EventEmitter} from 'node:events'
import ua from 'node-opcua'
import {Line} from './line.js'
import {boot} from './station.js'
import {launchDevice} from '../equipment.js'
import {Mes} from '../mes.js'
import {publishLine} from '../mqtt.js'
import {stationImage} from '../modbus.js'
import {lineExample} from '../flow-model.js'
import {bindStations,namespaceURI} from '../opcua.js'
import {verifyVehicle} from './integration.js'

const line=new Line(p=>boot(p,true),d=>launchDevice(d,true))
line.running=false
const space=ua.AddressSpace.create(),messages=[]
const bus=Object.assign(new EventEmitter(),{connected:true,publish(topic,data){messages.push({topic,data:JSON.parse(data)})}})
const stop=publishLine(line,bus)
let detach
try{
  const graph=lineExample(true)
  graph.edges[0].transport={type:'conveyor',length:1,speed:1,capacity:2}
  graph.edges[1].transport={type:'buffer',capacity:2}
  await line.deploy(graph,1)
  const mes=await new Mes(line).init()
  await ua.generateAddressSpace(space,[ua.nodesets.standard])
  detach=bindStations(space,line)
  const ns=space.getNamespaceIndex(namespaceURI)
  const vin=await verifyVehicle({line,mes,entry:'demo-0',messages,prefix:'vsf',
    tag:(id,key)=>space.findNode('ns='+ns+';s=VSF.PLC.'+id+'.'+key).readValue().value.value,
    readOrder:id=>JSON.parse(JSON.stringify(mes.orders.find(o=>o.id===id))),
    readModbus:()=>stationImage(line).slice(11,24).map(x=>String.fromCharCode(x>>8,x&255)).join('').replace(/\0+$/,'')})
  console.log('PASS offline VIN cross-check · Rust pipe, in-memory MES, MQTT payloads, local OPC UA and Modbus images',vin)
}finally{stop();detach?.();line.close();space.shutdown();space.dispose()}
