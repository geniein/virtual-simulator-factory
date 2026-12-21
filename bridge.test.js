import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {journal,nextTightening} from './bridge.js'
import {parse,mockResult} from './protocol.js'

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
test('TR-01 overrides one tightening only and goes through MID 0061',()=>{
  const next=nextTightening()
  const r={station:'TR-01',ok:true,at:new Date().toISOString(),vin:'TEST',angle:100,torque:26}
  assert.ok(next.queue(false))
  assert.equal(next.queue(true),false)
  assert.equal(next.apply({...r,station:'TR-02'}).ok,true)
  const event=parse(mockResult(next.apply(r),1).slice(0,-1),r.station)
  assert.equal(event.ok,false)
  assert.equal(event.torque,12)
  assert.equal(next.apply(r).torque,26)
})
test('Node-RED exported functions route three topics and build mock requests',()=>{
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
  for(const action of ['OK','NOK','HR','VS']){
    const req=run('모의 장비만',{payload:action})
    assert.equal(req.url,'http://127.0.0.1:3100/mock/'+action)
    assert.equal(req.headers['X-VSF'],'1')
  }
  assert.equal(run('모의 장비만',{payload:'live'}),null)
})
