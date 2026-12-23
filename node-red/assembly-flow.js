import {readFileSync,writeFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'

const read=file=>JSON.parse(readFileSync(new URL(file,import.meta.url)))
const sample=read('../examples/assembly-20.json')
const [,opConfig,op]=read('tcp.json')
const [,mbConfig,mbRead]=read('modbus.json')
const labels={barcode:'바코드',vision:'비전',tightening:'체결'}
export function layout(){
  const g=structuredClone(sample)
  g.nodes.forEach((n,i)=>n.devices.forEach(d=>{
    d.port=12000+(i+1)*10+['barcode','tightening','vision'].indexOf(d.kind)+1
  }))
  return g
}

// Functions below are embedded in the Node-RED JSON and have no server dependencies.
function decodePLC(msg,rows){
  const data=msg.payload
  if(!Array.isArray(data)||data.length!==rows.length*24)throw Error('FC03 응답 길이 확인')
  return rows.map((row,i)=>{
    const w=data.slice(i*24,i*24+24)
    const flag=b=>!!(w[0]&(1<<b))
    if(row.ports.some((p,j)=>p!==w[4+j]))throw Error(row.name+' 장비 포트 불일치 · 플로우 재생성 필요')
    const vin=w.slice(11).map(n=>String.fromCharCode(n>>8,n&255)).join('').replace(/\0+$/,'')
    return {kind:'plc',payload:{vin:vin||null,online:flag(0),occupied:flag(1),running:flag(2),
      enabled:flag(3),fault:flag(4),interlock:flag(5),signOffReady:flag(6),repair:flag(7),
      checking:flag(8),qualityGate:flag(9),emergency:flag(10),deviceBusy:flag(11),
      barcodeReady:flag(13),visionReady:flag(14),inputs:w[1],outputs:w[2],transfer:flag(12),transferIndex:w[10],defects:w[3],
      pid:w[7]*65536+w[8],version:w[9]}}
  })
}
function decodeText(msg,context,kind){
  const session=msg._session?.id||''
  const prev=context.get('stream')
  const data=(prev?.session===session?prev.rest:'')+Buffer.from(msg.payload).toString('latin1')
  const rows=data.split('\r'),rest=rows.pop()
  context.set('stream',{session,rest:rest.length<=4096?rest:''})
  if(rest.length>4096)throw Error('TCP 수신 버퍼 초과')
  return [rows.filter(Boolean).map(bytes=>{
    const raw=Buffer.from(bytes,'latin1').toString('utf8')
    if(kind==='barcode'){
      const ok=raw!=='NOREAD'&&raw!=='WRONG-VIN'
      return {kind,payload:{vin:ok?raw:null,ok,raw}}
    }
    const [status,vin,score,mode]=raw.split(',')
    if(!vin||!['OK','NG','ERR'].includes(status)||!Number.isFinite(Number(score)))throw Error('비전 응답 형식 확인')
    return {kind,payload:{vin,ok:status==='OK',status,score:Number(score),mode,raw}}
  })]
}
function decodeTool(msg){
  const p=msg.payload
  if(!p||p.torque==null||p.angle==null)throw Error('MID 0061 토크 또는 각도 누락')
  return {kind:'tightening',payload:{...p,mid:61,vin:String(p.numberVIN??p.vin??'').trim(),
    torque:Number(p.torque),angle:Number(p.angle),ok:['1','true','ok'].includes(String(p.tighteningStatus).trim().toLowerCase())}}
}
function collect(msg,flow,node,station){
  const key='assembly_'+station.code
  const state=flow.get(key)||{}
  const {kind,payload}=msg
  const changed=kind!=='plc'||JSON.stringify(state.plc?.data)!==JSON.stringify(payload)
  const at=new Date().toISOString()
  state[kind]={at,data:payload}
  flow.set(key,state)
  const topic='vsf/assembly/'+station.code+'/'+kind
  const out={topic,payload:{...payload,...station,kind,receivedAt:at}}
  if(kind==='plc')node.status({fill:!payload.online||payload.interlock?'red':payload.occupied?'green':'grey',
    shape:'dot',text:payload.vin||(!payload.online?'오프라인':payload.running?'대기':'정지')})
  return [out,changed?out:null]
}

export function buildFlow(graph=layout(),host='127.0.0.1'){
  if(graph.nodes.length!==sample.nodes.length)throw Error('20공정 + REPAIR 단독 배치를 확인하세요.')
  const rows=graph.nodes.map((n,i)=>{
    const expected=sample.nodes[i]
    const ports=['barcode','tightening','vision'].map(k=>n.devices.find(d=>d.kind===k)?.port||0)
    if(n.name!==expected.name||expected.devices.length!==n.devices.length||
      expected.devices.some(d=>!n.devices.some(v=>v.kind===d.kind&&Number.isInteger(v.port)&&v.port>0&&v.port<=65535)))
      throw Error(expected.name+'의 배포 순서, 장비 구성 또는 TCP 포트를 확인하세요.')
    return {code:expected.id,name:n.name,group:n.group,ports}
  })
  const used=rows.flatMap(r=>r.ports.filter(Boolean))
  if(new Set(used).size!==used.length)throw Error("장비 TCP 포트 중복")
  const id=n=>'a520'+String(n).padStart(12,'0')
  const graphId=id(0)
  const list=[{id:graphId,type:'tab',label:'VSF · 의장 20공정 수집',disabled:false,
    info:'Open Protocol 0061 / TCP CR / Modbus FC03. 공정 출력 1은 전체, 출력 2는 상태 변경과 장비 결과. flow.assembly_TR01 등으로 최근값 조회.'}]
  function add(n,type,name,x,y,wires,extra={}){
    list.push({...extra,id:id(n),z:graphId,type,name,x,y,wires:wires.map(w=>w.map(id))})
  }
  function fn(n,name,x,y,outputs,body){
    add(n,'function',name,x,y,outputs,{func:body,outputs:outputs.length,libs:[],initialize:'',finalize:''})
  }
  const debug={active:true,tosidebar:true,complete:'true',targetType:'full'}
  list.push({...mbConfig,id:id(1),z:graphId,tcpHost:host,name:'VSF · PLC 1502'})
  add(2,'catch','수집 오류',180,60,[[3]],{scope:null,uncaught:false})
  add(3,'debug','연결 및 파싱 오류',530,60,[],debug)
  add(4,'link out','전체 공정 · 실시간 출력',1440,80,[],{mode:'link',links:[]})
  let y=160
  rows.forEach((r,i)=>{
    const base=1000+i*100
    const devices=graph.nodes[i].devices
    const center=y+Math.max(0,devices.length-1)*28
    if(i%5===0){
      const batch=rows.slice(i,i+5)
      const start=1000+i*24
      add(base,'modbus-read','FC03 · '+start,150,y,[[base+1],[]],
        {...mbRead,server:id(1),adr:String(start),quantity:String(batch.length*24)})
      fn(base+1,'PLC '+(i+1)+'~'+(i+batch.length),390,y,batch.map((_,j)=>[base+j*100+80]),
        'return ('+decodePLC+')(msg,'+JSON.stringify(batch)+')')
    }
    devices.forEach(({kind,port},j)=>{
      const k=base+10+j*3,py=y+j*56
      if(kind==='tightening'){
        list.push({...opConfig,id:id(k),z:graphId,controllerIP:host,controllerPort:String(port),name:r.code+' · '+port})
        add(k+1,op.type,r.code+' · 0061',660,py,[[],[k+2]],{...op,config:id(k)})
        fn(k+2,'토크 · 각도',900,py,[[base+80]],'return ('+decodeTool+')(msg)')
      }else{
        add(k+1,'tcp in',r.code+' · '+port,660,py,[[k+2]],{server:'client',host,port:String(port),
          datamode:'stream',datatype:'buffer',newline:'',topic:'',base64:false,trim:false,tls:''})
        fn(k+2,labels[kind],900,py,[[base+80]],'return ('+decodeText+')(msg,context,'+JSON.stringify(kind)+')')
      }
    })
    const {code,name,group}=r
    fn(base+80,name,1160,center,[[4],[base+81]],'return ('+collect+')(msg,flow,node,'+JSON.stringify({code,name,group})+')')
    add(base+81,'debug',r.code+' · 변경 / 검사',1440,center,[],debug)
    y+=Math.max(1,devices.length)*56+52
  })
  return list
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const write=(file,value)=>writeFileSync(new URL(file,import.meta.url),JSON.stringify(value,null,2)+'\n')
  if(process.argv.includes('--live')){
    const url=new URL('/api/mes?equipment=1',process.env.VSF_URL||'http://127.0.0.1:3100')
    const res=await fetch(url,{signal:AbortSignal.timeout(5000)})
    if(!res.ok)throw Error('설비 관리 조회 실패 '+res.status)
    const {stations}=await res.json()
    const nodes=stations.map(s=>({...s,devices:s.apps.filter(a=>a.kind!=='plc')}))
    write('assembly-20-live.json',buildFlow({nodes},process.env.VSF_TCP_HOST||url.hostname))
    console.log('node-red/assembly-20-live.json 생성 완료')
  }else{
    write('../examples/assembly-20-nodered.json',layout())
    write('assembly-20.json',buildFlow())
  }
}
