import {Scenario} from './scenario.js'
import {equipmentView,operate} from './plc/operations.js'
import {monitor} from './plc/watch.js'
import {production} from './production.js'
import {planRecipes,effectiveRecipe} from './recipes.js'
import {createHash,randomUUID} from 'node:crypto'

const active=o=>['running','paused'].includes(o.status)
const check=(condition,msg)=>{if(!condition)throw Error(msg)}

export class Mes{
  orders=[]
  jobs=new Map()
  dirty=new Set()
  writing=Promise.resolve()
  constructor(line,db=null,clock=Date.now){
    this.line=line
    this.scenario=new Scenario(this)
    this.db=db
    this.clock=clock
    this.runMs=0
    this.trackRun(line.running)
  }
  session={run:0,count:0,good:0}
  trackRun(running){
    const t=this.line.scaled(),s=this.session
    if(running){s.first??=t;s.start??=t}
    else if(s.start!=null){s.run+=Math.max(0,t-s.start);delete s.start}
    const now=this.clock()
    if(running){
      this.firstRun??=now
      this.runSince??=now
    }else if(this.runSince!=null){
      this.runMs+=Math.max(0,now-this.runSince)
      this.runSince=null
    }
  }
  resetPreview(){
    const orders=this.orders.filter(o=>o.archivedAt==null)
    const vins=[...this.line.units.values()].map(u=>u.car).filter(Boolean)
    for(const lane of this.line.lanes.values())for(const car of lane.queue)vins.push(car.vin)
    const snapshot=JSON.stringify([this.line.version,orders.map(o=>[o.id,o.status]),vins])
    return {orders:orders.filter(o=>active(o)||o.status==='planned').length,vehicles:vins.length,
      token:createHash('sha256').update(snapshot).digest('hex')}
  }
  async resetSimulation(token){
    check(!this.scenario.order&&!this.scenario.busy,'시나리오를 먼저 종료하세요.')
    const line=this.line
    check(!line.running,'라인 STOP 후 시뮬레이션을 초기화하세요.')
    check(!line.busy&&!this.fault,'배포 또는 복구 중입니다.')
    check(token===this.resetPreview().token,'작업지시 또는 재공 차량이 변경되었습니다. 다시 확인하세요.')
    await line.control('reset',async()=>{
      check(token===this.resetPreview().token,'재공 상태가 변경되었습니다. 다시 확인하세요.')
      await this.flush()
      const now=this.clock()
      const archived=this.orders.filter(o=>o.archivedAt==null).map(o=>{
        const cancelled=active(o)||o.status==='planned'
        return {...o,archivedAt:now,...(cancelled?{status:'cancelled',finished:now}:{}),
          cars:o.cars.map(c=>c.done!=null?c:{...c,removedAt:now,path:c.path.map((p,i)=>i===c.path.length-1?{...p,left:now}:p)})}
      })
      // A single PostgreSQL statement prevents partial cancellation on restart.
      if(this.db&&archived.length)await this.db.query(
        "INSERT INTO vsf_orders (id,data) SELECT obj->>'id',obj FROM jsonb_array_elements($1::jsonb) AS obj ON CONFLICT(id) DO UPDATE SET data=excluded.data",
        [JSON.stringify(archived)])
      this.orders=[...archived,...this.orders.filter(o=>o.archivedAt!=null)]
      this.jobs.clear()
      this.session={run:0,count:0,good:0}
      this.firstRun=this.runSince=null
      this.runMs=0
    })
  }
  async init(){
    if(this.db){
      await this.db.query('CREATE TABLE IF NOT EXISTS vsf_orders (id text PRIMARY KEY, data jsonb NOT NULL)')
      this.orders=(await this.db.query('SELECT data FROM vsf_orders')).rows.map(r=>r.data).sort((a,b)=>b.created-a.created)
    }
    for(const o of this.orders.filter(active)){
      if(o.scenario&&!o.outcome)o.outcome='서버 재시작으로 중단'
      this.route(o.entry)
      for(const car of o.cars.filter(c=>!c.done)){
        this.jobs.set(car.id,{car,order:o})
        const last=car.path.at(-1)
        const lane=this.line.lanes.get(last.id)
        if(lane){
          check(lane.queue.length<lane.config.capacity,'이송 구간 복구 용량 확인')
          lane.queue.push({vin:car.id,position:last.position??0,entered:last.at})
        }else{
          const u=this.line.units.get(last.id)
          check(u&&!u.car,'재공 차량 복구 위치 확인')
          u.car=car.id
          u.round=last.repairs?.length||0
          u.checking=u.round>0
          for(const d of u.devices){
            const previous=last.attempts?.slice(last.repairs?.at(-1)?.start??0).findLast(r=>r.kind===d.config.kind)
            if(previous)d.result=previous
          }
        }
      }
      o.status='paused'
      this.dirty.add(o)
    }
    for(const lane of this.line.lanes.values()){
      lane.queue.sort((a,b)=>a.entered-b.entered||b.position-a.position)
      lane.last=this.line.scaled()
      for(const item of lane.queue)delete item.entered
    }
    await this.flush()
    this.line.mes=this
    if(this.db)this.retry=setInterval(()=>{
      if(this.fault&&!this.line.units.size)this.flush().catch(()=>{})
    },2000).unref()
    return this
  }
  flush(){
    if(!this.db){this.dirty.clear();return Promise.resolve()}
    const save=async()=>{
      for(const o of [...this.dirty]){
        this.dirty.delete(o)
        try{
          await this.db.query('INSERT INTO vsf_orders VALUES ($1,$2) ON CONFLICT(id) DO UPDATE SET data=excluded.data',[o.id,JSON.stringify(o)])
        }catch(e){
          this.dirty.add(o)
          this.fault=true
          console.error(e)
          throw Error('MES 저장 지연 · 자동 재시도 중')
        }
      }
      this.fault=false
    }
    this.writing=this.writing.then(save,save)
    return this.writing
  }
  entries(){
    const targets=new Set([...this.line.units.values()].flatMap(u=>u.targets))
    return [...this.line.units].filter(([id])=>!targets.has(id)).map(([id,u])=>({id,name:u.name,online:u.link.image.online,enabled:u.enabled,car:u.car}))
  }
  route(entry){
    check(this.entries().some(u=>u.id===entry),'독립 PLC 라인의 첫 공정을 선택하세요.')
    const visiting=new Set(),seen=new Set()
    const visit=id=>{
      check(!visiting.has(id),'순환 경로는 MES 투입이 불가능합니다.')
      if(seen.has(id))return
      visiting.add(id)
      for(const next of this.line.units.get(id).targets)visit(next)
      visiting.delete(id)
      seen.add(id)
    }
    visit(entry)
    return seen
  }
  reserved(id){return this.orders.some(o=>active(o)&&o.entry===id)}
  guard(graph){
    check(!this.scenario.order&&!this.scenario.busy,'시나리오 종료 후 배포하세요.')
    for(const o of this.orders.filter(active)){
      const route=this.route(o.entry)
      for(const id of route){
        const n=graph.nodes.find(n=>n.id===id)
        const targets=graph.edges.filter(e=>e.from===id).map(e=>e.to)
        check(n?.program&&!!n.qualityGate===this.line.units.get(id).qualityGate&&graph.edges.find(e=>e.from===id&&e.rework)?.to===this.line.units.get(id).reject&&JSON.stringify(targets)===JSON.stringify(this.line.units.get(id).targets)&&
          !graph.edges.some(e=>e.to===o.entry),'작업 중인 MES 경로는 변경할 수 없습니다.')
      }
    }
  }
  quality(vin){
    const cars=this.orders.flatMap(o=>o.cars)
    const rows=cars.map(car=>{
      const last=car.path.at(-1)
      const failures=car.path.flatMap(v=>(v.attempts??v.results??[]).filter(r=>!r.ok))
      const verdict=car.inspection?(car.inspection.ng?
        (car.path.some(v=>v.repairs?.some(r=>r.confirmed))?'NG · 수리 완료':'NG · 수리 필요'):'OK'):'–'
      return {vin:car.id,model:car.model,station:last.name,done:!!car.done,removed:car.removedAt!=null,verdict,
        failures:failures.length,code:failures.at(-1)?.code}
    })
    const queue=[]
    for(const u of this.line.units.values()){
      if(!u.car||!u.repair)continue
      const waiting=this.line.held(u)
      queue.push({defects:u.finalRepair?this.line.defects(u.car):undefined,vin:u.car,station:u.id,name:u.name,round:u.round||0,waiting,
        available:waiting&&this.line.running&&!this.line.blocked(u)&&
          u.devices.every(d=>d.online&&!d.waiting)&&!this.fault})
    }
    return {version:this.line.version,queue,rows,car:cars.find(c=>c.id===vin)}
  }
  async repair({station,vin,version,note,round,confirmed}){
    const line=this.line
    check(!line.busy&&!this.fault,'배포 또는 복구 중입니다.')
    check(typeof note==='string'&&note.trim()&&note.length<=200,'수리 내용을 200자 이내로 입력하세요.')
    line.busy=true
    try{
      await line.pending
      const u=line.units.get(station)
      check(version===line.version&&u?.repair&&vin&&u.car===vin&&line.held(u)&&round===(u.round||0),
        '차량 또는 수리 차수가 변경되었습니다.')
      check(line.running&&!line.blocked(u)&&u.devices.every(d=>d.online&&!d.waiting),
        '라인 가동 및 설비 상태를 확인하세요.')
      if(u.finalRepair){
        const defects=line.defects(vin)
        check(defects.length&&Array.isArray(confirmed)&&defects.every((_,i)=>confirmed.includes(i)),'모든 불량 항목의 수리를 확인하세요.')
      }
      const job=this.jobs.get(vin)
      if(job){
        const visit=job.car.path.at(-1)
        check(visit.id===station,'재작업 위치 확인')
        visit.repairs??=[]
        visit.repairs.push({...(u.finalRepair?{confirmed}:{}),at:this.clock(),note:note.trim(),start:visit.attempts?.length||0})
        this.dirty.add(job.order)
      }
      u.round=round+1
      u.checking=true
      u.signOffReady=false
      for(const d of u.devices)d.result=null
      await this.flush()
    }finally{line.busy=false}
  }
  async command({action,config,operation,pid,value,kind,id,model,entry,target,seconds,start,sequence=[],recipe,station,vin,version,mode,note,round,confirmed,token}){
    if(action==='scenario-start')return this.scenario.start(config,version)
    if(action==='scenario-stop')return this.scenario.stop(id)
    if(action==='speed'){
      check(!this.line.busy&&this.line.version===version,'배포 버전 확인')
      this.line.setSpeed(value)
      return
    }
    if(action==='equipment')return operate(this.line,{operation,pid,value,kind,station,version})
    if(action==='simulation-reset')return this.resetSimulation(token)
    if(action==='repair')return this.repair({station,vin,version,note,round,confirmed})
    if(action==='transport'){
      this.line.setLane(id,mode,version)
      return null
    }
    if(action==='sign-off'){
      await this.line.signOff({station,vin,version})
      return null
    }
    if(['line-start','line-stop','line-reset'].includes(action)){
      await this.line.control(action.slice(5))
      return null
    }
    check(!this.line.busy&&!this.fault,'배포 또는 복구 중입니다.')
    const now=this.clock()
    let o=this.orders.find(o=>o.id===id)
    if(action==='plan'){
      this.route(entry)
      check(typeof model==='string'&&model.trim()&&model.length<=40,'차종을 확인하세요.')
      check(Number.isInteger(target)&&target>=1&&target<=1000,'목표는 1~1000대입니다.')
      check(Number.isFinite(seconds)&&seconds>=0.25&&seconds<=86400,'투입 간격은 0.25~86400초입니다.')
      check(start==null||Number.isSafeInteger(start)&&start>0&&start<8640000000000000,'시작 시각 확인')
      check(Array.isArray(sequence)&&sequence.length<=target,'생산 순서는 목표 수량 이내로 입력하세요.')
      const specs=sequence.map(row=>{
        check(typeof row==='string'&&row.trim()&&row.length<=120,'차량 사양은 한 줄에 120자 이내입니다.')
        return row.trim()
      })
      let number
      do{number=randomUUID()}while(this.orders.some(p=>p.id.slice(0,8)===number.slice(0,8)))
      o={id:number,created:now,model:model.trim(),entry,name:this.line.units.get(entry).name,
        recipes:planRecipes(model,specs,recipe),sequence:specs,target,seconds,start:start??now,status:'planned',cars:[],completed:0}
      this.orders.unshift(o)
    }else{
      check(o&&o.archivedAt==null,'작업지시를 찾을 수 없습니다.')
      if(action==='start'&&['planned','paused'].includes(o.status)){
        this.route(o.entry)
        check(!this.orders.some(p=>p!==o&&active(p)&&p.entry===o.entry),'해당 투입구에 작업지시가 있습니다.')
        o.status='running'
        o.started??=now
      }else if(action==='pause'&&o.status==='running')o.status='paused'
      else if(action==='cancel'&&o.completed===o.cars.length&&o.status!=='done')o.status='cancelled'
      else throw Error('작업 상태와 재공 수량을 확인하세요.')
    }
    this.dirty.add(o)
    await this.flush()
    return o.id
  }
  jobFor(u,kind){
    const job=this.jobs.get(u.car)
    if(!job)return
    const {order,car}=job,visit=car.path.at(-1)
    if(visit.id!==u.id)return
    const recipe=effectiveRecipe(car.recipe,u.devices.find(d=>d.config.kind===kind)?.config.recipe)
    if(!recipe)return
    const previous=visit.attempts?.slice(visit.repairs?.at(-1)?.start??0).findLast(r=>r.kind===kind)
    const step=kind==='tightening'&&previous?
      Math.min(recipe.count,previous.step+Number(u.defer||previous.ok)):1
    return {recipe,step,ngRate:order.outcome?undefined:order.scenario?.rates[kind],record:result=>{
      if(result.vin!==car.id||visit.left)return
      visit.attempts??=[]
      visit.attempts.push({...result,kind})
      this.dirty.add(order)
    }}
  }
  async before(){
    if(this.fault)await this.flush()
    if(!this.line.running)return
    const now=this.clock()
    for(const o of this.orders){
      if(o.status!=='running'||now<o.start||now<(o.next||0)||o.cars.length>=o.target)continue
      const u=this.line.units.get(o.entry)
      if(!u||this.line.blocked(u)||u.car)continue
      u.car='M-'+o.id.slice(0,8)+'-'+(o.cars.length+1)
      const index=o.cars.length
      o.cars.push({id:u.car,number:index+1,model:o.model,recipe:o.recipes?.[index%o.recipes.length],spec:o.sequence?.length?o.sequence[index%o.sequence.length]:'기본',path:[{id:o.entry,name:u.name,at:now}]})
      this.jobs.set(u.car,{car:o.cars.at(-1),order:o})
      o.next=now+Math.round(o.seconds*1000/this.line.speed)
      this.dirty.add(o)
    }
    if(this.dirty.size)await this.flush()
  }
  samples=new WeakMap()
  sample(u,phase){
    const visit=this.jobs.get(u.car)?.car.path.at(-1)
    if(!visit||visit.id!==u.id)return
    const now=this.clock(),prev=this.samples.get(visit)
    visit.blockedMs??=0
    visit.stoppedMs??=0
    if(prev&&prev.phase)visit[prev.phase]+=Math.max(0,now-prev.at)
    this.samples.set(visit,{phase,at:now})
  }
  async after(signedVin){
    const now=this.clock(),positions=new Map()
    for(const [id,u] of this.line.units)if(u.car)positions.set(u.car,id)
    const moving=new Map()
    for(const lane of this.line.lanes.values())for(const item of lane.queue){
      positions.set(item.vin,lane.id)
      moving.set(item.vin,item)
    }
    for(const o of this.orders.filter(active)){
      for(const car of o.cars){
        if(car.done)continue
        const id=positions.get(car.id),last=car.path.at(-1)
        const lane=this.line.lanes.get(id)
        if(last.id===id){
          if(lane){
            const position=moving.get(car.id).position
            if(last.position!==position&&(position===1||now-(last.updated??last.at)>=1000)){
              last.position=position
              last.updated=now
              this.dirty.add(o)
            }
          }
          continue
        }
        if(!id&&car.id!==signedVin)throw Error('출고 승인 없는 차량의 위치를 확인하세요.')
        if(this.line.units.get(last.id)?.qualityGate){
          car.inspection={at:now,ng:car.defects?.length||0}
        }
        last.left=now
        const results=(this.line.units.get(last.id)?.devices||[]).filter(d=>d.result?.vin===car.id)
        if(results.length)last.results=results.map(d=>({kind:d.config.kind,...d.result}))
        if(lane){
          const kind=lane.config.type==='buffer'?'버퍼':'컨베이어'
          car.path.push({id,name:kind+' · '+this.line.units.get(lane.from).name+' → '+this.line.units.get(lane.to).name,
            at:now,position:moving.get(car.id).position})
        }else if(id)car.path.push({id,name:this.line.units.get(id).name,at:now})
        else{
          this.jobs.delete(car.id)
          car.done=now
          this.session.count++
          if(!car.inspection?.ng&&!car.path.some(v=>v.repairs?.length||
            (v.attempts??v.results??[]).some(r=>!r.ok)))this.session.good++
          if(++o.completed===o.target){o.status='done';o.finished=now}
        }
        this.dirty.add(o)
      }
    }
    if(this.dirty.size)await this.flush()
  }
  view(id){
    const orders=this.orders.map(({cars,...o})=>{
      const u=this.line.units.get(o.entry)
      const waiting=o.status!=='running'?'':cars.length===o.target?'출고 대기':
        !this.line.running?'라인 정지':this.clock()<o.start?'예약':!u?.link.image.online?'PLC 연결 대기':u.link.image.fault?'PLC 고장':!u.enabled?'운전 정지':
        this.line.blocked(u)|| (u.car?'투입구 점유':this.clock()<o.next?'간격 대기':'투입 대기')
      return {...o,issued:cars.length,wip:o.archivedAt!=null?0:cars.length-o.completed,waiting}
    })
    return {speed:this.line.speed,emergency:this.line.emergency,reset:this.resetPreview(),version:this.line.version,lanes:this.line.transportState(),signOff:this.line.waitingSignOff(),running:this.line.running,entries:this.entries(),orders,vehicles:this.orders.find(o=>o.id===id)?.cars||[],fault:this.fault}
  }
}

export function mesApi(mes){
  return async(req,res)=>{
    const send=(code,data)=>res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(data))
    if(!mes)return send(403,{error:'시뮬레이션 모드에서 사용하세요.'})
    try{
      if(req.method==='GET'){
        const q=new URL(req.url,'http://localhost').searchParams
        if(q.has('scenario'))return send(200,mes.scenario.view())
        if(q.has('watch'))return send(200,await monitor(mes.line,q.get('watch')))
        if(q.has('equipment'))return send(200,equipmentView(mes.line))
        if(q.has('production'))return send(200,production(mes))
        return send(200,q.has('quality')?mes.quality(q.get('vin')):mes.view(q.get('id')))
      }
      if(req.method!=='POST'||req.headers['x-vsf']!=='1')return send(405,{error:'요청 방식 확인'})
      let raw=''
      req.setEncoding('utf8')
      for await(const part of req){
        raw+=part
        if(raw.length>150000)return send(413,{error:'요청 크기 초과'})
      }
      send(200,{id:await mes.command(JSON.parse(raw))})
    }catch(e){send(400,{error:e.message})}
  }
}
