import {vehicleSample} from './devices.js'
export const lines = [['TR','트림',5],['CH','샤시',5],['FN','파이널',5]]
export const ids = lines.flatMap(([prefix,,count]) =>
  Array.from({length:count},(_,i)=>prefix+'-'+String(i+1).padStart(2,'0')))

export function factory(mode) {
  return {mode, operation:"auto", cycleMs:3000, paused:false, produced:0, serial:0, history:[],
    stations:ids.map(id=>({id, online:mode==='preview', car:null, last:null}))}
}

export function receive(state,result) {
  const station=state.stations.find(s=>s.id===result.station)
  if(!station) return
  state.history.unshift(result)
  state.history.length=Math.min(200,state.history.length)
  station.last=result
  if(state.mode!=='live' && station.car && station.car===result.vin){
    station.done=result.ok
    if(state.operation==='production' && station===state.stations[0] && result.ok){
      station.awaitVision=true
      station.done=false
    }
  }
}

export function changeOperation(state,operation){
  if(!['auto','manual','production'].includes(operation)||state.mode==='live')return false
  if(operation==='production' && state.devices?.some(d=>d.role!=='mock'))return false
  const first=state.stations[0]
  if(first.awaitVision && operation!=='production'){
    first.awaitVision=false
    first.done=true
  }
  state.operation=operation
  return true
}

export function cycle(state,emit,send,step=false,random=Math.random){
  if(state.paused||state.mode==='live'||(state.operation==='manual'&&!step))return
  const first=state.stations[0]
  const inspecting=first.awaitVision
  scan(state,r=>{
    if(state.operation==='production' && r.station===first.id && first.scanned!==r.vin){
      if(send('HR',r.vin)===undefined)return
      first.scanned=r.vin
    }
    emit(r)
  })
  if(state.operation==='production' && inspecting){
    const raw=vehicleSample('VS',first.car,random)
    if(send('VS',raw)!==undefined && raw.startsWith('OK,')){
      first.awaitVision=false
      first.done=true
    }
  }
  if(state.operation==='auto' && first.car){
    for(const id of ['HR','VS'])send(id,vehicleSample(id,first.car,random))
  }
}

// Scan downstream first so a vehicle moves at most one station per cycle.
export function scan(state,emit) {
  if(state.paused || state.mode==='live') return
  const stations=state.stations
  for(let i=stations.length-1;i>=0;i--){
    const s=stations[i], next=stations[i+1]
    if(!s.online || !s.done || (next && (!next.online || next.car))) continue
    if(next) next.car=s.car
    else state.produced++
    s.car=null
    s.done=false
  }
  if(!stations[0].car && stations[0].online)
    stations[0].car='VSF'+String(++state.serial).padStart(6,'0')
  for(const s of stations){
    if(!s.online || !s.car || s.done || s.awaitVision || s.pending) continue
    const ok=Math.random()>.055
    emit({station:s.id,vin:s.car,ok,torque:+((ok?24:12)+Math.random()*4).toFixed(2),
      angle:Math.floor(100+Math.random()*35),at:new Date().toISOString()})
  }
}
