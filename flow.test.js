import test from 'node:test'
import assert from 'node:assert/strict'
import {Readable,duplexPair} from 'node:stream'
import {once} from 'node:events'
import {layoutApi,watchPLC} from './flow-api.js'
import {PlcLink,decodeImage} from './plc/link.js'
import {validateFlow} from './flow-model.js'

const node={id:'a',name:'클램프',group:'트림',input:0,output:0,x:10,y:20}
const graph={version:0,nodes:[node,{...node,id:'b',group:'샤시',input:null,output:null}],edges:[{from:'a',to:'b'}]}
test('new layout, mapping, stale update conflict, delete and broken wires',async()=>{
  const handler=await layoutApi(null)
  const call=async payload=>{
    const req=Readable.from([Buffer.from(JSON.stringify(payload||{}))])
    req.method=payload?'PUT':'GET'
    req.headers={'x-vsf':'1'}
    let status
    return handler(req,{writeHead(code){status=code;return this},end(body){return [status,JSON.parse(body)]}})
  }
  assert.equal((await call(graph))[0],200)
  assert.deepEqual((await call())[1],{...graph,version:1})
  assert.equal((await call(graph))[0],409)
  assert.equal((await call({...graph,nodes:[node]}))[0],400)
  assert.equal((await call({version:1,nodes:[],edges:[]}))[0],200)
  assert.throws(()=>validateFlow({...graph,nodes:[node,node]}))
  assert.throws(()=>validateFlow({...graph,nodes:[{...node,input:64}]}))
})
test('64-bit tags, TCP fragmentation, read-only plant inputs, socket loss',async()=>{
  const link=new PlcLink()
  const [a,b]=duplexPair()
  link.attach(a)
  assert.equal((await once(b,'data'))[0].toString(),'READ\n')
  const ready=once(link,'image')
  b.write('STATE 1 0 ')
  b.write('0 0\n')
  await ready
  const ws=new (await import('node:events')).EventEmitter()
  const sent=[]
  ws.readyState=1;ws.bufferedAmount=0;ws.send=msg=>sent.push(JSON.parse(msg))
  watchPLC(ws,link,7)
  ws.emit('message','{"type":"write","index":0,"value":true}')
  assert.ok(sent.at(-1).error)
  assert.equal(decodeImage('STATE 1 9223372036854775808 0 0').I[63],1)
  const disconnected=once(link,'image')
  a.destroy()
  await disconnected
  assert.equal(sent.at(-1).online,false)
  ws.emit('close')
  assert.equal(link.listenerCount('image'),0)
})

test('Flow Editor and PLC watch render, example maps three groups without aliases',async()=>{
  const {exampleFlow}=await import('./flow-model.js')
  const {nodes,edges}=validateFlow(exampleFlow())
  assert.deepEqual(nodes.map(n=>n.input),[8,9,10])
  assert.deepEqual(nodes.map(n=>n.output),[8,9,10])
  assert.equal(edges.length,2)
  const {build}=await import('esbuild')
  const {createRequire}=await import('node:module')
  const require=createRequire(import.meta.url)
  const {outputFiles}=await build({entryPoints:['Flow.jsx'],bundle:true,platform:'node',format:'cjs',write:false,packages:'external'})
  const mod={}
  new Function('module','require','location',outputFiles[0].text)(mod,require,{protocol:'http:'})
  const render=page=>require('react-dom/server').renderToStaticMarkup(require('react').createElement(mod.exports.Flow,{page}))
  assert.match(render('flow'),/3공정 예제/)
  assert.match(render('plc'),/%QX7.7/)
})
