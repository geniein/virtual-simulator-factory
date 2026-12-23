import {writeFileSync} from 'node:fs'
import {validateFlow} from '../flow-model.js'

const save=(name,value)=>writeFileSync(new URL(name,import.meta.url),JSON.stringify(value,null,2)+'\n')
const devices=[
  {id:'HR01',kind:'barcode',name:'HR-X100WB',port:12101,bit:2,commands:['LON','LOFF','RESET']},
  {id:'VS01',kind:'vision',name:'VS-L32CX',port:12102,bit:4,commands:['TRG','PR','PW,000','PW,001','PW,002','PW,003','RESET']}
]
const stations=devices.map(({id,kind,name,port,bit},i)=>({id,name,group:'트림',x:100+i*340,y:120,input:0,output:4,
  devices:[{kind,port,trigger:'remote'}],program:{format:'st',source:`PROGRAM ExternalInspection
VAR
  Present AT %IX0.0 : BOOL;
  ResultOK AT %IX0.${bit} : BOOL;
  Ready AT %IX0.5 : BOOL;
  Enabled AT %IX0.6 : BOOL;
  Transfer AT %QX0.4 : BOOL;
END_VAR
Transfer := Present AND ResultOK AND Ready AND Enabled;
END_PROGRAM`}}))
save('../examples/keyence.json',validateFlow({nodes:stations,edges:[{from:'HR01',to:'VS01'}]}))

function decode(msg,kind){
  const raw=Buffer.from(msg.payload).toString('utf8').replace(/[\r\n]+$/,'')
  const [status,vin,score,mode]=raw.split(',')
  const send=(type,fields)=>({topic:'vsf/'+kind+'/'+type,payload:{raw,...fields}})
  if(!raw)throw Error('빈 응답')
  if(status==='ER')return send('error',{command:vin,code:score})
  if(status==='PR')return send('program',{program:vin})
  if(status==='OK'&&!score)return send('ack',{command:vin})
  if(kind==='barcode'){
    const ok=!['NOREAD','WRONG-VIN'].includes(raw)
    return send('result',{ok,vin:ok?raw:null})
  }
  if(!['OK','NG','ERR'].includes(status)||!vin||!score||!Number.isFinite(Number(score)))
    throw Error('비전 응답 확인 · '+raw)
  return send('result',{ok:status==='OK',status,vin,score:Number(score),mode})
}
const id=n=>'ce11'+String(n).padStart(12,'0'),z=id(0)
const nodes=[{id:z,type:'tab',label:'VSF · KEYENCE TCP 제어',disabled:false,
  info:'모의 명령 · examples/keyence.json 배포 후 차량 진입 → LON → TRG → SIGN OFF. PW,000은 자동 선택.'}]
function add(n,type,name,x,y,to,options={}){
  nodes.push({...options,id:id(n),type,z,name,x,y,wires:to?[[id(to)]]:[]})
}
const debug={active:true,tosidebar:true,complete:'true',targetType:'full'}
for(const [i,d] of devices.entries()){
  const base=100+i*100,y=i?460:130
  d.commands.forEach((cmd,j)=>add(base+j,'inject',cmd,150,y+(j-(d.commands.length-1)/2)*52,base+10,
    {props:[{p:'payload'}],payloadType:'json',payload:JSON.stringify(cmd+'\r'),once:false,repeat:'',crontab:''}))
  add(base+10,'tcp request',d.name+' · '+d.port,410,y,base+11,{server:'127.0.0.1',port:String(d.port),
    out:'char',ret:'buffer',splitc:'0x0D',newline:'',trim:false,tls:''})
  add(base+11,'function','응답 판별',680,y,base+12,{func:'return ('+decode+')(msg,"'+d.kind+'")',outputs:1,libs:[],initialize:'',finalize:''})
  add(base+12,'debug',d.kind,900,y,null,debug)
}
add(1,'catch','통신 및 파싱 오류',410,700,2,{scope:null,uncaught:false})
add(2,'debug','오류 상세',690,700,null,debug)
save('keyence.json',nodes)
