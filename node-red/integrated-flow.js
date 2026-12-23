import {layout,buildFlow} from './assembly-flow.js'
import {buildOpcua} from './opcua-flow.js'
import {writeFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'

export function integratedLayout(){
  const g=layout()
  const drives=new Set()
  for(const e of g.edges)if(e.transport?.type==='conveyor'){
    e.transport.plc=true
    drives.add(e.from)
  }
  for(const n of g.nodes){
    for(const d of n.devices)if(d.kind!=='tightening')d.trigger='remote-plc'
    const [vars,body]=n.program.source.split('END_VAR')
    const tags={RemoteHold:'I4.0'}
    let logic=''
    if(drives.has(n.id)){
      Object.assign(tags,{CvRun:'I2.0',CvSlow:'I2.1',CvFast:'I2.2',CvEntry:'I1.2',CvOccupied:'I1.3',
        CvExit:'I1.4',CvFault:'I1.5',CvMoving:'I1.6',Motor:'Q2.0',SlowOut:'Q2.1',FastOut:'Q2.2'})
      logic=`Motor := Enabled AND CvRun AND NOT CvFault AND NOT (CvSlow AND CvFast);
SlowOut := Motor AND CvSlow;
FastOut := Motor AND CvFast;
`
    }
    n.program.source=vars+Object.entries(tags).map(([k,v])=>'  '+k+' AT %'+v[0]+'X'+v.slice(1)+' : BOOL;\n').join('')+
      'END_VAR'+body.replace('END_PROGRAM',logic+'END_PROGRAM').replace(/\bEnabled\b/g,'(Enabled AND NOT RemoteHold)')
  }
  return g
}

// Embedded Node-RED function. Only explicit operator commands enable external triggers.
export function control(msg,flow,node,rows){
  const p=msg.payload
  const r=rows.find(s=>s.code===p.code)
  const out=[]
  const send=(i,m)=>{(out[i]??=[]).push(m)}
  const history=flow.get('vins')||[]
  if(p.action==='history')return [{payload:p.vin?history.find(h=>h.vin===p.vin)||null:history}]
  if(p.kind){
    const counts=flow.get('vsfReceived')||{}
    const key=p.code+'_'+p.kind
    const valid=p.kind==='plc'?p.online&&p.version!=null:p.kind==='tightening'?
      Number.isFinite(p.torque)&&Number.isFinite(p.angle):!!p.raw
    if(valid){
      counts[key]={at:Date.now(),n:(counts[key]?.n||0)+1}
      flow.set('vsfReceived',counts)
    }
    const vin=p.vin||(p.kind==='barcode'&&flow.get('assembly_'+p.code)?.plc?.data.vin)
    if(vin){
      let h=history.find(v=>v.vin===vin)
      if(!h){h={vin,events:[]};history.unshift(h);history.length=Math.min(history.length,100)}
      if(p.kind!=='plc'||h.station!==p.code){
        if(p.kind==='plc')h.station=p.code
        h.events.push(p)
        if(h.events.length>500)h.events.shift()
        flow.set('vins',history)
      }
    }
    if(p.kind!=='plc'||!flow.get('automatic')||!vin||!p.online||!p.running||!p.enabled||
      p.emergency||p.interlock||p.fault||p.deviceBusy)return
    for(const k of ['barcode','vision'])if(p[k+'Ready']&&r[k]){
      const key=p.code+'_'+k,last=flow.get(key)
      if(last?.vin===vin&&Date.now()-last.time<2000)continue
      flow.set(key,{vin,time:Date.now()})
      send(r[k],{payload:Buffer.from(k==='barcode'?'LON\r':'TRG\r')})
    }
    return out
  }
  const ua=flow.get('vsfOpcua')
  if(p.action==='stop')flow.set('automatic',false)
  if(!ua||!(Date.now()-Date.parse(ua.at)<5000)||ua.stations.length!==rows.length||
    rows.some((s,i)=>s.name!==ua.stations[i].Name))throw Error('통합 예제 배포 및 OPC UA 수신 확인')
  function speed(s,value){
    if(!s.drive||![0,1,3,5].includes(value))throw Error('컨베이어 구동값 확인')
    send(1,{payload:{fc:6,unitid:1,address:10000+s.i*64,quantity:1,value}})
  }
  if(['start','stop'].includes(p.action)){
    for(const s of rows)if(s.drive)speed(s,p.action==='start'?1:0)
    flow.set('automatic',p.action==='start')
    node.status({fill:p.action==='start'?'green':'grey',shape:'dot',text:'자동 트리거 '+p.action})
  }else if(!r)throw Error('공정 코드 확인')
  else if(p.action==='speed')speed(r,p.value)
  else if(p.action==='hold'&&typeof p.value==='boolean'){
    send(2,{topic:'ns='+flow.get('vsfUaNs')+';s=VSF.PLC.'+encodeURIComponent(ua.stations[r.i].id)+'.Input32',
      datatype:'Boolean',payload:p.value})
  }else if(['barcode','vision'].includes(p.action)&&r[p.action]&&
    (p.action==='barcode'?/^(LON|LOFF|RESET)$/:/^(TRG|PR|PW,00[0-3]|RESET)$/).test(p.value)){
    send(r[p.action],{payload:Buffer.from(p.value+'\r')})
  }else if(p.action==='tool'&&r.tool&&[18,42,43].includes(p.mid)){
    if(p.mid===18&&![0,1,2,3].includes(p.value))throw Error('Pset 확인')
    send(r.tool[p.mid],{payload:p.mid===18?{parameterSetID:p.value}:{}})
  }else throw Error('지원하지 않는 명령')
  return out
}

export function integratedFlow(g=integratedLayout()){
  const list=buildFlow(g)
  const tab=list[0]
  tab.label='VSF · 의장 20공정 통합 제어'
  tab.info='assembly-20-control 전용. OPC UA 연결 후 시운전 시작. 정지는 두 컨베이어와 자동 트리거에만 적용.'
  const id=i=>'ac20'+String(i).padStart(12,'0')
  for(const n of list){
    if(n.y)n.y+=650
    if(n.func?.includes('function collect('))n.wires[0].push(id(0))
  }
  // Read-only test telemetry. No station values, VINs or equipment commands over HTTP.
  const ua=buildOpcua().slice(1).filter(n=>n.type!=='catch')
  for(const n of ua){
    n.z=tab.id
    if(n.name==='태그 목록 생성')n.func="flow.set('vsfUaNs',msg.ns)\n"+n.func
    list.push(n)
  }
  const add=(i,type,name,x,y,wires,props={})=>list.push({...props,id:id(i),z:tab.id,type,name,x,y,wires})
  const debug={active:true,tosidebar:true,complete:'true',targetType:'full'}
  add(5,'http in','수신 검증',150,520,[[id(6)]],{method:'get',url:'/vsf/received',upload:false,swaggerDoc:''})
  add(6,'function','통신별 수신 횟수',420,520,[[id(7)]],{outputs:1,libs:[],initialize:'',finalize:'',
    func:`const ua=flow.get('vsfOpcua')
msg.headers={'Cache-Control':'no-store'}
msg.payload={at:Date.now(),ua:Date.parse(ua?.at),online:ua?.stations.filter(s=>s.Online).length,
  received:flow.get('vsfReceived')||{}}
return msg`})
  add(7,'http response','검증 응답',680,520,[],{statusCode:'',headers:{}})
  add(1,'debug','VIN 이력',2180,80,[],debug)
  add(2,'debug','장비 응답',2800,440,[],debug)
  add(3,'modbus-flex-write','컨베이어 FC06',2180,150,[[id(2)],[]],
    {server:list[1].id,showErrors:true,showWarnings:true,keepMsgProperties:true})
  add(4,'OpcUa-Client','공정 보류 I32',2180,230,[[id(2)],[],[]],{...ua[2],action:'write'})
  const wires=[[id(1)],[id(3)],[id(4)]]
  const rows=g.nodes.map(({id:code,name,devices},i)=>{
    const row={code,name,i,drive:g.edges.some(e=>e.from===code&&e.transport?.plc)}
    function route(type,label,props){
      const port=wires.length
      add(100+port,type,code+' · '+label,2360,180+port*60,[[id(2)]],props)
      wires.push([id(100+port)])
      return port
    }
    for(const {kind,port} of devices){
      if(kind==='tightening'){
        const config=list.find(n=>n.type==='op config'&&Number(n.controllerPort)===port).id
        const op=list.find(n=>n.type==='op node'&&n.config===config)
        row.tool={}
        for(const mid of [42,43,18])row.tool[mid]=route(op.type,'MID '+mid,{...op,midGroup:String(mid),outputs:1,autoSubscribe:false})
      }else row[kind]=route('tcp request',kind,{server:'127.0.0.1',port:String(port),out:'char',ret:'buffer',splitc:'0x0D',newline:'',trim:false,tls:''})
    }
    return row
  })
  add(0,'function','통합 제어',1820,840,wires,{outputs:wires.length,libs:[],initialize:"flow.set('automatic',false)",
    finalize:'',func:'return ('+control+')(msg,flow,node,'+JSON.stringify(rows)+')'})
  const buttons=[['시운전 시작','start'],['이송 및 자동 트리거 정지','stop'],['VIN 이력','history'],
    ...['TR07','CH06'].flatMap(code=>[0,3,1,5].map((v,i)=>[code+' '+['정지','저속','정속','고속'][i],'speed',code,v])),
    ['TR07 보류','hold','TR07',true],['TR07 해제','hold','TR07',false],
    ['TR01 스캔','barcode','TR01','LON'],['TR01 초기화','barcode','TR01','RESET'],
    ['TR03 검사','vision','TR03','TRG'],['TR03 초기화','vision','TR03','RESET'],
    ['TR05 정지','tool','TR05',0,42],['TR05 허용','tool','TR05',0,43],
    ['TR05 Pset 1','tool','TR05',1,18],['TR05 자동','tool','TR05',0,18]]
  buttons.forEach(([name,action,code,value,mid],i)=>add(20+i,'inject',name,1300+Math.floor(i/11)*260,60+i%11*54,
    [[id(0)]],{props:[{p:'payload'}],payload:JSON.stringify({action,code,value,mid}),payloadType:'json',once:false,repeat:'',crontab:''}))
  return JSON.parse(JSON.stringify(list).replaceAll('a5200000','ac210000').replaceAll('a4840000','ac220000'))
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  for(const [path,value] of [['../examples/',integratedLayout()],['',integratedFlow()]])
    writeFileSync(new URL(path+'assembly-20-control.json',import.meta.url),JSON.stringify(value,null,2)+'\n')
}
