import {startPLC} from "./modbus.js"
import {directPorts} from './direct.js'
import {journal,nextTightening} from './bridge.js'
const feed=journal(), next=nextTightening()
import {startDevices} from './tcp.js'
import net from 'node:net'
import http from 'node:http'
import {readFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import pg from 'pg'
import {factory,cycle,changeOperation,receive} from './factory.js'
import {frame,decoder,mockResult,parse,session} from './protocol.js'

const env=process.env, live=!!env.TOOL_HOST
const direct=process.argv.includes('--tcp')
if(direct && (live || ['HR','VS'].some(id=>(env[id+'_ROLE']||'mock')!=='mock')))
  throw Error('--tcp requires simulated devices')
let transmit=()=>{}
const state=factory(live?'live':'simulation')
const source=live?'live:'+env.TOOL_HOST+':'+env.TOOL_PORT:'simulation'
const run=live?source:randomUUID()
const host='127.0.0.1'
const page=readFileSync('index.html')
const clients=new Set()
const packet=()=> 'data: '+JSON.stringify(state)+'\n\n'
let scheduled=false
function broadcast(){
  if(scheduled)return
  scheduled=true
  setTimeout(()=>{
    scheduled=false
    const data=packet()
    for(const res of clients) if(!res.write(data)) res.destroy()
  },80)
}

const db=process.argv.includes('--demo')?null:new pg.Pool({
  connectionString:env.DATABASE_URL||'postgres://vsf:vsf@127.0.0.1:5433/vsf',
  connectionTimeoutMillis:3000, statement_timeout:4000
})
state.persistent=!!db
if(db){
  db.on('error',console.error)
  await db.query(`CREATE TABLE IF NOT EXISTS tightening_results (
    seq bigserial PRIMARY KEY, source text NOT NULL, event_key text UNIQUE NOT NULL,
    received_at timestamptz DEFAULT now(), result jsonb NOT NULL, raw text NOT NULL)`)
  const {rows}=await db.query('SELECT result FROM tightening_results WHERE source=$1 ORDER BY seq DESC LIMIT 200',[source])
  for(const row of rows.reverse()) receive(state,row.result)
}
const seen=new Set()
async function save(s,raw){
  const r=parse(raw,s.id)
  const key=JSON.stringify([run,s.id,r.channel,r.id,r.deviceTime])
  if(db){
    const inserted=await db.query(`INSERT INTO tightening_results(source,event_key,result,raw)
      VALUES ($1,$2,$3,$4) ON CONFLICT(event_key) DO NOTHING`,[source,key,r,raw])
    if(!inserted.rowCount) return
  }else{
    if(seen.has(key))return
    seen.add(key)
    if(seen.size>5000)seen.delete(seen.values().next().value)
  }
  receive(state,r)
  transmit(s.id,raw)
  feed.publish("vsf/open-protocol",live?"live":"mock",{...r,mid:"0061",raw})
  broadcast()
}

const senders=new Map()
async function simulator(s){
  let id=0
  const server=net.createServer(socket=>{
    const decode=decoder()
    socket.on('error',console.error)
    socket.on('data',chunk=>{
      try{
        for(const raw of decode(chunk)){
          switch(raw.slice(4,8)){
            case '0001': socket.write(frame('0002','010001020103'+'VSF'.padEnd(25)));break
            case '0060':
              socket.write(frame('0005','0060'))
              senders.set(s.id,r=>{
                if(!s.pending)s.pending=mockResult(r,++id)
                socket.write(s.pending)
              })
              if(s.pending)socket.write(s.pending)
              break
            case '0062': s.pending=null;break
            case '9999': socket.write(frame('9999'));break
          }
        }
      }catch{socket.destroy()}
    })
  })
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,host,resolve))
  return server.address().port
}

