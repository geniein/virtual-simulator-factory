import test from 'node:test'
import assert from 'node:assert/strict'
import {Mes} from './mes.js'
import {Line} from './plc/line.js'
import {checkRework,validateFlow,reworkExample} from './flow-model.js'

test('NG route survives editor validation and requires equivalent inspection and dedicated entry',()=>{
  const graph=reworkExample()
  graph.edges[2].transport={type:'buffer',capacity:2}
  const saved=validateFlow(graph)
  assert.deepEqual(saved.edges[2],graph.edges[2])
  checkRework(saved)
  saved.edges.push({from:'demo-0',to:'demo-repair'})
  assert.throws(()=>checkRework(saved))
  saved.edges.pop()
  saved.nodes.at(-1).devices=[]
  assert.throws(()=>checkRework(saved))
})

test('occupied rework blocks a second NG and repair rounds survive MES reload',async()=>{
  let data
  const db={async query(sql,args){
    if(sql.startsWith('INSERT'))data=JSON.parse(args[1])
    return {rows:data?[{data:structuredClone(data)}]:[]}
  }}
  async function setup(){
    const line=new Line(()=>({close(){},link:{image:{online:true},write(mask,value,done){
      const I=Array.from({length:7},(_,i)=>Number(value>>BigInt(i)&1n))
      done({I,Q:[0,0,0,0,I[0]&&I[5]&&I[6]]})
    }}}),config=>({config,online:true,close(){},request(vin,job){
      this.result={vin,ok:config.kind!=='tightening',step:job.step,code:config.kind==='tightening'?'HIGH':null}
      job.record(this.result)
    }}))
    await line.deploy(validateFlow(reworkExample()),1)
    let t=0
    const mes=await new Mes(line,db,()=>t+=500).init()
    return {line,mes}
  }
  const {line,mes}=await setup()
  const id=await mes.command({action:'plan',model:'SUV',target:2,entry:'demo-0',seconds:.25})
  await mes.command({action:'start',id})
  for(let i=0;i<12;i++)await line.tick()
  const [a,b]=mes.quality().rows
  assert.equal(line.units.get('demo-repair').car,a.vin)
  assert.equal(line.units.get('demo-1').car,b.vin)
  assert.equal(line.units.get('demo-2').car,null)
  const cmd={...mes.quality().queue[0],version:1,action:'repair',note:'볼트 교체'}
  await assert.rejects(mes.command({...cmd,vin:b.vin}))
  await mes.command(cmd)
  const again=await setup()
  assert.equal(again.mes.quality().queue[0].waiting,false)
  await again.line.tick()
  const restart=await setup()
  assert.equal(restart.mes.quality().queue[0].waiting,true)
  await assert.rejects(restart.mes.command(cmd))
  await restart.mes.command({...cmd,round:1})
  const restored=await setup()
  assert.equal(restored.mes.quality().queue[0].waiting,false)
  assert.equal(restored.mes.quality(a.vin).car.path.at(-1).repairs.length,2)
  for(const m of [mes,again.mes,restart.mes,restored.mes])clearInterval(m.retry)
})
