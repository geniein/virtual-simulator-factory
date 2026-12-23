import {connect} from 'mqtt'

// No retained VINs. Re-send the current layout and state on connect and every 10s.
export function publishLine(line,client,prefix='vsf'){
  const last=new Map()
  const root=u=>prefix+'/'+[u.factory,u.lineName,u.group,u.id].map(encodeURIComponent).join('/')
  function send(topic,data,force=false){
    if(!client.connected)return
    const json=JSON.stringify(data)
    if(!force&&last.get(topic)===json)return
    if(!force)last.set(topic,json)
    client.publish(topic,JSON.stringify({...data,at:new Date().toISOString()}),{qos:0,retain:false})
  }
  let units
  function state(){
    if(!client.connected)return
    const all=[...line.units.values()]
    if(units!==line.units){last.clear();units=line.units}
    send(prefix+'/line',{version:line.version,running:line.running,emergency:line.emergency,
      completed:line.completed,stations:all.map(u=>root(u))})
    for(const u of all){
      const {online,I,Q,fault}=u.link.image
      send(root(u)+'/state',{id:u.id,name:u.name,factory:u.factory,line:u.lineName,group:u.group,
        vin:u.car,enabled:u.enabled,online,I,Q,fault,interlock:line.blocked(u),
        signOffReady:u.signOffReady,devices:u.devices.map(d=>({kind:d.config.kind,online:d.online,waiting:!!d.waiting}))})
    }
  }
  function result({station,kind,result}){
    const u=line.units.get(station)
    if(u)send(root(u)+'/result/'+kind,{station,kind,result},true)
  }
  function refresh(){last.clear();state()}
  const timer=setInterval(refresh,10000).unref()
  line.on('state',state)
  line.on('result',result)
  client.on('connect',refresh)
  state()
  return ()=>{
    clearInterval(timer)
    line.off('state',state)
    line.off('result',result)
    client.off('connect',refresh)
  }
}
export function startMqtt(line){
  const client=connect(process.env.MQTT_URL||'mqtt://127.0.0.1:1883',{
    username:process.env.MQTT_USER,password:process.env.MQTT_PASSWORD,
    reconnectPeriod:3000,queueQoSZero:false,connectTimeout:5000})
  client.on('error',e=>console.error('MQTT',e.code||'연결 확인'))
  client.on('connect',()=>console.log('MQTT 연결 · vsf/#'))
  const stop=publishLine(line,client)
  return ()=>{stop();client.end(true)}
}
