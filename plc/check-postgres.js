// Real PostgreSQL and loopback TCP only. No fallback to memory or pipes.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {Readable} from 'node:stream'
import {setTimeout as delay} from 'node:timers/promises'
import pg from 'pg'
import {Line} from './line.js'
import {layoutApi} from '../flow-api.js'
import {lineExample} from '../flow-model.js'
import {Mes} from '../mes.js'
import {Faults} from '../faults.js'

const schema='vsf_test_'+randomUUID().replaceAll('-','')
const config={connectionString:process.env.DATABASE_URL||'postgres://vsf:vsf@127.0.0.1:5433/vsf',connectionTimeoutMillis:4000,statement_timeout:6000}
const admin=new pg.Client(config)
let created=false
async function run(check){
  const db=new pg.Client(config)
  const line=new Line()
  line.running=false
  await db.connect()
  try{
    await db.query('SET search_path TO '+schema)
    assert.equal((await db.query('SELECT current_schema() AS name')).rows[0].name,schema)
    const layout=await layoutApi(db,line)
    const mes=await new Mes(line,db).init()
    const faults=await new Faults(line,db).init()
    await check({db,line,layout,mes,faults})
    await faults.flush()
    assert.ok(!faults.storageError)
  }finally{
    clearInterval(line.mes?.retry)
    line.close()
    await db.end()
  }
}
const graph=lineExample(true)
graph.edges[0].transport={type:'conveyor',length:1,speed:1,capacity:2}
graph.edges[1].transport={type:'buffer',capacity:2}
const entry=graph.nodes[0].id
let id,vin,alarmId
try{
  await admin.connect()
  console.log('PostgreSQL',(await admin.query('SHOW server_version')).rows[0].server_version)
  await admin.query('CREATE SCHEMA '+schema)
  created=true
  await run(async({db,line,layout,mes,faults})=>{
    const req=Readable.from([Buffer.from(JSON.stringify({...graph,version:0}))])
    Object.assign(req,{headers:{'x-vsf':'1'},method:'PUT'})
    let status,result
    await layout(req,{writeHead(n){status=n;return this},end(s){result=JSON.parse(s)}})
    assert.equal(status,200,result.error)
    const processes=[...line.units.values()].flatMap(u=>[u,...u.devices])
    assert.equal(processes.length,6)
    assert.equal(new Set(processes.map(p=>p.port)).size,6)
    assert.ok(processes.every(p=>p.port>0))
    const target='plc:'+entry
    await faults.command({action:'inject',target,version:1,code:'CPU_STOP'})
    alarmId=faults.active.get(target).id
    await faults.command({action:'ack',id:alarmId})
    await faults.command({action:'recover',target,version:1})
    await faults.flush()
    id=await mes.command({action:'plan',model:'TEST',entry,target:1,seconds:1,sequence:['Blue']})
    await mes.command({action:'start',id})
    await mes.command({action:'line-start'})
    await line.tick()
    vin=line.units.get(entry).car
    assert.ok(vin)
    const {rows}=await db.query('SELECT data FROM vsf_orders WHERE id=$1',[id])
    assert.equal(rows[0].data.cars[0].id,vin)
    console.log('PASS · deployment, six TCP ports, alarm ACK and MES WIP saved')
  })
  await run(async({line,mes,faults})=>{
    assert.equal(line.version,1)
    assert.equal(line.units.size,3)
    assert.equal(line.lanes.size,2)
    assert.equal(line.units.get(entry).car,vin)
    const alarm=faults.history.find(a=>a.id===alarmId)
    assert.ok(alarm.raised&&alarm.ack&&alarm.cleared)
    assert.equal(mes.view(id).orders[0].status,'paused')
    await mes.command({action:'start',id})
    await mes.command({action:'line-start'})
    for(let i=0;i<100&&!line.completed;i++){
      await line.tick()
      for(const u of line.units.values())for(const d of u.devices){
        if(d.result?.vin===u.car&&!d.result.ok)line.command({type:'retry',id:u.id,version:1,kind:d.config.kind})
      }
      for(const item of line.waitingSignOff())await mes.command({action:'sign-off',...item})
      await delay(220)
    }
    assert.equal(line.completed,1)
    console.log('PASS · new DB session and Rust processes restored WIP, alarms and routing')
  })
  await run(async({mes})=>{
    const {orders,vehicles}=mes.view(id)
    assert.equal(orders[0].status,'done')
    assert.equal(orders[0].completed,1)
    assert.equal(vehicles.length,1)
    assert.equal(vehicles[0].id,vin)
    assert.equal(vehicles[0].spec,'Blue')
    assert.equal(vehicles[0].path.length,5)
    assert.equal(vehicles[0].path.flatMap(p=>p.results||[]).filter(r=>r.ok&&r.vin===vin).length,3)
    console.log('PASS · persisted SIGN OFF, three inspection results and two transport records')
  })
  if(process.argv.includes('--e2e')){
    const {checkIntegration}=await import('./integration.js')
    await run(ctx=>checkIntegration(ctx,schema))
  }
}finally{
  try{
    if(created)await admin.query('DROP SCHEMA '+schema+' CASCADE')
  }finally{await admin.end()}
}
