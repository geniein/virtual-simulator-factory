import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {overview,watchScada} from './scada.js'
import {Line} from './plc/line.js'
import {lineExample} from './flow-model.js'
import {Mes} from './mes.js'

const shared={image:{online:false}}
function cpu(){
  const link={image:{online:true},write(mask,value,cb){
    const I=Array.from({length:64},(_,i)=>Number(value>>BigInt(i)&1n))
    cb(link.image={online:true,I,Q:[0,0,0,0,I[0]&&I[5]&&I[6]]})
  }}
  return {link,close(){link.image={online:false}}}
}
test('line controls preserve WIP, reset PLC state and execute ordered vehicle specifications',async()=>{
  let now=100
  const line=new Line(cpu)
  line.running=false
  await line.deploy(lineExample(),1)
  const mes=await new Mes(line,null,()=>now).init()
  const step=async()=>{
    now+=300
    await line.tick()
    for(const item of line.waitingSignOff())await mes.command({action:'sign-off',...item})
  }
  const id=await mes.command({action:'plan',entry:'demo-0',model:'SUV',sequence:['A','B'],target:3,seconds:0.25})
  await mes.command({id,action:'start'})
  await step()
  assert.equal(mes.view(id).vehicles.length,0)
  assert.throws(()=>line.command({id:'demo-0',type:'feed',version:1}))
  await mes.command({action:'line-start'})
  await step()
  const u=line.units.get('demo-1'),link=u.link,car=u.car
  assert.ok(car)
  assert.equal(overview(line,shared).stations['demo-1'].vehicle.spec,'A')
  await assert.rejects(mes.command({action:'line-reset'}))
  await mes.command({action:'line-stop'})
  await step()
  assert.equal(link.image.I[6],0)
  assert.equal(u.car,car)
  await mes.command({action:'line-reset'})
  assert.notEqual(link,u.link)
  assert.equal(line.running,false)
  assert.equal(u.car,car)
  await mes.command({action:'line-start'})
  for(let i=0;i<9;i++)await step()
  assert.equal(line.completed,3)
  assert.deepEqual(mes.view(id).vehicles.map(c=>c.spec),['A','B','A'])
  line.close()
})
test('SCADA rejects commands and only publishes committed layout versions without PLC source',async()=>{
  const line=new Line(cpu)
  const g=lineExample()
  await line.deploy(g,1)
  const sent=[]
  const ws=Object.assign(new EventEmitter(),{readyState:1,bufferedAmount:0,send(s){sent.push(JSON.parse(s))},close(code){this.code=code;this.emit('close')}})
  watchScada(ws,line,shared)
  assert.equal(sent[0].layout.nodes[0].program,undefined)
  g.nodes[0].name='draft'
  await line.deploy(g,2,async()=>false)
  line.publish()
  assert.equal(sent.at(-1).version,1)
  assert.notEqual(line.layout.nodes[0].name,'draft')
  assert.equal(sent.at(-1).layout,undefined)
  await line.deploy(g,2)
  assert.equal(sent.at(-1).layout.nodes[0].name,'draft')
  ws.emit('message','{"type":"feed","id":"demo-0","version":2}')
  assert.equal(ws.code,1008)
  assert.equal(line.units.get('demo-0').car,null)
  assert.equal(line.listenerCount('state'),0)
  line.close()
})
test('movement animation follows a matching VIN on a deployed edge only',async()=>{
  const {build}=await import('esbuild')
  const {createRequire}=await import('node:module')
  const {outputFiles}=await build({entryPoints:['Scada.jsx'],bundle:true,platform:'node',format:'cjs',write:false,packages:'external'})
  const mod={}
  new Function('module','require','location',outputFiles[0].text)(mod,createRequire(import.meta.url),{hash:'#scada'})
  const {mergeFrame,ScadaPanel}=mod.exports
  const line=new Line(cpu)
  await line.deploy(lineExample(),1)
  line.command({id:'demo-0',version:1,type:'feed'})
  const frame=mergeFrame(null,{...overview(line,shared),layout:line.layout})
  const load=createRequire(import.meta.url)
  const html=load('react-dom/server').renderToStaticMarkup(load('react').createElement(ScadaPanel,{frame,connected:true}))
  assert.match(html,/data-vehicle="CAR-00001"/)
  await line.tick()
  await line.tick()
  await line.tick()
  const parked=mergeFrame(null,{...overview(line,shared),layout:line.layout})
  const render=f=>load('react-dom/server').renderToStaticMarkup(load('react').createElement(ScadaPanel,{frame:f,connected:true}))
  assert.match(render(parked),/SIGN OFF 대기/)
  assert.equal(render(parked).match(/data-vehicle="CAR-00001"/g).length,1)
  await line.signOff(line.waitingSignOff()[0])
  assert.doesNotMatch(render(mergeFrame(parked,overview(line,shared))),/data-vehicle=/)
  assert.match(html,/읽기 전용/)
  assert.doesNotMatch(html,/저장 및 배포|재검사|차량 1대 투입|RESET/)
  line.close()
  const prev={version:1,layout:lineExample(),stations:{'demo-0':{car:'A'}}}
  const data={at:100,version:1,stations:{'demo-1':{car:'A'}}}
  assert.equal(mergeFrame(prev,data).moves.length,0)
  data.stations['demo-1'].arrival={from:'demo-0',to:'demo-1',car:'A',seq:1,at:100}
  const moving=mergeFrame(prev,data)
  assert.equal(mergeFrame(moving,{...data,at:350}).moves[0],moving.moves[0])
  assert.equal(mergeFrame(moving,{...data,at:1100}).moves.length,0)
  assert.equal(mergeFrame(prev,data).moves.length,1)
  assert.equal(mergeFrame(prev,{...data,version:2}).moves.length,0)
  data.stations['demo-1'].car='B'
  assert.equal(mergeFrame(prev,data).moves.length,0)
})
