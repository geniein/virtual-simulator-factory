import {Faults,faultApi} from './faults.js'
import {Mes,mesApi} from './mes.js'
import {monitor} from './wire.js'
import {launchDevice} from './equipment.js'
import {Line} from './plc/line.js'
import {PlcLink} from './plc/link.js'
import {layoutApi,mountSocket} from './flow-api.js'
import {startPLC} from './modbus.js'
import {directPorts} from './direct.js'
import {journal,forwardResults} from './bridge.js'
import {startDevices} from './tcp.js'
import net from 'node:net'
import http from 'node:http'
import {readFileSync} from 'node:fs'
import {setTimeout as wait} from 'node:timers/promises'
import pg from 'pg'
import {parse,session,frame} from './protocol.js'

const env=process.env,host='127.0.0.1'
const page=readFileSync('index.html')
const feed=journal()
const db=process.argv.includes('--demo')?null:new pg.Pool({
  connectionString:env.DATABASE_URL||'postgres://vsf:vsf@127.0.0.1:5433/vsf',
  connectionTimeoutMillis:3000, statement_timeout:4000
})
if(db)db.on('error',console.error)
const link=new PlcLink()
const wire=process.argv.includes('--wire')?monitor():null
const line=new Line(undefined,c=>launchDevice(c,false,null,wire))
line.wire=wire
line.running=false
const layout=await layoutApi(db,line)
const mes=mesApi(await new Mes(line,db).init())
const faults=await new Faults(line,db).init()
const faultHandler=faultApi(faults)
const transmit=process.argv.includes('--tcp')?await directPorts(wire):()=>{}
if(process.argv.includes('--tcp')){
  const plc=await startPLC(line,wire?0:1502)
  if(wire)await wire.listen('modbus',1502,plc.address().port)
}
if(process.argv.includes("--opcua")||process.argv.includes('--opcua-rust')){
  const {installed,startRustOpcua}=await import('./plc/opcua/bridge.js')
  const useRust=process.argv.includes('--opcua-rust')||installed()
  if(!useRust)console.warn('Rust OPC UA 빌드 없음 · Node.js 호환 서버 사용')
  const start=useRust?startRustOpcua:(await import('./opcua.js')).startOpcua
  const stop=await start(line,4840,wire)
  const shutdown=async()=>{try{await stop()}finally{process.exit(0)}}
  process.once("SIGINT",shutdown)
  process.once("SIGTERM",shutdown)
}
if(process.argv.includes('--mqtt')){
  const stopMqtt=(await import('./mqtt.js')).startMqtt(line)
  process.once('exit',stopMqtt)
}
forwardResults(line,feed,transmit)

// Explicit external inputs are read-only. They never issue work or move a simulated VIN.
if(env.TOOL_HOST){
  const source='live:'+env.TOOL_HOST+':'+env.TOOL_PORT
  const station=env.TOOL_STATION||'external'
  if(!Number(env.TOOL_PORT))throw Error('Check TOOL_PORT')
  if(db)await db.query(`CREATE TABLE IF NOT EXISTS tightening_results (
    seq bigserial PRIMARY KEY, source text NOT NULL, event_key text UNIQUE NOT NULL,
    received_at timestamptz DEFAULT now(), result jsonb NOT NULL, raw text NOT NULL)`)
  async function save(raw){
    const result=parse(raw,station)
    if(db){
      const key=JSON.stringify([source,station,result.channel,result.id,result.deviceTime])
      const inserted=await db.query('INSERT INTO tightening_results(source,event_key,result,raw) VALUES ($1,$2,$3,$4) ON CONFLICT(event_key) DO NOTHING',[source,key,result,raw])
      if(!inserted.rowCount)return
    }
    feed.publish('vsf/open-protocol','live',{...result,mid:'0061',raw})
  }
  void (async()=>{
    let delay=1000
    while(true){
      const socket=net.connect({host:env.TOOL_HOST,port:Number(env.TOOL_PORT)})
      socket.setTimeout(30000,()=>socket.destroy())
      let heartbeat
      try{
        await session(socket,save,()=>{
          delay=1000
          heartbeat=setInterval(()=>socket.write(frame('9999')),8000)
        })
      }catch(error){console.error(station,error.message)}
      finally{clearInterval(heartbeat);socket.destroy()}
      await wait(delay)
      delay=Math.min(delay*2,30000)
    }
  })()
}
if(env.HR_ROLE||env.VS_ROLE)await startDevices({},db,()=>{},env,feed.publish)
faults.start()
line.run()
process.once('exit',()=>line.close())
link.connect(Number(env.PLC_PORT||4600))
const port=Number(env.PORT||3100)
const server=http.createServer((req,res)=>{
  if(req.url.split('?')[0]==='/api/wire'){
    if(!wire)return res.writeHead(503).end(JSON.stringify({error:'서버를 --wire 옵션으로 실행하세요.'}))
    return wire.api(req,res)
  }
  if(req.url==='/api/mes'||req.url.startsWith('/api/mes?'))return mes(req,res)
  if(req.url==='/api/faults'||req.url.startsWith('/api/faults?'))return faultHandler(req,res)
  if(req.url==='/api/flow')return layout(req,res)
  if(req.url==='/api/runtime'&&req.method==='GET'){
    res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'})
    return res.end(JSON.stringify({persistent:!!db}))
  }
  const [path,query]=req.url.split("?")
  if(req.method==='GET' && path==='/api/feed'){
    res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'})
    return res.end(JSON.stringify(feed.read(new URLSearchParams(query).get('cursor'))))
  }
  if(req.url==='/' && req.method==='GET'){
    res.setHeader('Content-Type','text/html; charset=utf-8')
    return res.end(page)
  }
  res.writeHead(404).end()
})
mountSocket(server,link,0,line)
server.listen(port,host,()=>console.log('http://'+host+':'+port))