async function connect(s,port){
  let delay=1000
  while(true){
    const socket=net.connect({host:live?env.TOOL_HOST:host,port})
    socket.setTimeout(30000,()=>socket.destroy())
    const heartbeat=setInterval(()=>{if(s.online) socket.write(frame('9999'))},8000)
    try{
      await session(socket,raw=>save(s,raw),()=>{
        s.online=true
        delay=1000
        broadcast()
      })
    }catch(error){console.error(s.id,error.message)}
    finally{
      clearInterval(heartbeat)
      socket.destroy()
      s.online=false
      broadcast()
    }
    await wait(delay)
    delay=Math.min(delay*2,30000)
  }
}
const simulateDevice=await startDevices(state,db,broadcast,env,(topic,mode,data)=>{
  transmit(topic==='vsf/barcode'?'HR':'VS',data.raw)
  feed.publish(topic,mode,data)
})
if(direct)transmit=await directPorts(simulateDevice)
if(direct)await startPLC(state,next,simulateDevice)
const selected=state.stations.filter(s=>!live||s.id===(env.TOOL_STATION||'TR-01'))
if(!selected.length || (live && !Number(env.TOOL_PORT)))throw Error('Check TOOL_STATION and TOOL_PORT')
for(const s of selected){
  s.configured=true
  connect(s,live?Number(env.TOOL_PORT):await simulator(s))
}
function runCycle(step=false){
  cycle(state,r=>senders.get(r.station)(next.apply(r)),simulateDevice,step)
  broadcast()
}
if(!live){
  state.cycleMs=Number(env.CYCLE_MS||3000)
  if(!Number.isInteger(state.cycleMs)||state.cycleMs<500||state.cycleMs>60000)throw Error('CYCLE_MS: 500–60000')
  if(!changeOperation(state,env.SIM_MODE||'auto'))throw Error('Check SIM_MODE and mock device roles')
  setInterval(()=>{if(!state.paused && state.operation!=='manual')runCycle()},state.cycleMs)
}
const port=Number(env.PORT||3100)
http.createServer((req,res)=>{
  if(!live && req.method==='POST' && req.headers['x-vsf']==='1' && req.url.startsWith('/simulation/')){
    const action=req.url.slice('/simulation/'.length)
    if(action==='step'){
      if(state.operation!=='manual'||state.paused)return res.writeHead(409).end()
      runCycle(true)
    }else if(!changeOperation(state,action))return res.writeHead(400).end()
    broadcast()
    return res.writeHead(204).end()
  }
  const [path,query]=req.url.split("?")
  if(req.method==='GET' && path==='/api/feed'){
    res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'})
    return res.end(JSON.stringify(feed.read(new URLSearchParams(query).get('cursor'))))
  }
  if(req.method==='POST' && req.headers['x-vsf']==='1' && ['/mock/OK','/mock/NOK'].includes(req.url)){
    if(live || state.paused || !state.stations[0].online || !next.queue(req.url==='/mock/OK'))
      return res.writeHead(409).end('TR-01 unavailable or test pending')
    return res.writeHead(202).end('Queued for next TR-01 cycle')
  }
  if(req.method==="POST" && req.headers["x-vsf"]==="1" && /^\/mock\/(HR|VS)$/.test(req.url)){
    res.writeHead(simulateDevice(req.url.slice(6))===undefined?409:204).end()
    return
  }
  if(req.url==='/events'){
    res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'})
    clients.add(res)
    res.on('close',()=>clients.delete(res))
    return res.write(packet())
  }
  if(req.url==='/api/state'){
    res.setHeader('Content-Type','application/json')
    return res.end(JSON.stringify(state))
  }
  if(req.url==='/' && req.method==='GET'){
    res.setHeader('Content-Type','text/html; charset=utf-8')
    return res.end(page)
  }
  if(!live && req.method==='POST' && req.headers['x-vsf']==='1' && ['/pause','/resume'].includes(req.url)){
    state.paused=req.url==='/pause'
    broadcast()
    return res.end()
  }
  res.writeHead(404).end()
}).listen(port,host,()=>console.log('http://'+host+':'+port))
