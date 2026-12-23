// Edge ids contain a separator which cannot occur in a station id.
export const laneId=(from,to)=>from+':'+to

export function planLanes(graph,old){
  const lanes=new Map()
  for(const {from,to,transport} of graph.edges){
    if(!transport)continue
    const id=laneId(from,to),prev=old.get(id)
    if(prev&&JSON.stringify(prev.config)===JSON.stringify(transport))lanes.set(id,prev)
    else lanes.set(id,{id,from,to,config:{...transport},mode:prev?.mode||'RUN',queue:[],last:null})
  }
  for(const [id,lane] of old){
    if(lane.queue.length&&lane!==lanes.get(id))throw Error('이송 중인 구간은 비운 후 변경하거나 삭제하세요.')
  }
  return lanes
}

export function moving(lane){
  return lane.mode==='RUN'&&(!lane.config.plc||lane.factor>0)
}

export function drive(lane,line){
  if(!lane.config.plc)return
  const u=line.units.get(lane.from),q=u.link.image.Q||[]
  const permitted=line.running&&!line.emergency&&!line.blocked(u)&&q[16]&&!(q[17]&&q[18])
  lane.factor=permitted?(q[17]?0.5:q[18]?2:1):0
}

export function sensors(lane){
  const rows=lane.queue
  return {entry:rows.some(v=>v.position<0.1),occupied:rows.length>0,exit:rows[0]?.position===1,
    fault:lane.mode==='FAULT',motor:moving(lane)}
}

export function space(lane){
  const {capacity,type}=lane.config
  const tail=lane.queue.at(-1)
  return moving(lane)&&lane.queue.length<capacity&&
    (type==='buffer'||!tail||tail.position+1e-9>=1/capacity)
}

// Position is a fraction of total length. A stopped leader also stops its followers.
export function advance(lane,now){
  const dt=lane.last===null?0:Math.max(0,now-lane.last)
  lane.last=now
  if(!moving(lane))return
  const {capacity,type,speed,length}=lane.config
  let limit=1
  for(const item of lane.queue){
    item.position=type==='buffer'?limit:Math.min(limit,item.position+dt*speed*(lane.config.plc?lane.factor:1)/(1000*length))
    if(item.position>1-1e-9)item.position=1
    limit=Math.max(0,item.position-1/capacity)
  }
}

export function load(lane,vin,now){
  const tail=lane.queue.at(-1)
  const position=lane.config.type==='buffer'?(tail?Math.max(0,tail.position-1/lane.config.capacity):1):0
  lane.queue.push({vin,position})
  if(!tail)lane.last=now
}
