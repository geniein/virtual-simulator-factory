import test from 'node:test'
import assert from 'node:assert/strict'
import {dispatch} from './bridge.js'
import {Line} from '../line.js'
test('Rust UA line bridge keeps 64-bit masks intact and enforces PLC write boundaries',()=>{
  const line=new Line()
  const u={id:'TR01',name:'트림',devices:[],manual:0n,enabled:true,output:4,car:'VIN1',
    link:{image:{online:true,I:Array(64).fill(1),Q:[0,0,0,0,1]}}}
  line.units.set(u.id,u)
  const send=(op,pos,width,data)=>dispatch(line,{op,pos,width,data,id:u.id})
  assert.equal(send('input',63,1,[1]),0)
  assert.equal(send('input',0,1,[1]),2)
  assert.equal(send('input',32,16,[0x12,0x34]),0)
  assert.equal(send('data',16,4,[1,2,3,4]),0)
  assert.equal(send('data',16,2,[1,2]),2)
  const [s]=send('snapshot').stations
  assert.equal(s.i,'18446744073709551615')
  assert.equal(s.inputs,String((1n<<63n)|(0x1234n<<32n)))
  assert.equal(s.transfer,true)
  assert.equal(s.vin,'VIN1')
  assert.deepEqual(s.data.slice(16,20),[1,2,3,4])
  line.emergency=true
  assert.equal(send('data',0,2,[1,2]),6)
  assert.equal(send('input',16,1,[1]),6)
})
