import {watchScada} from './scada.js'
import {WebSocketServer} from 'ws'
import {validateFlow} from './flow-model.js'

export async function layoutApi(db,line){
  let memory={version:0,nodes:[],edges:[]}
  if(db){
    await db.query('CREATE TABLE IF NOT EXISTS vsf_layout (id integer PRIMARY KEY, version integer NOT NULL, graph jsonb NOT NULL)')
    await db.query('INSERT INTO vsf_layout VALUES(1,0,$1) ON CONFLICT DO NOTHING',[{nodes:[],edges:[]}])
  }
  if(line&&db){
    const {version,graph}=(await db.query('SELECT version,graph FROM vsf_layout WHERE id=1')).rows[0]
    await line.deploy(validateFlow(graph),version)
  }
  return async function layout(req,res){
    const respond=(status,data)=>res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(data))
    try{
      if(req.method==='GET'){
        if(!db)return respond(200,memory)
        const {version,graph}=(await db.query('SELECT version,graph FROM vsf_layout WHERE id=1')).rows[0]
        return respond(200,{version,...graph})
      }
      if(req.method!=='PUT'||req.headers['x-vsf']!=='1')return respond(405,{error:'허용되지 않은 요청'})
      let doc,graph
      try{
        const chunks=[]
        let size=0
        for await(const chunk of req){
          if((size+=chunk.length)>16000000)throw Error()
          chunks.push(chunk)
        }
        doc=JSON.parse(Buffer.concat(chunks))
        graph=validateFlow(doc)
        if(!Number.isInteger(doc.version))throw Error()
      }catch{return respond(400,{error:'레이아웃과 설비 이름을 확인하세요.'})}
      const save=async()=>db?(await db.query('UPDATE vsf_layout SET graph=$1, version=version+1 WHERE id=1 AND version=$2',[graph,doc.version])).rowCount:memory.version===doc.version
      let ok
      try{
        if(!line&&graph.nodes.some(n=>n.program))return respond(400,{error:'시뮬레이션 모드 전용'})
        ok=line?await line.deploy(graph,doc.version+1,save):await save()
      }catch(e){return respond(422,{error:e.message})}
      if(!ok)return respond(409,{error:'다른 화면에서 저장했습니다. 변경 내용을 확인하고 새로고침하세요.'})
      memory={...graph,version:doc.version+1}
      return respond(200,memory)
    }catch(error){console.error(error);respond(500,{error:'레이아웃 저장소 오류'})}
  }
}

export function watchPLC(ws,link,reserved,line){
  const send=data=>{if(ws.readyState===1&&ws.bufferedAmount<65536)ws.send(JSON.stringify(data))}
  const update=image=>send({...image,reserved})
  if(line){
    line.on('state',send)
    send(line.snapshot())
    ws.once('close',()=>line.off('state',send))
  }
  link.on('image',update)
  update(link.image)
  ws.on('error',()=>ws.terminate())
  ws.once('close',()=>link.off('image',update))
  ws.on('message',raw=>{
    let cmd
    try{cmd=JSON.parse(raw.toString())}catch{return}
    if(line&&cmd?.id){
      try{line.command(cmd)}catch(e){send({error:e.message})}
      return
    }
    const {index,value}=cmd||{}
    if(cmd?.type!=='write'||!Number.isInteger(index)||index<reserved||index>=64||typeof value!=='boolean')
      return send({error:'쓰기 불가 입력입니다.'})
    const mask=1n<<BigInt(index)
    link.write(mask,value?mask:0n,image=>{if(!image)send({error:'PLC 쓰기에 실패했습니다.'})})
  })
}
// The editor needs counts and deployment events, not every PLC input image.
export function watchDeployment(ws,line){
  function send(){
    if(ws.readyState!==1||ws.bufferedAmount>65536)return
    const units=[...line.units.values()],devices=units.flatMap(u=>u.devices)
    const wip=units.filter(u=>u.car).length+[...line.lanes.values()].reduce((n,l)=>n+l.queue.length,0)
    ws.send(JSON.stringify({
      version:line.version,progress:line.deployment,running:line.running,wip,
      orders:!!line.mes?.orders.some(o=>o.status==='running'&&o.cars.length<o.target),
      stations:units.length,online:units.filter(u=>u.link.image.online).length,
      devices:devices.length,connected:devices.filter(d=>d.online).length,
      faults:units.filter(u=>u.link.image.fault).length,signOff:units.some(u=>u.signOffReady)
    }))
  }
  line.on('deployment',send)
  const timer=setInterval(send,1000).unref()
  ws.once('close',()=>{clearInterval(timer);line.off('deployment',send)})
  ws.on('error',()=>ws.terminate())
  send()
}
export function mountSocket(server,link,reserved,line){
  const hub=new WebSocketServer({noServer:true,maxPayload:512})
  server.on('upgrade',(req,socket,head)=>{
    const scada=line&&req.url==='/ws/scada'
    const deployment=line&&req.url==='/ws/deploy'
    if((!scada&&!deployment&&req.url!=='/ws/plc')||req.headers.origin!=='http://'+req.headers.host||
      !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host))return socket.destroy()
    hub.handleUpgrade(req,socket,head,ws=>deployment?watchDeployment(ws,line):scada?watchScada(ws,line,link):watchPLC(ws,link,reserved,line))
  })
}
