import test from 'node:test'
import assert from 'node:assert/strict'
import {exampleFlow,validateFlow} from './flow-model.js'
import {key,pick,blank,remove,connect,cutout,insert,startHistory,history,shift,area,arrange} from './editor-model.js'

test('delete a wire independently or remove all incident links with a station',()=>{
  const g=exampleFlow()
  const one=remove(g,{...blank(),wires:[key(g.edges[0])]})
  assert.deepEqual(one.nodes,g.nodes)
  assert.deepEqual(one.edges,[g.edges[1]])
  const two=remove(g,pick(g.nodes[1].id))
  assert.equal(two.nodes.length,2)
  assert.deepEqual(two.edges,[])
  assert.equal(g.edges.length,2)
})

test('reconnect is atomic and rejects cycles of length one, duplicates and missing endpoints',()=>{
  const g=exampleFlow(),[a,b,c]=g.nodes.map(n=>n.id)
  const result=connect(g,a,c,key(g.edges[0]))
  assert.deepEqual(result.edges,[g.edges[1],{from:a,to:c}])
  for(const pair of [[a,a],[b,c],[a,'missing']])assert.throws(()=>connect(g,...pair,key(g.edges[0])))
  assert.deepEqual(g,exampleFlow())
})

test('copy uses new IDs and retains PLC bindings and internal links only',()=>{
  const g=exampleFlow(),part=cutout(g,g.nodes.slice(0,2).map(n=>n.id))
  const {graph,selection:{ids}}=insert(g,part,{x:12,y:22})
  assert.equal(graph.edges.length,3)
  assert.deepEqual(graph.edges.at(-1),{from:ids[0],to:ids[1]})
  assert.deepEqual(graph.nodes[3],{...g.nodes[0],id:ids[0],x:12,y:22})
  assert.deepEqual(validateFlow(graph),graph)
})

test('dropping a station on a wire splits it and undo restores original graph',()=>{
  const g=exampleFlow(),w=g.edges[0]
  const {graph,selection:{ids:[id]}}=insert(g,cutout(g,[w.from]),{x:200,y:110},w)
  assert.deepEqual(graph.edges,[g.edges[1],{from:w.from,to:id},{from:id,to:w.to}])
  const h=history(history(startHistory(g),graph),'undo')
  assert.equal(h.now,g)
  assert.equal(history(h,'redo').now,graph)
  assert.equal(history(h,remove(g,pick(w.from))).future.length,0)
})

test('reverse marquee, move and align preserve unselected stations and edges',()=>{
  const g=exampleFlow(),ids=area(g.nodes,{x:500,y:300},{x:0,y:0})
  assert.equal(ids.length,2)
  const moved=shift(g,ids,12,21)
  assert.equal(moved.nodes[0].x,g.nodes[0].x+12)
  const aligned=arrange(moved,ids,'y')
  assert.equal(aligned.nodes[0].x,aligned.nodes[1].x)
  assert.deepEqual(aligned.nodes[2],g.nodes[2])
  assert.deepEqual(aligned.edges,g.edges)
})
