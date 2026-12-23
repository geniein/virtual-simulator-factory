import {readFileSync,writeFileSync} from 'node:fs'
import {validateFlow} from '../flow-model.js'

const read=file=>JSON.parse(readFileSync(new URL(file,import.meta.url)))
const save=(file,data)=>writeFileSync(new URL(file,import.meta.url),JSON.stringify(data,null,2)+'\n')
const source=`PROGRAM Controlled
VAR
  Present AT %IX0.0 : BOOL;
  Tightened AT %IX0.3 : BOOL;
  Ready AT %IX0.5 : BOOL;
  Enabled AT %IX0.6 : BOOL;
  RemotePermit AT %IX2.0 : BOOL;
  ToolStart AT %QX0.2 : BOOL;
  Transfer AT %QX0.4 : BOOL;
  PermitLamp AT %QX2.0 : BOOL;
END_VAR
PermitLamp := RemotePermit;
ToolStart := Present AND Enabled AND RemotePermit AND NOT Tightened;
Transfer := Present AND Enabled AND RemotePermit AND Tightened AND Ready;
END_PROGRAM`
save('../examples/control.json',validateFlow({nodes:[{id:'CTRL01',name:'원격 체결 제어',group:'트림',x:160,y:120,
  input:0,output:4,program:{format:'st',source},devices:[{kind:'tightening',trigger:'plc',port:12012}]}],edges:[]}))

const [,opConfig,op]=read('tcp.json'),[,mb]=read('modbus.json')
const ua=read('opcua.json'),client=ua.find(n=>n.type==='OpcUa-Client')
const id=i=>'c010'+String(i).padStart(12,'0'),z=id(0)
const nodes=[{id:z,type:'tab',label:'VSF · PLC 및 체결 제어',disabled:false,
  info:'examples/control.json 단독 배치 전용. 모든 쓰기는 수동 실행. 12012 체결기, 1502 Modbus, 4840 OPC UA.'},
  {...opConfig,z,id:id(1),controllerPort:'12012',name:'CTRL · 체결기 12012'},
  {...mb,z,id:id(2),name:'CTRL · 1502'},{...ua[1],z,id:id(3),name:'CTRL · 4840'}]
function add(n,type,name,x,y,wires,props={}){
  nodes.push({...props,id:id(n),z,type,name,x,y,wires:wires.map(w=>w.map(id))})
}
function button(n,name,y,payload,to,topic=''){
  add(n,'inject',name,170,y,[[to]],{props:[{p:'payload'},{p:'topic',vt:'str'}],
    payloadType:'json',payload:JSON.stringify(payload),topic,once:false,repeat:'',crontab:''})
}
function fn(n,name,x,y,target,func){
  add(n,'function',name,x,y,[[target]],{func,outputs:1,libs:[],initialize:'',finalize:''})
}
function debug(n,name,x,y){
  add(n,'debug',name,x,y,[],{active:true,tosidebar:true,complete:'true',targetType:'full'})
}
add(4,'catch','제어 오류',180,60,[[5]],{scope:null,uncaught:false})
debug(5,'오류 상세',480,60)
button(10,'OPC UA · 허가',140,true,12)
button(11,'OPC UA · 차단',200,false,12)
fn(12,'네임스페이스 조회',410,160,13,"return {permit:msg.payload,topic:'ns=0;i=2255'}")
add(13,client.type,'NamespaceArray',650,160,[[14],[],[]],{...client,endpoint:id(3)})
fn(14,'공정 목록 조회',880,160,15,`const ns=msg.payload.indexOf('urn:vsf:assembly')
if(ns<1)throw Error('VSF namespace')
return {ns,permit:msg.permit,topic:'ns='+ns+';s=VSF.StationIds'}`)
add(15,client.type,'공정 ID',1090,160,[[16],[],[]],{...client,endpoint:id(3)})
fn(16,'단일 PLC · I16',410,265,17,`const ids=JSON.parse(msg.payload)
if(ids.length!==1||typeof msg.permit!=='boolean')throw Error('단일 공정 배치 확인')
return {topic:'ns='+msg.ns+';s=VSF.PLC.'+encodeURIComponent(ids[0])+'.Input16',datatype:'Boolean',payload:msg.permit}`)
add(17,client.type,'OPC UA Write',665,265,[[18],[],[]],{...client,action:'write',endpoint:id(3)})
debug(18,'쓰기 응답',920,265)
button(20,'Modbus · 허가',365,true,22)
button(21,'Modbus · 차단',425,false,22)
add(22,'modbus-write','FC05 · 10016',450,390,[[23],[]],{server:id(2),unitid:'1',dataType:'Coil',adr:'10016',quantity:'1',showErrors:true})
debug(23,'코일 응답',720,390)
const commands=[[42,'체결기 정지',{}],[43,'체결기 허용',{}],[18,'Pset 001 · 25 Nm',{parameterSetID:1}],
  [18,'Pset 002 · 30 Nm',{parameterSetID:2}],[18,'Pset 003 · 40 Nm',{parameterSetID:3}],[18,'Pset 자동 복귀',{parameterSetID:0}]]
for(const [i,[mid,label,data]] of commands.entries()){
  button(30+i,label,530+i*60,data,50+mid)
}
button(36,'VIN 등록 · 값 수정 후 실행',890,'',37)
fn(37,'VIN 확인',440,890,100,`const vin=String(msg.payload).trim()
if(!/^[ -~]{1,25}$/.test(vin))throw Error('주입 노드에 실제 VIN 입력')
return {payload:{numberVIN:vin.padEnd(25)}}`)
for(const [mid,y] of [[42,530],[43,590],[18,725],[50,890]]){
  add(50+mid,op.type,'MID '+String(mid).padStart(4,'0'),675,y,[[110]],{...op,config:id(1),midGroup:String(mid),autoSubscribe:false,outputs:1})
}
debug(110,'체결 제어 응답',980,680)
add(111,op.type,'MID 0061 자동 구독',435,1000,[[110],[112]],{...op,config:id(1)})
debug(112,'체결 결과',765,1000)
save('control.json',nodes)
