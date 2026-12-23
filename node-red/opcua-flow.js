import {writeFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'

// Embedded in Node-RED Function nodes. No HTTP calls or local modules.
function discover(msg){
  const ns=Array.isArray(msg.payload)?msg.payload.indexOf('urn:vsf:assembly'):-1
  if(ns<1)throw Error('VSF 네임스페이스를 찾을 수 없습니다.')
  return {topic:'ns='+ns+';s=VSF.StationIds',ns}
}
function request(msg){
  const ids=JSON.parse(msg.payload)
  if(!Array.isArray(ids)||ids.some(id=>typeof id!=='string'))throw Error('공정 목록 확인')
  const fields=['Name','Online','VIN','Enabled','Interlock','Fault','SignOffReady','Transfer','I','Q']
  const root='ns='+msg.ns+';s=VSF.'
  const keys=['Running','Emergency','StationIds',...ids.flatMap(id=>
    fields.map(k=>'PLC.'+encodeURIComponent(id)+'.'+k))]
  const payload=keys.map(k=>root+k)
  return {topic:'readmultiple',payload,ids,fields,expected:payload.slice()}
}
function collect(msg,flow,node){
  const {ids,fields,expected,topic,payload}=msg
  if(!Array.isArray(payload)||payload.length!==expected.length||topic.length!==expected.length)
    throw Error('OPC UA 일괄 응답 길이 확인')
  const values=expected.map((key,i)=>{
    const v=payload[i]
    if(String(topic[i].nodeId)!==key||v?.value?.value==null||
      ((v.statusCode?.value??v.statusCode?._value??v.statusCode)>>>30)!==0)
      throw Error('OPC UA 태그 확인 · '+key)
    return v.value.value
  })
  if(values[2]!==JSON.stringify(ids))throw Error('공정 배포 변경 중 · 다음 조회에서 갱신')
  const previous=flow.get('vsfOpcua')
  const at=new Date().toISOString()
  const line={Running:values[0],Emergency:values[1],ids}
  const stations=ids.map((id,i)=>({id,...Object.fromEntries(fields.map((field,j)=>
    [field,values[3+i*fields.length+j]]))}))
  const snapshot={at,line,stations}
  flow.set('vsfOpcua',snapshot)
  node.status({fill:line.Emergency?'red':line.Running?'green':'grey',shape:'dot',
    text:stations.length+'개 공정 · '+(line.Emergency?'비상 정지':line.Running?'RUN':'STOP')})
  const changes=[]
  function compare(key,value,old){
    if(JSON.stringify(value)!==JSON.stringify(old))
      changes.push({topic:'vsf/opcua/'+key,payload:value,receivedAt:at})
  }
  compare('line',line,previous?.line)
  stations.forEach((s,i)=>compare('plc/'+encodeURIComponent(s.id),s,previous?.stations?.[i]))
  return [{topic:'vsf/opcua/snapshot',payload:snapshot},changes]
}

export function buildOpcua(){
  const id=n=>'a484'+String(n).padStart(12,'0')
  const nodes=[{id:id(0),type:'tab',label:'VSF · OPC UA 공정 수집',disabled:false,
    info:'node-red-contrib-opcua 0.2.354 · 1초마다 공정 자동 조회 · flow.vsfOpcua에 최신 정상 수신값 저장'},
    {id:id(1),type:'OpcUa-Endpoint',z:id(0),name:'VSF 4840',endpoint:'opc.tcp://127.0.0.1:4840/vsf',
      secpol:'None',secmode:'None',none:true,login:false,usercert:false,usercertificate:'',userprivatekey:''}]
  function add(n,type,name,x,y,wires,props){
    nodes.push({id:id(n),z:id(0),type,name,x,y,wires:wires.map(w=>w.map(id)),...props})
  }
  const client={endpoint:id(1),action:'read',time:1,timeUnit:'s',certificate:'n',localfile:'',localkeyfile:'',
    securitymode:'None',securitypolicy:'None',useTransport:false,keepsessionalive:true,
    setstatusandtime:true,deadbandtype:'a',deadbandvalue:1,outputs:3}
  const fn=(f,outputs=1)=>({func:'return ('+f+')(msg,flow,node)',outputs,initialize:'',finalize:'',libs:[]})
  const debug={active:true,tosidebar:true,complete:'true',targetType:'full'}
  add(2,'inject','1초 자동 조회',130,100,[[3]],{props:[{p:'topic',vt:'str'},{p:'payload'}],
    topic:'ns=0;i=2255',payload:'',payloadType:'date',repeat:'1',once:true,onceDelay:2,crontab:''})
  add(3,'OpcUa-Client','NamespaceArray',350,100,[[4],[],[]],client)
  add(4,'function','VSF 주소 찾기',590,100,[[5]],fn(discover))
  add(5,'OpcUa-Client','배포 공정 목록',810,100,[[6],[],[]],client)
  add(6,'function','태그 목록 생성',1030,100,[[7]],fn(request))
  add(7,'OpcUa-Client','PLC 일괄 읽기',350,260,[[],[12],[8]],{...client,action:'readmultiple'})
  add(8,'function','공정별 상태 정리',600,280,[[9],[10]],fn(collect,2))
  add(9,'debug','전체 상태 · 필요 시 활성화',910,240,[],{...debug,active:false})
  add(10,'debug','라인 및 공정 변경',890,320,[],debug)
  add(11,'catch','수집 오류',350,420,[[13]],{scope:null,uncaught:false})
  add(12,'debug','클라이언트 상태',600,190,[],{...debug,active:false})
  add(13,'debug','오류 상세',600,420,[],debug)
  return nodes
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  writeFileSync(new URL('opcua.json',import.meta.url),JSON.stringify(buildOpcua(),null,2)+'\n')
