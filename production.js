import {timerMs} from './recipes.js'

export function cycleReport(units,cars){
  const stations=new Map()
  for(const u of units.values())stations.set(u.id,{id:u.id,name:u.name,
    planned:Math.max(timerMs(u.program)||0,u.minCycleMs||0),count:0,total:0,max:0,blocked:0,stopped:0,sampled:0,active:0,
    terminal:!u.normal.length,repair:u.repair})
  for(const c of cars)for(const v of c.path||[]){
    const row=stations.get(v.id)
    if(!row||v.left==null)continue
    const ms=Math.max(0,v.left-v.at)
    if(v.blockedMs!=null){
      row.sampled++
      row.blocked+=v.blockedMs
      row.stopped+=v.stoppedMs
      row.active+=Math.max(0,ms-v.blockedMs-v.stoppedMs)
    }
    row.count++
    row.total+=ms
    row.max=Math.max(row.max,ms)
  }
  const rows=[...stations.values()].map(r=>({...r,average:r.count?Math.round(r.total/r.count):0}))
  const longest=rows.filter(r=>!r.terminal&&!r.repair&&r.count).sort((a,b)=>b.average-a.average)[0]
  if(longest)longest.bottleneck=true
  const candidates=rows.filter(r=>!r.terminal&&!r.repair&&r.sampled)
  for(const r of candidates)r.net=Math.round(r.active/r.sampled)
  const slow=candidates.sort((a,b)=>b.net-a.net)[0]
  if(slow)slow.slowest=true
  return rows
}
// Window counts use MES VINs. RUN time measures operator mode, including blocking.
export function production(mes){
  const now=mes.clock(),orders=mes.orders.filter(o=>o.archivedAt==null)
  const cars=orders.flatMap(o=>o.cars)
  const target=orders.reduce((sum,o)=>sum+(o.status==='cancelled'?o.completed:o.target),0)
  const shipped=cars.filter(c=>c.done!=null)
  const inspected=cars.filter(c=>c.inspection||c.done!=null&&c.path.some(p=>p.attempts?.length||p.results?.length))
  const ng=inspected.filter(c=>c.inspection?c.inspection.ng>0:c.path.some(p=>(p.attempts??p.results??[]).some(r=>!r.ok)))
  const buckets=Array(12).fill(0)
  for(const c of shipped){
    const age=now-c.done
    if(age>=0&&age<3600000)buckets[11-Math.floor(age/300000)]++
  }
  const elapsed=mes.firstRun==null?0:Math.max(0,now-mes.firstRun)
  const run=mes.runMs+(mes.runSince==null?0:Math.max(0,now-mes.runSince))
  const cycles=cycleReport(mes.line.units||new Map(),cars)
  const s=mes.session,t=mes.line.scaled()
  const session={count:s.count,good:s.good,elapsed:s.first==null?0:Math.max(0,t-s.first),
    run:s.run+(s.start==null?0:Math.max(0,t-s.start)),
    ideal:Math.max(0,...cycles.filter(r=>!r.repair&&!r.terminal).map(r=>r.planned))}
  return {cycles,session,now,running:mes.line.running,elapsed,run,target,issued:cars.length,completed:shipped.length,
    wip:cars.length-shipped.length,inspected:inspected.length,ng:ng.length,buckets,
    uph:buckets.reduce((a,b)=>a+b,0),
    orders:orders.map(o=>({id:o.id,model:o.model,status:o.status,target:o.target,completed:o.completed,wip:o.cars.length-o.completed}))}
}

// One session starts at the first START. All durations here use simulation time.
export function oee({elapsed,run,count,good,ideal},target=ideal){
  const availability=elapsed?run/elapsed:null
  const performance=run&&target>0?target*count/run:null
  const quality=count?good/count:null
  const total=performance==null||quality==null||availability==null?null:
    availability*Math.min(1,performance)*quality
  return {availability,performance,quality,total}
}
