import {ioMap} from './io.js'
import {timerMs} from '../recipes.js'

export function inhibit(line,station){
  if(line.emergency)return '비상정지'
  for(let u=station;u;u=line.units.get(u.permitFrom)){
    const device=u.devices.find(d=>!d.online)
    const reason=u.guardOpen?'안전문 열림':!u.enabled?'운전 허가 해제':
      !u.link.image.online?'PLC 오프라인':u.link.image.fault|| (device?device.config.kind+' 오프라인':'')
    if(reason)return (u===station?'':u.name+' · ')+reason
  }
  return ''
}

export function equipmentView(line){
  return {version:line.version,running:line.running,emergency:line.emergency,busy:line.busy,
    stations:[...line.units.values()].map(u=>({
      id:u.id,name:u.name,vendor:u.vendor,io:ioMap(line,u),factory:u.factory,lineName:u.lineName,group:u.group,vin:u.car,enabled:u.enabled,guardOpen:u.guardOpen,
      parent:line.units.get(u.permitFrom)?.name,reason:inhibit(line,u),permit:!!u.link.image.I?.[6],
      cycle:Math.max(u.minCycleMs||0,timerMs(u.program)||0),
      apps:[{kind:'plc',online:u.link.image.online,port:u.port,pid:u.pid,error:u.link.image.fault},
        ...u.devices.map(d=>({kind:d.config.kind,recipe:d.config.recipe,online:d.online,pid:d.pid,port:d.port,
          waiting:d.waiting,error:d.error||d.fault||d.hold,latency:d.result?.latency}))]
    }))}
}

export async function operate(line,{operation,station,kind,version,value,pid}){
  if(operation==='emergency'){
    line.emergency=true
    await line.control('stop')
    return
  }
  if(line.busy||version!==line.version)throw Error('설비 처리 중이거나 배포 버전이 변경되었습니다.')
  if(operation==='release'){
    if(line.running||!line.emergency)throw Error('비상정지 상태를 확인하세요.')
    line.emergency=false
    line.publish()
    return
  }
  const u=line.units.get(station)
  if(!u)throw Error('공정을 확인하세요.')
  line.busy=true
  try{
    await line.pending
    if(operation==='guard'||operation==='permit'){
      if(typeof value!=='boolean')throw Error('인터록 설정값 확인')
      if(operation==='guard')u.guardOpen=value
      else u.enabled=value
      return
    }
    const plc=kind==='plc'
    const current=plc?u:u.devices.find(d=>d.config.kind===kind)
    const online=plc?u.link.image.online:current?.online
    if(!current||pid!==current.pid||!['start','stop','restart'].includes(operation)||
      (operation==='start'&&online)||(operation!=='start'&&!online))throw Error('앱 상태가 변경되었습니다. 다시 확인하세요.')
    line.faults?.reconnect?.delete(kind+':'+station)
    u.signOffReady=false
    u.workSince=null
    if(plc){
      const fresh=operation==='stop'?null:await line.start(u.program)
      await line.replaceCpu(u,fresh)
    }else{
      await current.close('관리자 정지')
      if(operation!=='stop'){
        const fresh=await line.device(current.config)
        if(current.result?.vin===u.car)fresh.result=current.result
        u.devices[u.devices.indexOf(current)]=fresh
      }
    }
  }finally{
    for(const v of line.units.values())if(inhibit(line,v)){
      for(const d of v.devices)d.disarm?.()
      v.signOffReady=false
      v.workSince=null
      if(v.link.image.online)v.link.write(64n,0n,()=>{})
    }
    line.busy=false
    line.publish()
  }
}
