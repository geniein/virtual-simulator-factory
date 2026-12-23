import test from 'node:test'
import assert from 'node:assert/strict'
import {planRecipes,complete} from './recipes.js'
import {Mes} from './mes.js'
import {Line} from './plc/line.js'
import {lineExample} from './flow-model.js'

test('spec overrides model, fixed preset overrides sequence and invalid IDs fail',()=>{
  assert.deepEqual(planRecipes('EV',['기본형','검정 / 고급형','Blue']).map(r=>r.count),[4,6,8])
  assert.equal(planRecipes('SUV',[])[0].id,'basic')
  assert.equal(planRecipes('SUV',['전기차'],'premium')[0].id,'premium')
  assert.throws(()=>planRecipes('SUV',[],'missing'))
  assert.ok(!complete({step:1,count:4,ok:true}))
  assert.ok(!complete({step:4,count:4,ok:false}))
  assert.ok(complete({step:4,count:4,ok:true}))
  assert.ok(complete({ok:true}))
})

test('reload mid-cycle keeps recipe, attempts and next bolt number for the current VIN',async()=>{
  const db={async query(sql,args){
    if(sql.startsWith('INSERT'))this.saved=JSON.parse(args[1])
    return {rows:this.saved?[{data:structuredClone(this.saved)}]:[]}
  }}
  async function setup(){
    const line=new Line(async()=>({link:{image:{online:true}},close(){}}),
      async config=>({config,online:true,close(){}}))
    const g=lineExample(true)
    g.nodes=[g.nodes[1]]
    g.edges=[]
    await line.deploy(g,1)
    return {line,mes:await new Mes(line,db).init(),u:line.units.get('demo-1')}
  }
  const {line,mes,u}=await setup()
  const id=await mes.command({action:'plan',entry:u.id,model:'SUV',recipe:'premium',target:1,seconds:1})
  await mes.command({action:'start',id})
  await mes.before()
  for(const [step,ok] of [[1,true],[2,false]]){
    const job=mes.jobFor(u,'tightening')
    job.record({vin:u.car,ok,step,count:job.recipe.count})
  }
  await mes.flush()
  const resumed=await setup()
  const job=resumed.mes.jobFor(resumed.u,'tightening')
  assert.equal(job.step,2)
  assert.equal(job.recipe.torque,30)
  assert.equal(resumed.u.devices[0].result.ok,false)
  assert.equal(resumed.mes.view(id).vehicles[0].path[0].attempts.length,2)
  line.close()
  resumed.line.close()
})
