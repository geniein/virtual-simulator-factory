import {deviceRecipe} from './recipes.js'
export const groups=['트림','샤시','파이널']
export const address=(bank,n)=>'%'+bank+'X'+Math.floor(n/8)+'.'+n%8
export const signals={
  I:['차량 감지','클램프 고정','판독 OK','체결 OK','검사 OK','후공정 준비','운전 허용'],
  Q:['클램프','바코드 판독','체결','비전 검사','이송']
}
export function validateFlow(doc){
  if(!Array.isArray(doc?.nodes)||!Array.isArray(doc.edges)||doc.nodes.length>150||doc.edges.length>450)throw Error('설비 또는 연결 수 확인')
  const ids=new Set(),links=new Set(),ports=new Set()
  const nodes=doc.nodes.map(({id,name,x,y,group,input,output,program,devices,factory,lineName,qualityGate,permitFrom,minCycleMs,vendor})=>{
    if(typeof id!=='string'||!/^[-\w]{1,64}$/.test(id)||ids.has(id)||
      typeof name!=='string'||!name.trim()||name.length>48||!groups.includes(group)||
      ![x,y].every(n=>Number.isFinite(n)&&Math.abs(n)<=100000)||
      ![input,output].every(n=>n===null||(Number.isInteger(n)&&n>=0&&n<64)))throw Error('설비 이름, 위치 또는 매핑 확인')
    ids.add(id)
    const node={id,name:name.trim(),x,y,group,input,output}
    for(const [key,value] of Object.entries({factory,lineName})){
      if(value===undefined)continue
      if(typeof value!=='string'||!value.trim()||value.length>48||!value.isWellFormed())throw Error('공장과 라인 이름을 확인하세요.')
      node[key]=value.trim()
    }
    if(program!==undefined){
      if(!['st','xml'].includes(program?.format)||typeof program.source!=='string'||!program.source.trim()||
        program.source.length>65536||input!==0||output===null)throw Error('독립 PLC 프로그램과 이송 주소 확인')
      node.program={format:program.format,source:program.source}
      if(permitFrom!==undefined)node.permitFrom=permitFrom
      if(minCycleMs!==undefined){
        if(!Number.isInteger(minCycleMs)||minCycleMs<0||minCycleMs>3600000)throw Error('최소 작업시간 확인')
        node.minCycleMs=minCycleMs
      }
    }
    if(vendor!==undefined){
      const {kind,host,port,base}=vendor||{}
      if(!program||!['mc','s7','cip','modbus'].includes(kind)||typeof host!=='string'||!/^127(\.\d{1,3}){3}$/.test(host)||
        host.split('.').some(n=>Number(n)>255||String(Number(n))!==n)||!Number.isInteger(port)||port<1024||port>65535||ports.has(port))
        throw Error('독립 PLC 통신 설정, 로컬 IP 또는 중복 포트 확인')
      if(kind==='cip'?typeof base!=='string'||!/^(?:[A-Za-z_][A-Za-z0-9_]{0,23})?$/.test(base):
        !Number.isInteger(base)||base<(kind==='s7'?1:0)||base>({mc:16777168,s7:65535,modbus:65472})[kind])
        throw Error('PLC 데이터 시작 주소 확인')
      ports.add(port)
      node.vendor={kind,host,port,base}
    }
    if(qualityGate===true&&program)node.qualityGate=true
    if(devices!==undefined){
      if(!program||!Array.isArray(devices)||devices.length>3)throw Error('독립 PLC의 설비 설정 확인')
      const used=new Set()
      node.devices=devices.map(({kind,port=0,trigger='auto',recipe})=>{
        if(!['barcode','tightening','vision'].includes(kind)||used.has(kind)||
          !Number.isInteger(port)||(port!==0&&(port<1024||port>65535))||
          !(['auto','plc'].includes(trigger)||(['remote','remote-plc'].includes(trigger)&&kind!=='tightening')))throw Error('설비 종류, 트리거 또는 TCP 포트 확인')
        if(port&&ports.has(port))throw Error('다른 설비가 사용하는 TCP 포트입니다.')
        if(port)ports.add(port)
        used.add(kind)
        const override=deviceRecipe(kind,recipe)
        return {kind,port,trigger,...(override?{recipe:override}:{})}
      })
    }
    return node
  })
  const managed=new Set(nodes.filter(n=>n.program).map(n=>n.id))
  const refs=new Map(nodes.map(n=>[n.id,n.permitFrom]))
  for(const n of nodes){
    const seen=new Set([n.id])
    for(let id=n.permitFrom;id!==undefined;id=refs.get(id)){
      if(!managed.has(id)||seen.has(id))throw Error('운전 허가 PLC 누락 또는 순환 연결')
      seen.add(id)
    }
  }
  const drives=new Set()
  const edges=doc.edges.map(({from,to,transport,rework})=>{
    const key=from+'>'+to
    if(!ids.has(from)||!ids.has(to)||from===to||links.has(key))throw Error('잘못된 연결')
    links.add(key)
    if(rework!==undefined&&typeof rework!=='boolean')throw Error('NG 분기 설정 확인')
    const route=rework?{from,to,rework}:{from,to}
    if(transport===undefined)return route
    if(!managed.has(from))throw Error('이송 구간은 독립 PLC 공정에만 설정할 수 있습니다.')
    const {type,capacity,length,speed}=transport||{}
    if(!['buffer','conveyor'].includes(type)||!Number.isInteger(capacity)||capacity<1||capacity>100)
      throw Error('이송 방식 또는 적재량(1~100대)을 확인하세요.')
    if(transport.plc!==undefined&&typeof transport.plc!=='boolean')throw Error('PLC 구동 설정 확인')
    if(transport.plc){
      const station=nodes.find(n=>n.id===from)
      if(type!=='conveyor'||drives.has(from)||[16,17,18].includes(station.output))
        throw Error('출발 PLC당 컨베이어 하나만 지정하고 이송 승인과 Q16~18을 분리하세요.')
      drives.add(from)
    }
    if(type==='buffer')return {...route,transport:{type,capacity}}
    if(![length,speed].every(v=>Number.isFinite(v)&&v>0&&v<=100000))
      throw Error('길이와 속도는 0보다 크고 100000 이하여야 합니다.')
    return {...route,transport:{type,capacity,length,speed,...(transport.plc?{plc:true}:{})}}
  })
  if(edges.some(e=>managed.has(e.from)!==managed.has(e.to)))throw Error('독립 PLC와 공유 PLC 구간은 분리하세요.')
  return {nodes,edges}
}

