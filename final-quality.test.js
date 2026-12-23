import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {Line} from './plc/line.js'
import {Mes} from './mes.js'
import {validateFlow} from './flow-model.js'
import {insert} from './editor-model.js'

test('assembly defers early, intermediate bolt and gate NG until final inspection; clean VIN bypasses Repair',async()=>{
  const sample=JSON.parse(readFileSync('examples/assembly-20.json'))
  const graph=insert({nodes:[],edges:[]},validateFlow(sample),{x:0,y:0}).graph
  const line=new Line(()=>({close(){},link:{image:{online:true},write(mask,value,done){
    const I=Array.from({length:10},(_,i)=>Number(value>>BigInt(i)&1n))
    done(this.image={online:true,I,Q:[0,1,1,1,I[0]&&I[5]&&I[6]]})
  }}}),config=>({config,online:true,close(){},request(vin,job){
    const station=[...line.units.values()].find(u=>u.devices.includes(this))
    const pos=station.name.slice(0,2),bolt=config.kind==='tightening'
    const fail=vin.endsWith('-1')&&(pos==='01'||pos==='11'&&bolt&&job.step===2||pos==='19'&&config.kind==='vision')
    this.result={vin,ok:!fail,code:fail?'NG':null,...(bolt?{step:job.step,count:job.recipe.count}:{})}
    job.record(this.result)
  }}))
  let now=0
  line.clock=()=>now
  await line.deploy(graph,1)
  const mes=await new Mes(line,null,()=>now).init()
  const id=await mes.command({action:'plan',model:'SUV',target:2,entry:graph.nodes[0].id,seconds:1})
  await mes.command({action:'start',id})
  for(let i=0;i<120;i++){now+=1000;await line.tick()}
  const [bad,good]=mes.view(id).vehicles
  const item=mes.quality().queue[0]
  assert.deepEqual(mes.quality().rows.map(r=>r.verdict),['NG · 수리 필요','OK'])
  assert.equal(item.vin,bad.id)
  assert.deepEqual(item.defects.map(d=>d.name.slice(0,2)),['01','11','19'])
  const join=bad.path.find(p=>p.name.startsWith('11')).attempts
  assert.deepEqual(join.filter(r=>r.kind==='tightening').map(r=>r.step),[1,2,3,4,5,6])
  assert.equal(join.length,8)
  assert.equal(line.waitingSignOff()[0].vin,good.id)
  assert.equal(good.path.some(p=>p.name.includes('REPAIR')),false)
  const cmd={action:'repair',version:1,...item,note:'수리 확인'}
  await assert.rejects(mes.command({...cmd,confirmed:[0,1]}))
  await assert.rejects(mes.command({action:'sign-off',version:1,station:item.station,vin:item.vin}))
  await mes.command({...cmd,confirmed:[0,1,2]})
  await mes.command({action:'sign-off',...line.waitingSignOff()[0]})
  for(let i=0;i<4;i++)await line.tick()
  assert.equal(line.waitingSignOff()[0].vin,bad.id)
  await mes.command({action:'sign-off',...line.waitingSignOff()[0]})
  assert.equal(line.completed,2)
  assert.equal(mes.quality().rows[0].verdict,'NG · 수리 완료')
  assert.equal(bad.path.at(-2).repairs[0].confirmed.length,3)
})
