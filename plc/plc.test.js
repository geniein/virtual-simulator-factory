import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'

const compile=ext=>execFileSync('python3',['plc/compile.py','plc/examples/TR01.'+ext],{encoding:'utf8'})
const ld=compile('xml'),st=compile('st')
// Independent reference evaluator used only by tests.
function evaluate(program,input){
  const bits={I:input,Q:0,M:0},stack=[]
  for(const token of program.trim().split(/\s+/)){
    if(token==='TRUE')stack.push(1)
    else if(token==='NOT')stack.push(1-stack.pop())
    else if(token==='AND')stack.push(stack.pop()&stack.pop())
    else if(token==='OR')stack.push(stack.pop()|stack.pop())
    else if(token.startsWith('='))bits[token[1]]|=stack.pop()<<Number(token.slice(2))
    else stack.push((bits[token[0]]>>Number(token.slice(1)))&1)
  }
  assert.equal(stack.length,0)
  return bits.Q
}
test('PLCopen ladder and ST agree on every TR-01 input combination',()=>{
  for(let i=0;i<128;i++){
    const q=evaluate(ld,i)
    assert.equal(q,evaluate(st,i))
    if(!(i&64)||!(i&1))assert.equal(q,0)
    if(q&16)assert.equal(i,125)
  }
})