// A demonstration of three independent bindings; no program logic lives in the canvas.
export function exampleFlow(){
  const nodes=groups.map((group,i)=>({
    id:'demo-'+i,group,name:['차량 감지','조립 확인','배출 승인'][i],
    x:35+i*250,y:90+i*95,input:8+i,output:8+i
  }))
  return {nodes,edges:nodes.slice(1).map((n,i)=>({from:nodes[i].id,to:n.id}))}
}

export const stationProgram=`PROGRAM Station
VAR
  Present AT %IX0.0 : BOOL;
  Ready AT %IX0.5 : BOOL;
  Enabled AT %IX0.6 : BOOL;
  Transfer AT %QX0.4 : BOOL;
  Work : TON;
END_VAR
Work(IN := Present AND Enabled, PT := T#2s);
Transfer := Work.Q AND Ready;
END_PROGRAM`

export function lineExample(withDevices=false){
  const g=exampleFlow()
  const kinds=['barcode','tightening','vision']
  return {...g,nodes:g.nodes.map((n,i)=>({...n,name:n.group+' 01',input:0,output:4,
    program:{format:'st',source:stationProgram},
    ...(withDevices?{devices:[{kind:kinds[i],port:0,trigger:'auto'}]}:{})
  }))}
}

export function reworkExample(){
  const g=lineExample(true)
  const [,tool,end]=g.nodes
  end.x=855
  end.y=185
  g.nodes.push({...tool,id:'demo-repair',name:'체결 재작업',x:570,y:440,program:{...tool.program}})
  g.edges.push({from:tool.id,to:'demo-repair',rework:true},{from:'demo-repair',to:end.id})
  return g
}

export function checkRework({nodes,edges}){
  const branches=edges.filter(e=>e.rework)
  for(const {from,to} of branches){
    const source=nodes.find(n=>n.id===from),dest=nodes.find(n=>n.id===to)
    if(source?.qualityGate)continue
    if(!source?.program||!dest?.program||!source.devices?.length||
      source.devices.some(d=>!dest.devices?.some(v=>v.kind===d.kind)))
      throw Error('재작업 공정에는 출발 공정의 모든 검사 설비가 필요합니다.')
    if(branches.filter(e=>e.from===from).length!==1||edges.some(e=>e.to===to&&!e.rework)||branches.some(e=>e.from===to))
      throw Error('공정마다 NG 분기는 하나만 허용하며 재작업 공정에는 NG 경로만 진입할 수 있습니다.')
  }
}

// Only stations leading to a final quality gate defer NG disposition.
export function qualityRoute({nodes,edges}){
  const deferred=new Set(),repairs=new Set()
  const outgoing=id=>edges.filter(e=>e.from===id)
  for(const gate of nodes.filter(n=>n.qualityGate)){
    const paths=outgoing(gate.id)
    const repair=paths.find(e=>e.rework),direct=paths.find(e=>!e.rework)
    const exit=outgoing(repair?.to)
    if(!gate.program||paths.length!==2||!repair||!direct||repair.transport||exit.length!==1||
      exit[0].transport||exit[0].to!==direct.to||exit[0].rework||outgoing(direct.to).length||
      edges.filter(e=>e.to===repair.to).length!==1||nodes.find(n=>n.id===repair.to)?.devices?.length)
      throw Error('종합검사는 SIGN OFF와 독립 Repair PLC로 분기하고, 장비 없는 Repair는 SIGN OFF에 직접 연결하세요.')
    repairs.add(repair.to)
    const visit=id=>{
      if(deferred.has(id))return
      deferred.add(id)
      for(const e of edges.filter(e=>e.to===id)){
        if(e.rework||outgoing(e.from).length!==1)throw Error('종합검사 전에는 별도 분기 없이 본선으로 연결하세요.')
        visit(e.from)
      }
    }
    visit(gate.id)
  }
  return {deferred,repairs}
}
