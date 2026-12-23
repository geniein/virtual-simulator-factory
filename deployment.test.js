import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {build} from 'esbuild'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {watchDeployment} from './flow-api.js'
import {Line} from './plc/line.js'
import {validateFlow} from './flow-model.js'
import {boot} from './plc/station.js'
import {launchDevice} from './equipment.js'

const bundle=await build({entryPoints:['Deployment.jsx'],bundle:true,platform:'node',format:'cjs',write:false,packages:'external'})
const mod={}
new Function('module','require',bundle.outputFiles[0].text)(mod,createRequire(import.meta.url))
const render=(live,props={})=>renderToStaticMarkup(createElement(mod.exports.Deployment,{live,version:1,ready:true,...props}))

test('editor reports assembly deployment progress, readiness and rollback',async()=>{
  const graph=validateFlow(JSON.parse(readFileSync('examples/assembly-20.json')))
  const real=process.env.TEST_DEPLOY_RUST==='1'
  const line=real?new Line(p=>boot(p,true),c=>launchDevice(c,true)):
    new Line(()=>({link:{image:{online:true}},close(){}}),config=>({config,online:true,close(){}}))
  line.running=false
  const frames=[],ws=Object.assign(new EventEmitter(),{readyState:1,bufferedAmount:0,send:s=>frames.push(JSON.parse(s))})
  watchDeployment(ws,line)
  try{
    await line.deploy(graph,1)
    const working=frames.find(f=>f.progress?.done===5)
    assert.match(render(working),/5 \/ 21 공정 준비/)
    const live=frames.at(-1)
    assert.equal(live.progress,null)
    assert.match(render(live),/배포 완료/)
    assert.match(render(live),/PLC 21\/21 · 장비 28\/28/)
    assert.match(render(live),/START/)
    assert.match(render({...live,running:true}),/작업지시/)
    assert.match(render({...live,connected:27}),/이상/)
    assert.match(render(null),/수신 대기/)
    await assert.rejects(line.deploy(graph,2,async()=>{throw Error('저장 실패')}),/저장 실패/)
    assert.equal(frames.at(-1).version,1)
    assert.equal(frames.at(-1).progress,null)
    assert.match(render(live,{error:{title:'배포 실패',reason:'저장 실패'}}),/저장 실패/)
  }finally{
    ws.emit('close')
    assert.equal(line.listenerCount('deployment'),0)
    line.close()
  }
})
