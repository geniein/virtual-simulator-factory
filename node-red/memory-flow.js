import {readFileSync,writeFileSync} from 'node:fs'
import {fields,readField} from '../plc/data.js'
import {buildOpcua} from './opcua-flow.js'
const [,mb,read]=JSON.parse(readFileSync(new URL('modbus.json',import.meta.url)))
const [,endpoint,,client]=buildOpcua()
const id=i=>'dad0'+String(i).padStart(12,'0'),z=id(0)
const nodes=[{id:z,type:'tab',label:'VSF · PLC 데이터 메모리',disabled:false,
  info:'첫 번째 PLC 전용 · 쓰기는 수동으로 한 필드씩 실행합니다.'},
  {...mb,id:id(1),z},{...endpoint,id:id(2),z}]
function add(i,type,name,x,y,wires,props={}){
  nodes.push({...props,id:id(i),z,type,name,x,y,wires:wires.map(row=>row.map(id))})
}
function fn(i,name,x,y,wires,func){
  add(i,'function',name,x,y,wires,{func,outputs:wires.length,libs:[],initialize:'',finalize:''})
}
function ua(i,name,x,y,next,action='read'){
  add(i,client.type,name,x,y,[[next],[],[]],{...client,endpoint:id(2),action})
}
const debug={active:true,tosidebar:true,complete:'payload',targetType:'msg'}
add(3,'modbus-read','FC03 · 첫 PLC',140,80,[[4],[]],{...read,server:id(1),adr:'10016',quantity:'48'})
fn(4,'데이터 변환',420,80,[[5]],`${readField}
const buf=Buffer.alloc(96)
if(msg.payload.length!==48)throw Error('FC03 length')
msg.payload.forEach((word,i)=>buf.writeUInt16BE(word,i*2))
return {payload:Object.fromEntries(${JSON.stringify(fields)}.map(f=>[f.name,readField(buf,f)]))}`)
add(5,'debug','Modbus 메모리',710,80,[],debug)
const examples={Word3:1234,DWord0:4000000000,Float0:-12.5,String0:'트림-A'}
let i=10
for(const protocol of ['Modbus','OPC UA'])for(const [name,value] of Object.entries(examples)){
  add(i,'inject',protocol+' · '+name,160,165+(i-10)*58,[[protocol==='Modbus'?20:22]],
    {props:[{p:'payload'}],payload:JSON.stringify({name,value}),payloadType:'json',once:false,repeat:'',crontab:''})
  i++
}
const lookup=`const f=${JSON.stringify(fields)}.find(f=>f.name===msg.payload.name)
if(!f)throw Error('태그 확인')
const v=msg.payload.value
if(f.type==='String'){
  if(typeof v!=='string'||Buffer.byteLength(v)>24||v.includes('\\0')||Buffer.from(v).toString()!==v)throw Error('UTF-8 24 bytes')
}else if(f.type==='Float'){
  if(!Number.isFinite(v)||!Number.isFinite(Math.fround(v)))throw Error('Float 범위')
}else if(!Number.isInteger(v)||v<0||v>=2**(16*f.words))throw Error('정수 범위')
`
fn(20,'FC16 인코딩',440,240,[[21]],lookup+`const b=Buffer.alloc(f.words*2)
if(f.type==='String')b.write(v)
else if(f.type==='Float')b.writeFloatBE(v)
else b.writeUIntBE(v,0,b.length)
return {payload:{fc:16,unitid:1,address:10000+f.offset,quantity:f.words,
  value:Array.from({length:f.words},(_,i)=>b.readUInt16BE(i*2))}}`)
add(21,'modbus-flex-write','Modbus 쓰기',730,240,[[29],[]],{server:id(1),showErrors:true})
fn(22,'태그 확인',440,450,[[23]],lookup+"return {field:f,value:v,topic:'ns=0;i=2255'}")
ua(23,'NamespaceArray',720,450,24)
fn(24,'공정 조회',970,450,[[25]],`const ns=msg.payload.indexOf('urn:vsf:assembly')
if(ns<1)throw Error('namespace')
return {field:msg.field,value:msg.value,ns,topic:'ns='+ns+';s=VSF.StationIds'}`)
ua(25,'StationIds',440,570,26)
fn(26,'첫 PLC 태그',720,570,[[27]],`const [id]=JSON.parse(msg.payload)
if(!id)throw Error('공정 배포 확인')
return {topic:'ns='+msg.ns+';s=VSF.PLC.'+encodeURIComponent(id)+'.'+msg.field.name,datatype:msg.field.type,payload:msg.value}`)
ua(27,'OPC UA 쓰기',970,570,29,'write')
add(29,'debug','쓰기 응답',1210,240,[],debug)
add(30,'catch','오류',440,680,[[31]],{scope:null,uncaught:false})
add(31,'debug','상세',720,680,[],{...debug,complete:'true',targetType:'full'})
writeFileSync(new URL('memory.json',import.meta.url),JSON.stringify(nodes,null,2)+'\n')
