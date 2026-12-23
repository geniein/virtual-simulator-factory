import {EventEmitter} from 'node:events'
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {journal,forwardResults} from './bridge.js'

test('feed supports pagination, repeated payloads, gaps and restart',()=>{
  const feed=journal(120)
  const start=feed.read().cursor
  for(let i=0;i<130;i++)feed.publish('vsf/barcode','mock',{value:'001'})
  const first=feed.read(start)
  assert.equal(first.dropped,10)
  assert.equal(first.events.length,100)
  const second=feed.read(first.cursor)
  assert.equal(second.events.length,20)
  assert.equal(feed.read(second.cursor).events.length,0)
  assert.equal(journal().read(second.cursor).reset,true)
})
test('Node-RED exported functions route three topics',()=>{
  const nodes=JSON.parse(readFileSync('node-red/vsf.json'))
  const flow=new Map()
  const run=(name,msg)=>new Function('msg','flow','env',nodes.find(n=>n.name===name).func)(msg,flow,new Map())
  for(const node of nodes)for(const id of node.wires?.flat()||[])assert.ok(nodes.some(n=>n.id===id))
  const feed=journal()
  const topics=['vsf/open-protocol','vsf/barcode','vsf/vision']
  topics.forEach(t=>feed.publish(t,'mock',{}))
  const payload=feed.read()
  const result=run('설비별 분기',{statusCode:200,payload})
  assert.deepEqual(result.slice(0,3).map(rows=>rows[0].topic),topics)
  assert.equal(new URL(run('마지막 순번',{}).url).searchParams.get('cursor'),payload.cursor)
  assert.ok(!nodes.some(n=>n.method==='POST'))
})

test('no feed until a station returns a result; station and raw wire data are retained',()=>{
  const line=new EventEmitter(),feed=journal(),wire=[]
  forwardResults(line,feed,(id,raw)=>wire.push([id,raw]))
  assert.deepEqual(feed.read().events,[])
  line.emit('result',{station:'custom-42',name:'검사',kind:'vision',result:{vin:'VIN-7',ok:true},raw:'OK,VIN-7,99'})
  const [event]=feed.read().events
  assert.equal(event.payload.station,'custom-42')
  assert.equal(event.payload.value,'OK')
  assert.deepEqual(wire,[['VS','OK,VIN-7,99']])
})
