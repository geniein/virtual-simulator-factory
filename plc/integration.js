// The caller owns the isolated PostgreSQL schema and all Rust TCP processes.
import assert from 'node:assert/strict'
import {once} from 'node:events'
import net from 'node:net'
import {setTimeout as delay} from 'node:timers/promises'
import {connect} from 'mqtt'
import ua from 'node-opcua'
import {namespaceURI,startOpcua} from '../opcua.js'
import {publishLine} from '../mqtt.js'
import {startPLC} from '../modbus.js'

async function bounded(task,label,ms=10000){
  let timer
  try{
    return await Promise.race([task,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error(label+' timeout')),ms)
    })])
  }finally{clearTimeout(timer)}
}
async function modbus(port,pdu){
  const socket=net.connect(port,'127.0.0.1')
  try{
    socket.setTimeout(3000,()=>socket.destroy(Error('FC03 timeout')))
    await once(socket,'connect')
    socket.write(Buffer.from('00010000000601'+pdu,'hex'))
    let buf=Buffer.alloc(0)
    for await(const chunk of socket){
      buf=Buffer.concat([buf,chunk])
      if(buf.length>=9){
        assert.equal(buf[7],parseInt(pdu.slice(0,2),16))
        if(buf.length>=6+buf.readUInt16BE(4))return buf.subarray(7)
      }
    }
    throw Error('FC03 incomplete')
  }finally{socket.destroy()}
}

export async function checkIntegration({line,db,mes},prefix){
  const cleanup=[],messages=[]
  const entry='demo-0',port=Number(process.env.E2E_OPCUA_PORT||4841)
  const url=process.env.MQTT_URL||'mqtt://127.0.0.1:1883'
  async function broker(){
    const client=connect(url,{reconnectPeriod:0,connectTimeout:4000,
      username:process.env.MQTT_USER,password:process.env.MQTT_PASSWORD})
    cleanup.push(()=>client.end(true))
    client.on('error',e=>console.error('MQTT',e.code))
    await bounded(once(client,'connect'),'MQTT connect')
    return client
  }
  try{
    const sub=await broker()
    sub.on('message',(topic,data)=>messages.push({topic,data:JSON.parse(data.toString())}))
    const grants=await bounded(sub.subscribeAsync(prefix+'/#'),'MQTT subscribe')
    assert.equal(grants[0].qos,0)
    cleanup.push(publishLine(line,await broker(),prefix))
    const mb=await startPLC(line,0)
    cleanup.push(()=>mb.close())
    cleanup.push(await startOpcua(line,port))
    const client=ua.OPCUAClient.create({connectionStrategy:{maxRetry:0},endpointMustExist:false})
    cleanup.push(()=>client.disconnect())
    await bounded(client.connect('opc.tcp://127.0.0.1:'+port+'/vsf'),'OPC UA connect')
    const session=await bounded(client.createSession(),'OPC UA session')
    cleanup.push(()=>session.close())
    async function read(nodeId){
      const v=await bounded(session.read({nodeId,attributeId:ua.AttributeIds.Value}),'OPC UA read')
      assert.ok(v.statusCode.isGood(),nodeId+' '+v.statusCode)
      return v.value.value
    }
    const ns=(await read('ns=0;i=2255')).indexOf(namespaceURI)
    assert.ok(ns>0)
    const tag=(station,key)=>read('ns='+ns+';s=VSF.PLC.'+station+'.'+key)
    const input='ns='+ns+';s=VSF.PLC.'+entry+'.Input16'
    const status=await bounded(session.write({nodeId:input,attributeId:ua.AttributeIds.Value,
      value:{value:{dataType:ua.DataType.Boolean,value:true}}}),'OPC UA write')
    assert.ok(status.isGood(),status.toString())
    const request=pdu=>modbus(mb.address().port,pdu)
    assert.equal((await request('0327100001')).toString('hex'),'03020001')
    await line.tick()
    assert.equal((await tag(entry,'I'))[16],true)
    assert.equal((await request('0527200000')).toString('hex'),'0527200000')
    assert.equal(await read(input),false)
    await line.tick()
    assert.equal((await tag(entry,'I'))[16],false)
    const vin=await verifyVehicle({line,mes,entry,tag,prefix,messages,
      readModbus:async()=>(await request('0303e80018')).toString('ascii',24,50).replace(/\0+$/,''),
      readOrder:async id=>(await db.query('SELECT data FROM vsf_orders WHERE id=$1',[id])).rows[0].data})
    console.log('PASS PostgreSQL + Rust TCP + Modbus + MQTT + OPC UA',vin)
  }finally{
    const failures=[]
    for(const stop of cleanup.reverse()){
      try{await bounded(Promise.resolve(stop()),'cleanup',5000)}catch(e){failures.push(e)}
    }
    if(failures.length)throw new AggregateError(failures,'Integration cleanup failed')
  }
}

export async function verifyVehicle({line,mes,entry,tag,prefix,messages,readModbus,readOrder}){
  const id=await mes.command({action:'plan',model:'E2E',entry,target:1,seconds:1})
  await mes.command({action:'start',id})
  await mes.command({action:'line-start'})
  await line.tick()
  const vin=line.units.get(entry).car
  assert.ok(vin)
  assert.equal(await readModbus(),vin)
  const seen=new Set()
  for(let i=0;i<240&&!line.completed;i++){
    for(const u of line.units.values()){
      if(u.car===vin&&!seen.has(u.id)){
        assert.equal(await tag(u.id,'VIN'),vin)
        assert.equal(await tag(u.id,'Online'),true)
        seen.add(u.id)
      }
      for(const d of u.devices){
        if(d.result?.vin===vin&&!d.result.ok&&!d.waiting&&u.car===vin)
          line.command({type:'retry',id:u.id,version:line.version,kind:d.config.kind})
      }
    }
    for(const item of line.waitingSignOff()){
      assert.equal(await tag(item.station,'SignOffReady'),true)
      await mes.command({action:'sign-off',...item})
    }
    if(!line.completed){await delay(100);await line.tick()}
  }
  assert.equal(seen.size,3)
  assert.equal(line.completed,1)
  assert.equal(await tag('demo-2','VIN'),'')
  const order=await readOrder(id)
  assert.equal(order.completed,1)
  assert.equal(order.cars[0].id,vin)
  assert.ok(order.cars[0].done)
  for(let i=0;i<60&&!messages.some(m=>m.topic===prefix+'/line'&&m.data.completed===1);i++)await delay(50)
  assert.ok(messages.some(m=>m.topic===prefix+'/line'&&m.data.completed===1))
  for(const station of seen){
    assert.ok(messages.some(m=>m.data.id===station&&m.data.vin===vin))
    const visit=order.cars[0].path.find(v=>v.id===station)
    assert.ok(visit.attempts.length)
    const events=messages.filter(m=>m.data.station===station&&m.topic.includes('/result/'))
    assert.deepEqual(events.map(({data})=>({...data.result,kind:data.kind})),visit.attempts)
  }
  return vin
}
