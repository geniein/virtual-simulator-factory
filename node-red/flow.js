import {writeFileSync} from 'node:fs'
const tab={type:'tab',id:'a5f0000000000000',label:'VSF · 의장 설비 테스트',disabled:false,info:'VSF_URL 기본값 http://127.0.0.1:3100'}
const nodes=[tab]
const id=n=>tab.id.slice(0,12)+String(n).padStart(4,'0')
function add(n,type,name,x,y,outputs,props={}){
  nodes.push({id:id(n),z:tab.id,type,name,x,y,wires:outputs.map(v=>[id(v)]),...props})
}
function inject(n,name,y,action,target){
  add(n,'inject',name,150,y,[target],{props:[{p:'payload'}],payload:action,payloadType:'str',
    repeat:action?'':'1',once:!action,onceDelay:0.5,crontab:''})
}
function debug(n,name,y,active=true){
  add(n,'debug',name,950,y,[],{active,tosidebar:true,console:false,tostatus:false,complete:'true',targetType:'full'})
}
function fn(n,name,x,y,out,func){
  add(n,'function',name,x,y,out,{func,outputs:out.length,initialize:'',finalize:'',libs:[]})
}
function http(n,name,y,method,out){
  add(n,'http request',name,550,y,[out],{method,ret:method==='GET'?'obj':'txt',url:'',headers:[],senderr:false})
}
const base='const base=env.get("VSF_URL") || "http://127.0.0.1:3100";\nmsg.requestTimeout=4000;\n'
inject(1,'결과 조회 · 1초',160,'',2)
fn(2,'마지막 순번',350,160,[3],base+`
if(Date.now() < (flow.get("until")||0))return null;
flow.set("until",Date.now()+5000);
msg.url=base+"/api/feed?cursor="+encodeURIComponent(flow.get("cursor")||"");
delete msg.payload;
return msg;`)
http(3,'VSF 결과',160,'GET',4)
fn(4,'설비별 분기',730,160,[5,6,7,8],`
flow.set("until",0);
const b=msg.payload;
if(msg.statusCode!==200 || !Array.isArray(b?.events))return [null,null,null,msg];
flow.set("cursor",b.cursor);
const out=[[],[],[],[]];
if(b.reset||b.dropped)out[3].push({payload:{reset:b.reset,dropped:b.dropped}});
for(const e of b.events){
  const i=["vsf/open-protocol","vsf/barcode","vsf/vision"].indexOf(e.topic);
  out[i<0?3:i].push(e);
}
return out;`)
debug(5,'MID 0061 · 체결',80)
debug(6,'HR · 바코드',140)
debug(7,'VS · 비전',200)
debug(8,'연결 오류 / 누락',260)
;['OK','NOK','HR','VS'].forEach((action,i)=>inject(10+i,
  ['TR-01 다음 OK','TR-01 다음 NOK','바코드 스캔','비전 검사'][i],340+i*60,action,14))
fn(14,'모의 장비만',350,430,[15],base+`
if(!["OK","NOK","HR","VS"].includes(msg.payload))return null;
msg.url=base+"/mock/"+msg.payload;
msg.headers={"X-VSF":"1"};
msg.payload="";
return msg;`)
http(15,'테스트 요청',430,'POST',16)
debug(16,'요청 응답',430)
add(17,'catch','통신 예외',550,260,[8],{scope:null,uncaught:false})
writeFileSync(new URL('vsf.json',import.meta.url),JSON.stringify(nodes,null,2)+'\n')
