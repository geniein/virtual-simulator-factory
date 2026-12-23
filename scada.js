import {complete,timerMs} from './recipes.js'
import {deviceState} from './equipment.js'

export function overview(line,shared,now=Date.now()){
  const vehicles=new Map()
  for(const order of line.mes?.orders||[]){
    if(!['running','paused'].includes(order.status))continue
    order.cars.forEach((car,i)=>{
      if(!car.done)vehicles.set(car.id,{model:order.model,recipe:car.recipe,number:i+1,spec:car.spec||'기본'})
    })
  }
  const alarms=[...(line.faults?.active.values()||[])]
  const calls=(line.faults?.history||[]).filter(a=>a.call&&!a.call.closed)
  const stations={}
  for(const n of line.layout.nodes){
    const u=line.units.get(n.id),image=u?.link.image||shared.image
    const sensor=image.I?.[n.input],output=image.Q?.[n.output]
    const car=u?.car||null
    const devices=deviceState(u?.devices||[])
    const defects=car&&line.defects?.(car)
    const count=defects?.length||0
    const called=calls.some(a=>a.station===n.id)
    const fail=image.fault||alarms.some(a=>a.station===n.id)||devices.some(d=>!d.online||car&&d.result?.vin===car&&!d.result.ok)
    const ok=devices.filter(d=>car&&d.result?.vin===car&&(u?.defer?d.result&&(!d.result.count||d.result.step===d.result.count):complete(d.result))).length
    const tool=devices.find(d=>d.kind==='tightening'&&car&&d.result?.vin===car)
    const tightening=tool&&!complete(tool.result)
    const cycle=Math.max(timerMs(u?.program)||0,u?.minCycleMs||0)
    const timed=cycle>0
    const interlock=u&&line.blocked?.(u)
    const elapsed=car&&u.workSince?Math.max(0,u.cycleStart!=null?line.scaled()-u.cycleStart:now-u.workSince):0
    const finished=!!(u?.signOffReady||car&&sensor&&output&&ok===devices.length)
    const remote=Object.entries(u?.link.symbols?.tags||{}).filter(([,slot])=>
      /^[IQ]/.test(slot)&&Number(slot.slice(1))>=16).map(([name,slot])=>({
        name,slot,on:image[slot[0]]?.[Number(slot.slice(1))]??null
      }))
    const hold=devices.find(d=>d.hold)?.hold
    const state=!image.online?'PLC 단절':!u?'공유 PLC':interlock?'인터록 정지':u.repair&&car&&!image.fault&&devices.every(d=>d.online)&&line.held(u)?'수리 대기':
      u.qualityGate&&ok===devices.length?(count?'NG → Repair':'OK → 출고 게이트'):
      u.defer&&line.failed(u)&&!image.fault&&devices.every(d=>d.online)?'NG 기록 · 검사 계속':
      u.reject&&line.failed(u)?'NG 분기 대기':fail?'설비 이상':
      !line.running||!u.enabled?'정지':!car?'대기':hold?hold:u.signOffReady?'SIGN OFF 대기':!sensor?'진입':
      u.repair&&ok<devices.length?'재검사 중':tightening?'체결 '+tool.result.step+'/'+tool.result.count:ok<devices.length?'검사 중':finished?'이송 승인':!image.I[5]?'후공정 대기':'작업 중'

    const progress=!car?0:finished?100:timed?Math.min(99,Math.floor(elapsed*100/cycle)):
      Math.floor(100*((sensor?1:0)+ok)/(devices.length+2))
    Object.defineProperty(stations,n.id,{enumerable:true,value:{
      remote,called,interlock,cycle,defectCount:count,car,arrival:u?.arrival,lastTransfer:u?.lastTransfer,vehicle:vehicles.get(car),state,progress,timed,elapsed,sensor,output,
      pid:u?.pid,port:u?.port,scans:image.scans,devices,alarm:!image.online||!!fail||!!interlock
    }})
  }
  const lanes=line.transportState()
  for(const lane of lanes)for(const item of lane.queue)item.vehicle=vehicles.get(item.vin)
  return {calls,speed:line.speed,emergency:line.emergency,alarms,lanes,version:line.version,running:line.running,completed:line.completed,stations,at:now,fault:!!line.mes?.fault}
}

export function watchScada(ws,line,shared){
  let version=-1
  const send=()=>{
    if(ws.readyState!==1||ws.bufferedAmount>65536)return
    const data=overview(line,shared)
    if(version!==data.version)data.layout=line.layout
    ws.send(JSON.stringify(data))
    version=data.version
  }
  const timer=setInterval(send,1000).unref()
  line.on('state',send)
  ws.on('message',()=>ws.close(1008,'Read only'))
  ws.on('error',()=>ws.terminate())
  ws.once('close',()=>{clearInterval(timer);line.off('state',send)})
  send()
}
