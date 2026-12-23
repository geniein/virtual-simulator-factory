import test from 'node:test'
import assert from 'node:assert/strict'
import {Mes} from './mes.js'
import {Line} from './plc/line.js'
import {lineExample} from './flow-model.js'

const plan={action:'plan',model:'SUV',entry:'demo-0',target:2,seconds:1}
async function setup(db){
  let now=100
  const line=new Line(()=>{
    const link={image:{online:true},write(mask,value,done){
      const I=Array.from({length:7},(_,i)=>Number(value>>BigInt(i)&1n))
      done({I,Q:[0,0,0,0,I[0]&&I[5]&&I[6]]})
    }}
    return {link,manual:0n,enabled:true,car:null,close(){}}
  })
  await line.deploy(lineExample(),1)
  const mes=await new Mes(line,db,()=>now).init()
  return {line,mes,tick:async (ms=250)=>{now+=ms;await line.tick()
    for(const item of line.waitingSignOff())await mes.command({action:'sign-off',...item})
  }}
}
test('schedule, exclusive work order, pause drains WIP and resume reaches exact target',async()=>{
  const {line,mes,tick}=await setup()
  const id=await mes.command({...plan,start:1000})
  const second=await mes.command(plan)
  await mes.command({id,action:'start'})
  await assert.rejects(mes.command({id:second,action:'start'}))
  assert.throws(()=>line.command({id:plan.entry,version:1,type:'feed'}))
  await tick(899)
  assert.equal(mes.view(id).vehicles.length,0)
  await tick(1)
  await assert.rejects(line.deploy({nodes:[],edges:[]},2))
  await mes.command({id,action:'pause'})
  await tick();await tick();await tick(3000)
  assert.equal(mes.view(id).vehicles.length,1)
  assert.equal(line.completed,1)
  await mes.command({id,action:'start'})
  for(let i=0;i<10;i++)await tick()
  const {orders,vehicles}=mes.view(id)
  assert.equal(orders.find(o=>o.id===id).status,'done')
  assert.equal(line.completed,2)
  assert.deepEqual(vehicles[1].path.map(p=>p.id),['demo-0','demo-1','demo-2'])
  assert.ok(vehicles.every(c=>c.done&&c.path.every(p=>p.left>=p.at)))
})
test('blocked entry, minimum takt and manual vehicle exclusion',async()=>{
  const {line,mes,tick}=await setup()
  line.command({id:plan.entry,type:'feed',version:1})
  const id=await mes.command(plan)
  await mes.command({id,action:'start'})
  const enable=value=>line.command({id:plan.entry,type:'enable',version:1,value})
  enable(false)
  await tick(2000)
  enable(true)
  await tick();await tick();await tick(999)
  assert.equal(mes.view(id).vehicles.length,1)
  await tick(1)
  assert.equal(mes.view(id).vehicles.length,2)
  assert.equal(mes.view(id).orders[0].completed,0)
  await tick()
  assert.equal(mes.view(id).orders[0].completed,1)
  assert.equal(line.completed,2)
})
test('restart restores WIP once and pauses further releases',async()=>{
  const rows=new Map()
  const db={async query(sql,args){
    if(sql.startsWith('INSERT'))rows.set(args[0],{data:JSON.parse(args[1])})
    return {rows:[...rows.values()]}
  }}
  const first=await setup(db)
  const id=await first.mes.command(plan)
  await first.mes.command({id,action:'start'})
  await first.tick()
  const {mes,line,tick}=await setup(db)
  assert.equal(line.units.get('demo-1').car,mes.view(id).vehicles[0].id)
  await tick(2000);await tick()
  const [o]=mes.view(id).orders
  assert.deepEqual([o.status,o.issued,o.completed],['paused',1,1])
})

test('MES API registers plans, validates requests and rejects a cyclic route',async()=>{
  const {mes,line}=await setup()
  const {mesApi}=await import('./mes.js')
  const {Readable}=await import('node:stream')
  const call=async body=>{
    const req=Readable.from([Buffer.from(JSON.stringify(body||{}))])
    req.method=body?'POST':'GET'
    req.url='/api/mes'
    req.headers={'x-vsf':'1'}
    let code,data
    await mesApi(mes)(req,{writeHead(status){code=status;return this},end(raw){data=JSON.parse(raw)}})
    return {code,data}
  }
  assert.equal((await call({...plan,target:-1})).code,400)
  const {data:{id}}=await call(plan)
  assert.equal((await call()).data.orders[0].id,id)
  const graph=lineExample()
  graph.edges.push({from:'demo-2',to:'demo-1'})
  await line.deploy(graph,2)
  assert.equal((await call({action:'start',id})).code,400)
})
