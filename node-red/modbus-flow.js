import {writeFileSync} from 'node:fs'
const ids=Array.from({length:20},(_,i)=>i+1)
const id=n=>'d5f00000000000'+String(n).padStart(2,'0')
const nodes=[{id:id(0),type:'tab',label:'VSF · Modbus TCP',disabled:false,info:'npm run demo:tcp · 가상 PLC · Unit 1'}]
function add(n,type,name,x,y,targets,props={}){
  nodes.push({id:id(n),type,name,z:id(0),x,y,wires:targets.map(t=>t?[id(t)]:[]),...props})
}
nodes.push({id:id(1),type:'modbus-client',z:id(0),name:'VSF PLC · Unit 1',clienttype:'tcp',
  tcpHost:'127.0.0.1',tcpPort:'1502',tcpType:'DEFAULT',unit_id:'1',bufferCommands:true,
  commandDelay:'1',clientTimeout:'1000',reconnectOnTimeout:true,reconnectTimeout:'2000',
  parallelUnitIdsAllowed:false,stateLogEnabled:false,queueLogEnabled:false,failureLogEnabled:true})
const common={unitid:'1',server:id(1),dataType:'HoldingRegister',showStatusActivities:true,
  showErrors:true,showWarnings:true,emptyMsgOnFail:false,keepMsgProperties:false}
add(2,'modbus-read','FC03 · 공정 상태',170,100,[3,null],{...common,adr:'0',quantity:String(ids.length*6),
  rate:'1',rateUnit:'s',delayOnStart:true,startDelayTime:'1',useIOFile:false,useIOForPayload:false})
function unpack(msg,ids){
  const words=msg.payload
  if(!Array.isArray(words)||words.length!==6*ids.length)throw Error('PLC register count')
  msg.topic='vsf/plc'
  msg.payload=ids.map((station,i)=>{
    const [online,occupied,done,result,torque,angle]=words.slice(i*6,i*6+6)
    return {station,online:!!online,occupied:!!occupied,done:!!done,
      last:result?{result:result===1?'OK':'NOK',torque:torque/100,angle}:null}
  })
  return msg
}
add(3,'function','레지스터 변환',440,100,[4],{func:'return ('+unpack+')(msg,'+JSON.stringify(ids)+')',outputs:1,libs:[]})
const debug={active:true,tosidebar:true,complete:'payload',targetType:'msg'}
add(4,'debug','배포 순서 1~20',720,100,[],debug)
add(11,'catch','Modbus 오류',440,460,[12],{scope:null,uncaught:false})
add(12,'debug','오류 상세',720,460,[],{...debug,complete:'true',targetType:'full'})
writeFileSync(new URL('modbus.json',import.meta.url),JSON.stringify(nodes,null,2)+'\n')
