const check=(ok,msg)=>{if(!ok)throw Error(msg)}
const rate=n=>Number.isFinite(n)&&n>=0&&n<=100
const seconds=n=>Number.isFinite(n)&&n>=0&&n<=86400

export class Scenario{
  constructor(mes){
    this.mes=mes
    this.line=mes.line
  }
  elapsed(){
    return Math.floor((this.saved||0)+(this.anchor==null?0:this.line.scaled()-this.anchor))
  }
  pause(){
    if(!this.order||this.anchor==null)return
    this.remaining=Math.max(0,(this.order.next||0)-this.mes.clock())*this.line.speed
    this.saved=this.elapsed()
    this.anchor=null
  }
  resume(){
    if(!this.order||this.anchor!=null)return
    if(this.remaining>0)this.order.next=this.mes.clock()+Math.ceil(this.remaining/this.line.speed)
    this.anchor=this.line.scaled()
  }
  view(){
    const {line,mes,order}=this
    const info=line.faults?.view(1)
    const targets=info?.targets||[]
    return {version:line.version,speed:line.speed,running:line.running,entries:mes.entries(),targets,
      labels:info?.labels,active:order?.id,elapsed:this.elapsed(),error:this.error,
      runs:mes.orders.filter(o=>o.scenario).map(o=>({
        id:o.id,config:o.scenario,events:o.events,status:o.outcome||o.status,elapsed:o.duration,
        ...(o.summary||{issued:o.cars.length,completed:o.completed,
          ng:o.cars.filter(c=>c.path.some(p=>(p.attempts??p.results??[]).some(r=>!r.ok))).length})
      }))}
  }
  async start(config,version){
    const {line,mes}=this
    check(!this.order&&!this.busy&&!line.running&&!line.emergency&&!line.busy&&version===line.version,'라인 STOP 및 배포 버전을 확인하세요.')
    check(!mes.orders.some(o=>['paused','running'].includes(o.status))&&!mes.resetPreview().vehicles,'기존 작업지시와 재공 차량을 먼저 정리하세요.')
    const targets=line.faults.view(1).targets
    const {name,entry,model,target,sequence=[],interval,speed,rates,events=[],autoSignOff=false}=config||{}
    check(typeof name==='string'&&name.trim()&&name.length<=60&&[0.5,1,2,5,10].includes(speed),'시나리오 이름과 배속 확인')
    check(rate(rates?.tightening)&&rate(rates?.vision)&&typeof autoSignOff==='boolean','불량률 또는 자동 출고 설정 확인')
    check(Array.isArray(events)&&events.length<=100,'고장 예약은 100건까지 가능합니다.')
    check(Array.isArray(sequence),'사양 순서를 확인하세요.')
    const schedule=events.map(({target,code,at,duration})=>{
      const t=targets.find(t=>t.key===target)
      check(t?.options.includes(code)&&!t.applied&&!t.plan&&!t.code,'고장 대상과 기존 고장·예약을 확인하세요.')
      check(seconds(at)&&seconds(duration)&&duration>0,'발생 시각과 복구 간격을 확인하세요.')
      return {target,targetName:t.name,code,at,duration}
    }).sort((a,b)=>a.at-b.at)
    const until=new Map()
    for(const e of schedule){
      check((until.get(e.target)||0)<=e.at,'동일 장비의 고장 시간이 겹칩니다.')
      until.set(e.target,e.at+e.duration)
    }
    this.busy=true
    try{
      const id=await mes.command({action:'plan',entry,model,target,sequence:sequence.slice(0,target),seconds:interval})
      const order=mes.orders.find(o=>o.id===id)
      order.scenario={name,entry,entryName:order.name,model,target,sequence,interval,speed,rates:{tightening:rates.tightening,vision:rates.vision},autoSignOff,events:schedule}
      order.events=schedule.map(e=>({...e,state:'대기'}))
      this.remaining=0
      this.saved=0
      this.anchor=null
      this.error=null
      this.previous=line.speed
      this.order=order
      check(version===line.version&&!line.emergency&&!line.running,'배치 또는 운전 상태가 변경되었습니다.')
      await mes.command({action:'start',id})
      line.setSpeed(speed)
      await line.control('start')
      return id
    }catch(e){
      if(this.order){
        this.order.outcome='시작 실패'
        this.order.status='cancelled'
        mes.dirty.add(this.order)
        this.order=null
        line.setSpeed(this.previous)
        await mes.flush()
      }
      throw e
    }finally{this.busy=false}
  }
  async event(e,recover){
    const line=this.line
    await line.faults.command({action:recover?'recover':'inject',version:line.version,target:e.target,code:e.code})
    e.state=recover?'복구':'발생'
    e[recover?'cleared':'raised']=this.elapsed()
    this.mes.dirty.add(this.order)
  }
  async finish(cancel=false){
    const {line,order,mes}=this
    check(order&&!line.busy,'진행 중인 시나리오가 없거나 설비 처리 중입니다.')
    if(cancel)await line.control('stop')
    for(const event of order.events)if(event.state==='발생')await this.event(event,true)
    if(!cancel)await line.control('stop')
    if(cancel&&order.status!=='done')order.status=order.cars.length===order.completed?'cancelled':'paused'
    order.duration=this.elapsed()
    order.summary={issued:order.cars.length,completed:order.completed,ng:order.cars.filter(c=>c.path.some(p=>(p.attempts??p.results??[]).some(r=>!r.ok))).length}
    order.outcome=cancel?'중단':'완료'
    this.order=null
    this.error=null
    line.setSpeed(this.previous)
    mes.dirty.add(order)
    await mes.flush()
  }
  async stop(id){
    check(!this.busy&&this.order?.id===id,'시나리오 상태를 다시 확인하세요.')
    this.busy=true
    try{await this.finish(true)}finally{this.busy=false}
  }
  async step(){
    const {order,line}=this
    if(!order||this.busy||line.busy)return
    this.busy=true
    try{
      if(order.status==='done'||order.status==='cancelled')return await this.finish(order.status==='cancelled')
      if(!line.running)return
      const now=this.elapsed()
      for(const e of order.events){
        const recover=e.state==='발생'&&now>=e.raised+e.duration*1000
        if(!recover&&!(e.state==='대기'&&now>=e.at*1000))continue
        const t=line.faults.targets().get(e.target)
        if(t?.d.waiting&&t.d.online)continue
        await this.event(e,recover)
        this.error=null
        return
      }
      if(order.scenario.autoSignOff){
        const sign=line.waitingSignOff().find(s=>s.available&&this.mes.jobs.get(s.vin)?.order===order)
        if(sign)await line.signOff(sign)
      }
      this.error=null
    }catch(e){this.error=e.message}
    finally{this.busy=false}
  }
}
