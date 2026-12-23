import {writeFileSync} from 'node:fs'
import {lineExample,validateFlow} from '../flow-model.js'
const g=lineExample()
const host='127.0.0.1'
const conf=[['mc',5000,100],['s7',1102,1],['cip',44818,'']]
g.nodes.forEach((n,i)=>{
  const [kind,port,base]=conf[i]
  n.vendor={kind,host,port,base}
  n.program.source=n.program.source.replace('END_VAR','  External AT %IX2.0 : BOOL;\n  Lamp AT %QX2.0 : BOOL;\nEND_VAR\nLamp := External;')
})
const id=n=>'ac73'+String(n).padStart(12,'0'),z=id(0)
const nodes=[{id:z,type:'tab',label:'VSF · 제조사별 PLC',disabled:false,
  info:'examples/vendors.json 전용 · 수동 Word3 쓰기와 M0 램프 시험. 다른 제어 예제와 분리하세요.'}]
const config=(n,type,props)=>nodes.push({id:id(n),type,z,...props})
config(1,'MC Protocol Connection',{name:'트림 MC',host,port:5000,protocol:'TCP',plcType:'Q',frame:'3E',ascii:false,
  PLCStation:0,PCStation:255,PLCModuleNo:1023,network:0,timeout:2000,octalInputOutput:false})
config(2,'s7 endpoint',{name:'샤시 S7',address:host,port:1102,transport:'iso-on-tcp',mode:'rack-slot',rack:0,slot:2,
  cycletime:1000,timeout:3000,vartable:[{addr:'DB1,WORD0',name:'Word3'},{addr:'M0.0',name:'LampCmd'},{addr:'Q2.0',name:'Lamp'}]})
config(3,'eth-ip endpoint',{name:'파이널 CIP',address:host,slot:0,cycletime:1000,timeout:5000,
  vartable:{'':{Word3:{type:'INT'},M0:{type:'BOOL'},Q16:{type:'BOOL'}}}})
function add(n,type,name,x,y,targets,props={}){
  nodes.push({id:id(n),type,z,name,x,y,wires:targets.map(k=>k?[id(k)]:[]),...props})
}
function inject(n,name,y,to,value,repeat=''){
  add(n,'inject',name,170,y,[to],{props:[{p:'payload'}],payload:JSON.stringify(value),payloadType:'json',repeat,once:false,crontab:''})
}
const debug={active:true,tosidebar:true,complete:'true',targetType:'full'}
const mc={connection:id(1),addressType:'str',errorHandling:'throw',outputs:1,outputFormat:0,topic:''}
for(const [i,label] of ['트림 MC','샤시 S7','파이널 CIP'].entries()){
  const num=10+10*i,y=80+i*290
  add(num,'debug',label+' 결과',840,y,[],debug)
  if(i===0){
    inject(num+1,'1초마다 읽기',y,num+2,1,'1')
    add(num+2,'MC Read','D100',480,y,[num],{...mc,address:'D100'})
    add(50,'MC Read','Y10 · Q16',640,y+50,[num],{...mc,address:'Y10'})
    nodes.find(n=>n.id===id(num+1)).wires[0].push(id(50))
  }else add(num+2,i===1?'s7 in':'eth-ip in',label+' 읽기',480,y,[num],{endpoint:id(i+1),mode:'all',diff:false,variable:'',program:''})
  inject(num+3,label+' · '+(100+i),y+90,num+4,100+i)
  inject(num+5,label+' · 램프 ON',y+150,num+7,true)
  inject(num+6,label+' · 램프 OFF',y+210,num+7,false)
  for(const bit of [false,true]){
    const n=num+(bit?7:4),py=y+(bit?180:90)
    if(!i)add(n,'MC Write',bit?'M0':'D100',480,py,[num],{...mc,address:bit?'M0':'D100',data:'payload',dataType:'msg'})
    else add(n,i===1?'s7 out':'eth-ip out',bit?'M0':'Word3',480,py,[],{endpoint:id(i+1),program:'',variable:bit?(i===1?'LampCmd':'M0'):'Word3'})
  }
}
add(60,'catch','통신 오류',180,940,[61],{scope:null,uncaught:false})
add(61,'debug','오류 상세',480,940,[],debug)
for(const [path,data] of [['../examples/vendors.json',validateFlow(g)],['vendors.json',nodes]])
  writeFileSync(new URL(path,import.meta.url),JSON.stringify(data,null,2)+'\n')
