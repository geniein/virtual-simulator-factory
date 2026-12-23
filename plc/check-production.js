import {journal,forwardResults} from '../bridge.js'
// Exercise the production handlers and real Rust children, without requiring a database.
import assert from 'node:assert/strict'
import {Readable,duplexPair} from 'node:stream'
import {setTimeout as delay} from 'node:timers/promises'
import {WebSocket} from 'ws'
import {build} from 'esbuild'
import {createRequire} from 'node:module'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {Line} from './line.js'
import {boot} from './station.js'
import {launchDevice} from '../equipment.js'
import {lineExample} from '../flow-model.js'
import {insert} from '../editor-model.js'
import {layoutApi} from '../flow-api.js'
import {Mes,mesApi} from '../mes.js'
import {watchScada} from '../scada.js'

const tcp=process.argv.includes('--tcp')
const transport=process.argv.includes('--transport')
const line=new Line(p=>boot(p,!tcp),c=>launchDevice(c,!tcp))
line.running=false
const feed=journal(),framesOut=[]
forwardResults(line,feed,(channel,raw)=>framesOut.push({channel,raw}))
const layout=await layoutApi(null,line)
const api=mesApi(await new Mes(line).init())
async function call(handler,body,url='/api/mes'){
  const req=Readable.from([Buffer.from(JSON.stringify(body||{}))])
  Object.assign(req,{url,method:body?(handler===layout?'PUT':'POST'):'GET',headers:{'x-vsf':'1'}})
  let status,result
  await handler(req,{writeHead(code){status=code;return this},end(s){result=JSON.parse(s)}})
  assert.equal(status,200,result?.error)
  return result
}
const bundle=await build({entryPoints:['Scada.jsx'],bundle:true,platform:'node',format:'cjs',write:false,packages:'external'})
const mod={}
new Function('module','require','location',bundle.outputFiles[0].text)(mod,createRequire(import.meta.url),{hash:'#scada'})
const {mergeFrame,ScadaPanel}=mod.exports
const [a,b]=duplexPair()
const client=new WebSocket(null,undefined,{}),server=new WebSocket(null,undefined,{})
client._isServer=false
client.setSocket(a,Buffer.alloc(0),{maxPayload:1e6})
server.setSocket(b,Buffer.alloc(0),{maxPayload:512})
const frames=[],moves=new Map()
client.on('message',raw=>{
  const frame=mergeFrame(frames.at(-1),JSON.parse(raw))
  frames.push(frame)
  for(const move of frame.moves)if(!moves.has(move.seq))moves.set(move.seq,{frame,move})
})
watchScada(server,line,{image:{online:false}})
const tick=async()=>{await line.tick();await delay(240)}
try{
  const {graph}=insert({nodes:[],edges:[]},lineExample(true),{x:30,y:30})
  if(transport){
    graph.edges[0].transport={type:'conveyor',length:1,speed:0.5,capacity:3}
    graph.edges[1].transport={type:'buffer',capacity:3}
  }
  await call(layout,{version:0,...graph},'/api/flow')
  const entry=graph.nodes[0].id
  const units=[...line.units.values()]
  const processes=units.flatMap(u=>[u,...u.devices])
  assert.equal(new Set(processes.map(p=>p.pid)).size,6)
  for(const p of processes)process.kill(p.pid,0)
  if(tcp)assert.equal(new Set(processes.map(p=>p.port)).size,6)
  const sequence=['White','Blue']
  const {id}=await call(api,{action:'plan',model:'SUV',target:2,sequence,seconds:1,entry,start:Date.now()+1000})
  await call(api,{action:'start',id})
  await tick()
  assert.ok(units.every(u=>!u.car))
  await call(api,{action:'line-start'})
  await tick()
  assert.ok(units.every(u=>!u.car))
  for(let i=0;i<80&&line.completed<2;i++){
    await tick()
    const status=await call(api,null,'/api/mes?id='+id)
    for(const item of status.signOff){
      assert.equal(status.orders[0].completed,line.completed)
      assert.ok(status.orders[0].wip>0)
      const before=line.completed
      await tick()
      assert.equal(line.completed,before)
      assert.equal(frames.at(-1).stations[item.station].state,'SIGN OFF 대기')
      assert.equal(frames.at(-1).stations[item.station].car,item.vin)
      await call(api,{action:'sign-off',...item})
      assert.equal(line.completed,before+1)
      await delay(10)
    }
    for(const u of units)for(const d of u.devices){
      if(d.result?.vin===u.car&&!d.result.ok)
        line.command({type:'retry',id:u.id,version:1,kind:d.config.kind})
    }
  }
  const report=await call(api,null,'/api/mes?id='+id)
  assert.equal(report.orders[0].status,'done')
  assert.deepEqual(new Set(framesOut.map(f=>f.channel)),new Set(['OP','HR','VS']))
  assert.ok(framesOut.filter(f=>f.channel==='OP').every(f=>f.raw.slice(4,8)==='0061'))
  for(const {payload} of feed.read().events){
    assert.ok(graph.nodes.some(n=>n.id===payload.station))
    assert.ok(report.vehicles.some(car=>car.id===payload.vin))
    assert.ok(payload.raw)
  }
  assert.equal(frames.at(-1).completed,2)
  assert.equal(moves.size,transport?0:4)
  for(const n of graph.nodes)assert.equal(frames.at(-1).stations[n.id].lastTransfer.car,report.vehicles[1].id)
  assert.equal(frames.at(-1).stations[graph.nodes[2].id].lastTransfer.target,'출고')
  assert.deepEqual(report.vehicles.map(c=>c.spec),sequence)
  for(const car of report.vehicles){
    assert.deepEqual(car.path.filter(p=>p.position==null).map(p=>p.id),graph.nodes.map(n=>n.id))
    if(transport){
      const visits=car.path.filter(p=>p.position!=null)
      assert.equal(visits.length,2)
      assert.ok(visits[0].left-visits[0].at>=1990)
      for(const visit of visits){
        const frame=frames.find(f=>f.lanes.some(l=>l.id===visit.id&&l.queue.some(v=>v.vin===car.id)))
        assert.ok(frame)
        const html=renderToStaticMarkup(createElement(ScadaPanel,{frame,connected:true}))
        assert.ok(html.includes('data-vehicle="'+car.id+'"'))
      }
    }else{
      assert.deepEqual([...moves.values()].filter(x=>x.move.car===car.id).map(({move:{from,to}})=>({from,to})),graph.edges)
    }
    for(const p of car.path.filter(p=>p.position==null)){
      const result=p.results[0]
      assert.equal(result.vin,car.id)
      assert.ok(frames.some(f=>f.stations[p.id]?.devices.some(d=>d.result?.vin===car.id&&d.result.at===result.at&&d.result.ok)))
    }
  }
  for(const {frame,move} of moves.values()){
    const html=renderToStaticMarkup(createElement(ScadaPanel,{frame,connected:true}))
    assert.ok(html.includes('data-transfer="'+move.car+'"'))
    const vehicle=html.split('data-transfer="'+move.car+'"')[1]
    assert.ok(vehicle.includes('>'+move.car+'</text>'))
    assert.equal(frame.stations[move.to].vehicle.spec,report.vehicles.find(c=>c.id===move.car).spec)
  }
  console.log('PASS · 6 Rust processes / 2 scheduled VINs / 6 equipment results / 4 SCADA transfers / 2 manual sign-offs',transport?'conveyor + FIFO':'instant',tcp?'TCP':'pipe')
}finally{line.close();server.terminate();client.terminate()}
