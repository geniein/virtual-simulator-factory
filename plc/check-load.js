import assert from 'node:assert/strict'
import {Line} from './line.js'
import {boot} from './station.js'
import {stationProgram,validateFlow,groups} from '../flow-model.js'
import {Mes} from '../mes.js'
import {production} from '../production.js'
import {performance} from 'node:perf_hooks'

const count=Number(process.env.PLC_COUNT||100)
assert.ok(Number.isInteger(count)&&count>=3&&count<=150,'PLC_COUNT 3~150')
const pipe=!process.argv.includes('--tcp')
const line=new Line(p=>boot(p,pipe))
const nodes=Array.from({length:count},(_,i)=>({
  id:'P'+i,name:'부하 '+(i+1),group:groups[Math.floor(i*3/count)],x:i%10*250,y:Math.floor(i/10)*140,
  input:0,output:4,program:{format:'st',source:stationProgram.replace('T#2s','T#10ms')}
}))
const graph=validateFlow({nodes,edges:nodes.slice(1).map((n,i)=>({from:nodes[i].id,to:n.id}))})
const start=performance.now()
try{
  await line.deploy(graph,1)
  const units=[...line.units.values()]
  assert.equal(new Set(units.map(u=>u.pid)).size,count)
  const mes=await new Mes(line).init()
  const id=await mes.command({action:'plan',model:'LOAD',entry:'P0',target:5,seconds:0.25})
  await mes.command({action:'start',id})
  const ready=performance.now(),times=[]
  const missed=()=>units.reduce((n,u)=>n+Number(u.link.image.missed),0)
  const base=missed()
  while(line.completed<5&&performance.now()-ready<120000){
    const before=performance.now()
    await line.tick()
    times.push(performance.now()-before)
    assert.ok(units.every(u=>u.link.image.online))
    for(const item of line.waitingSignOff())await line.signOff(item)
  }
  assert.equal(line.completed,5)
  assert.ok(production(mes).cycles.every(r=>r.count===5))
  times.sort((a,b)=>a-b)
  console.log({transport:pipe?'pipe':'TCP',stations:count,visits:count*5,deployMs:Math.round(ready-start),
    runMs:Math.round(performance.now()-ready),ticks:times.length,p95Ms:+times[Math.floor(times.length*.95)].toFixed(2),
    maxMs:+times.at(-1).toFixed(2),over100ms:times.filter(t=>t>100).length,missedScans:missed()-base})
}finally{line.close()}
