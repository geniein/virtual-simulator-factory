import {writeInput} from './io.js'
import {listenVendor} from './vendors/index.js'
import {checkRework,qualityRoute} from '../flow-model.js'
import {inhibit} from './operations.js'
import {complete,effectiveRecipe,timerMs} from '../recipes.js'
import {planLanes,laneId,advance,space,load,drive,moving,sensors as conveyorSensors} from './transport.js'
import {launchDevice,deviceState,bits} from '../equipment.js'
import {EventEmitter} from 'node:events'
import {boot} from './station.js'

export class Line extends EventEmitter{
  emergency=false
  blocked(u){return inhibit(this,u)}
  units=new Map()
  manualDefects=new Map()
  defects(vin){
    return this.mes?.jobs.get(vin)?.car.defects??this.manualDefects.get(vin)??[]
  }
  lanes=new Map()
  clock=()=>performance.now()
  speed=1
  offset=0
  scaled(){return this.offset+this.clock()*this.speed}
  setSpeed(value){
    if(![0.5,1,2,5,10].includes(value))throw Error('지원하지 않는 배속입니다.')
    const now=this.clock()
    this.offset+=now*(this.speed-value)
    if(this.mes){
      const wall=this.mes.clock()
      for(const o of this.mes.orders)if(o.next>wall&&['running','paused'].includes(o.status)){
        o.next=wall+Math.round((o.next-wall)*this.speed/value)
        this.mes.dirty.add(o)
      }
    }
    this.speed=value
    for(const u of this.units.values())u.link.speed=value
  }
  setLane(id,mode,version){
    const lane=this.lanes.get(id)
    if(!lane||version!==this.version||this.busy||!['RUN','STOP','FAULT'].includes(mode))
      throw Error('구간 상태 또는 배포 버전 확인')
    const now=this.scaled()
    if(this.running)advance(lane,now)
    lane.mode=mode
    lane.last=now
    this.publish()
  }
  transportState(){
    return [...this.lanes.values()].map(l=>({
      id:l.id,from:l.from,to:l.to,...l.config,mode:l.mode,
      name:this.units.get(l.from).name+' → '+this.units.get(l.to).name,
      ...(l.config.plc?{sensors:{...conveyorSensors(l),motor:this.running&&moving(l)},actualSpeed:this.running&&moving(l)?l.config.speed*l.factor:0}:{}),
      accepting:this.running&&space(l),queue:l.queue.map(item=>({...item}))
    }))
  }
  serial=0
  transferSerial=0
  completed=0
  version=0
  running=true
  stopCount=0
  layout={nodes:[],edges:[]}
  async control(action,resetSimulation){
    if(action==='stop'){
      this.mes?.scenario?.pause()
      if(this.running)for(const lane of this.lanes.values())advance(lane,this.scaled())
      this.mes?.trackRun(false)
      this.running=false
      for(const lane of this.lanes.values())if(lane.config.plc)lane.factor=0
      this.stopCount++
      for(const u of this.units.values()){
        for(const d of u.devices)d.disarm?.()
        if(u.car)this.mes?.sample?.(u,'stoppedMs')
        u.workSince=null
        if(u.link.image.online)u.link.write(64n,0n,()=>{})
      }
      this.publish()
      return
    }
    if(this.busy||this.mes?.fault)throw Error('배포 또는 복구 중입니다.')
    if(!this.units.size&&!resetSimulation)throw Error('독립 PLC 공정을 먼저 배포하세요.')
    if(action==='start'){
      if(this.emergency)throw Error('설비 관리에서 비상정지를 해제한 뒤 START를 누르세요.')
      if(this.running)return
      for(const lane of this.lanes.values())lane.last=this.scaled()
      this.mes?.trackRun(true)
      this.running=true
      this.mes?.scenario?.resume()
      this.publish()
      return
    }
    if(action!=='reset'||this.running)throw Error('라인 정지 후 초기화하세요.')
    this.busy=true
    const fresh=[],replacements=new Map()
    try{
      await this.pending
      if(resetSimulation){
        const devices=[...this.units.values()].flatMap(u=>u.devices)
        if(devices.some(d=>d.online&&d.waiting))throw Error('장비 응답 처리 중입니다. 잠시 후 다시 시도하세요.')
        for(const d of devices){
          if(!d.online)replacements.set(d,await this.device(d.config))
          else if(d.fault)await d.inject('CLEAR')
        }
      }
      for(const u of this.units.values())fresh.push(await this.start(u.program))
      if(resetSimulation){
        await resetSimulation()
        this.manualDefects.clear()
        this.setSpeed(1)
        this.faults?.plans.clear()
        for(const lane of this.lanes.values()){
          lane.queue.length=0
          lane.mode='RUN'
          lane.last=this.scaled()
        }
        for(const u of this.units.values()){
          Object.assign(u,{car:null,arrival:null,lastTransfer:null,round:0,checking:false,enabled:true})
          u.devices=u.devices.map(d=>{
            if(replacements.has(d)){d.close();return replacements.get(d)}
            d.result=null
            return d
          })
        }
        replacements.clear()
      }
      const replacementsById=new Map([...this.units].map(([id,u],i)=>[id,{...u,...fresh[i],listener:undefined}]))
      await this.stagePorts(replacementsById)
      for(const [i,u] of [...this.units.values()].entries()){
        u.close()
        u.listener=replacementsById.get(u.id).listener
        Object.assign(u,{link:fresh[i].link,close:fresh[i].close,pid:fresh[i].pid,port:fresh[i].port,manual:0n,workSince:null,signOffReady:false})
      }
      fresh.length=0
    }finally{
      for(const d of replacements.values())d.close()
      for(const unit of fresh)unit.close()
      this.busy=false
      this.publish()
    }
  }
  constructor(start=boot,device=launchDevice,listen=listenVendor){
    super()
    this.listen=listen
    this.device=device
    this.start=start
  }
  close(){
    this.closed=true
    this.running=false
    clearInterval(this.timer)
    clearInterval(this.mes?.scenario?.timer)
    clearInterval(this.faults?.timer)
    for(const u of this.units.values()){u.listener?.close();u.close();for(const d of u.devices)d.close()}
    this.units.clear()
  }
  // When a CPU is replaced, relinquish its port before binding the successor.
  // Reopen the previous endpoint on a rejected or failed deployment.
  async stagePorts(next,original=this.units){
    const removed=[],opened=[]
    const rollback=async()=>{
      for(const item of opened)await item.close()
      for(const old of removed)if(old.link.image.online){
        old.listener=await this.listen(this,old.id,old.vendor,old.link)
      }
    }
    try{
      for(const [id,old] of original){
        const u=next.get(id)
        if(old.listener&&u?.link===old.link&&JSON.stringify(u.vendor)===JSON.stringify(old.vendor)){
          u.listener=old.listener
        }else if(old.listener){
          await old.listener.close()
          removed.push(old)
        }
      }
      for(const u of next.values())if(u.vendor&&!u.listener){
        try{
          if(u.link.rpc){await u.link.rpc('LOCK 1');u.link.locked=true}
          u.listener=await this.listen(this,u.id,u.vendor,u.link)
          opened.push(u.listener)
        }catch(e){throw Error(u.name+' · '+u.vendor.kind+' '+u.vendor.host+':'+u.vendor.port+' · '+e.message)}
      }
      return rollback
    }catch(e){await rollback();throw e}
  }
  async replaceCpu(u,fresh){
    const updated={...u,...fresh,listener:undefined}
    try{
      await this.stagePorts(fresh?new Map([[u.id,updated]]):new Map(),new Map([[u.id,u]]))
      u.close()
      u.listener=updated.listener
      if(fresh)Object.assign(u,{link:fresh.link,pid:fresh.pid,port:fresh.port,close:fresh.close,manual:u.manual&65535n})
      else u.link.image={online:false}
    }catch(e){fresh?.close();throw e}
  }
  deployment=null
  progress(value){
    this.deployment=value
    this.emit('deployment')
  }
  async deploy(graph,version,save=async()=>true){
    if(this.busy)throw Error('배포 중입니다.')
    this.busy=true
    this.syncLocks()
    const fresh=[]
    try{
      const managed=graph.nodes.filter(n=>n.program)
      const report=(done,step)=>this.progress({version,done,total:managed.length,step})
      report(0,'배치 검증')
      await this.pending
      checkRework(graph)
      const {deferred,repairs}=qualityRoute(graph)
      this.mes?.guard(graph)
      const lanes=planLanes(graph,this.lanes)
      const next=new Map()
      for(const n of managed){
        report(next.size,n.name+' · PLC 준비')
        const old=this.units.get(n.id)
        const targets=graph.edges.filter(e=>e.from===n.id).map(e=>e.to)
        const reject=graph.edges.find(e=>e.from===n.id&&e.rework)?.to
        const repair=graph.edges.some(e=>e.to===n.id&&e.rework)
        if(old?.car&&(old.defer!==deferred.has(n.id)||old.repair!==repair||old.reject!==reject))throw Error('차량이 있는 공정의 재작업 설정은 변경할 수 없습니다.')
        if(old?.car&&(old.minCycleMs!==(n.minCycleMs||0)||JSON.stringify(old.program)!==JSON.stringify(n.program)))
          throw Error(n.name+' · 차량 이송 후 작업시간과 PLC 프로그램을 변경하세요.')
        const same=old?.link.image.online&&JSON.stringify(old.program)===JSON.stringify(n.program)
        let unit=old
        if(!same){
          try{unit=await this.start(n.program)}catch(e){throw Error(n.name+' · '+e.message)}
          fresh.push(unit)
        }
        if(old?.car&&JSON.stringify(old.devices.map(d=>d.config))!==JSON.stringify(n.devices||[]))
          throw Error(n.name+' · 차량 이송 후 설비 구성을 변경하세요.')
        if(n.devices?.length)report(next.size,n.name+' · 장비 연결')
        const devices=[]
        for(const config of n.devices||[]){
          const prior=old?.devices.find(d=>d.config.kind===config.kind)
          if(prior?.online&&prior.config.port===config.port){
            devices.push(prior)
          }else{
            try{
              const d=await this.device(config)
              if(old?.car&&prior?.result?.vin===old.car)d.result=prior.result
              fresh.push(d)
              devices.push(d)
            }catch(e){throw Error(n.name+' · '+config.kind+' · '+e.message)}
          }
        }
        const manual=devices.reduce((m,d)=>m&~(1n<<BigInt(bits[d.config.kind])),old?.manual??0n)
        next.set(n.id,{...unit,listener:undefined,vendor:n.vendor,factory:n.factory||"의장 공장",lineName:n.lineName||"1라인",minCycleMs:n.minCycleMs||0,permitFrom:n.permitFrom,guardOpen:old?.guardOpen||false,round:old?.round||0,checking:old?.checking||false,id:n.id,arrival:null,signOffReady:false,devices,name:n.name,car:old?.car??null,enabled:old?.enabled??true,manual,program:{...n.program},output:n.output,targets,reject,repair,defer:deferred.has(n.id),qualityGate:!!n.qualityGate,finalRepair:repairs.has(n.id),normal:targets.filter(id=>id!==reject)})
      }
      for(const [id,u] of this.units)if(u.car&&!next.has(id))throw Error('차량이 있는 설비는 삭제할 수 없습니다.')
      report(next.size,'배치 저장')
      const rollback=await this.stagePorts(next)
      let saved=false
      try{saved=await save()}finally{if(!saved)await rollback()}
      if(!saved)return false
      for(const [id,u] of this.units){
        const replacement=next.get(id)
        if(u.link!==replacement?.link)u.close()
        for(const d of u.devices)if(!replacement?.devices.includes(d))d.close()
      }
      for(const n of graph.nodes)for(const config of n.devices||[]){
        const app=next.get(n.id).devices.find(d=>d.config.kind===config.kind)
        app.setTrigger?.(config.trigger)
        app.config=config
      }
      this.layout={nodes:graph.nodes.map(({id,name,x,y,group,input,output,program})=>
        ({id,name,x,y,group,input,output,managed:!!program})),edges:graph.edges.map(e=>({...e}))}
      for(const l of lanes.values())if(l.config.plc){
        next.get(l.from).drive=l
        l.factor=0
      }
      for(const u of next.values())if(u.drive!==lanes.get(u.drive?.id))delete u.drive
      this.lanes=lanes
      this.units=next
      fresh.length=0
      this.version=version
      this.publish()
      return true
    }finally{
      for(const u of fresh)u.close()
      this.busy=false
      this.syncLocks()
      this.progress(null)
    }
  }
  run(){
    if(this.mes)this.mes.scenario.timer=setInterval(()=>this.mes.scenario.step(),40).unref()
    let next=0
    this.timer=setInterval(()=>{
      if(this.busy||this.pending||!this.units.size||performance.now()<next)return
      next=performance.now()+Math.max(25,100/this.speed)-1
      this.pending=this.tick().catch(console.error).finally(()=>{this.pending=null})
    },25).unref()
  }
  command({id,type,index,value,version,kind}){
    const u=this.units.get(id)
    if(this.busy||version!==this.version||!u?.link.image.online)throw Error('배치 버전 또는 PLC 연결 확인')
    if(!this.running&&(type==='feed'||type==='retry'&&u.devices.find(d=>d.config.kind===kind)?.online))throw Error('MES에서 라인을 기동하세요.')
    if(type==='retry'){
      const d=u.devices.find(v=>v.config.kind===kind)
      if(!d||d.waiting&&d.online)throw Error('설비 처리 중입니다. 잠시 후 다시 시도하세요.')
      if(!d.online){
        this.busy=true
        Promise.resolve(this.pending).then(()=>this.device(d.config)).then(replacement=>{
          if(d.result?.vin===u.car)replacement.result=d.result
          u.devices[u.devices.indexOf(d)]=replacement
          d.close()
        }).catch(e=>{d.error=e.message}).finally(()=>{this.busy=false;this.publish()})
      }else if(u.car&&u.enabled&&d.result?.vin===u.car&&!d.result.ok){
        if(this.blocked(u))throw Error(this.blocked(u))
        if(u.defer||this.held(u))throw Error('NG 분기 및 수리는 QMS에서 확인하세요.')
        const retryStep=d.result.step
        d.result=null
        this.requestWork(u,d,retryStep)
      }
      return
    }
    if(type==='input'&&u.drive&&index>=10&&index<=14)throw Error('컨베이어 센서 전용 입력입니다.')
    if(type==='input'&&u.devices.some(d=>bits[d.config.kind]===index||u.defer&&bits[d.config.kind]+5===index))throw Error('연결 설비가 관리하는 입력입니다.')
    if(type==='feed'&&this.blocked(u))throw Error(this.blocked(u))
    if(type==='feed'&&this.mes?.reserved(id))throw Error('MES 작업지시가 사용 중인 투입구입니다.')
    if(type==='feed'&&u.devices.every(d=>d.online)&&!u.car&&u.enabled&&![...this.units.values()].some(v=>v.targets.includes(id))){
      u.car='CAR-'+String(++this.serial).padStart(5,'0')
    }else if(type==='enable'&&typeof value==='boolean')u.enabled=value
    else if(type==='input'&&Number.isInteger(index)&&index>0&&index<64&&![5,6].includes(index)&&typeof value==='boolean'){
      const bit=1n<<BigInt(index)
      if(index>=16){
        if(writeInput(this,u,index,1,BigInt(value)))throw Error('PLC 외부 입력 쓰기 거부')
      }else u.manual=value?u.manual|bit:u.manual&~bit
    }else throw Error('투입 위치, 점유 상태 또는 입력 주소 확인')
    this.publish()
  }
  failed(u){
    return u.car&&u.devices.some(d=>d.result?.vin===u.car&&!d.result.ok)
  }
  held(u){
    return !!(u.car&&((u.repair&&!u.checking)||(!u.defer&&(u.reject||u.repair)&&this.failed(u))))
  }
  requestWork(u,d,retryStep){
    if(this.held(u)||!this.running||this.blocked(u))return
    const kind=d.config.kind,vin=u.car
    let job=this.mes?.jobFor(u,kind)
    if(!job&&d.config.recipe){
      const recipe=effectiveRecipe(null,d.config.recipe)
      const prev=d.result?.vin===vin?d.result:null
      job={recipe,step:retryStep??(prev?.step?Math.min(recipe.count,prev.step+Number(u.defer||prev.ok)):1)}
    }
    const owner=this.mes?.jobs.get(vin)
    d.request(vin,{...job,record:(result,raw)=>{
      if(result.vin!==vin||this.units.get(u.id)?.car!==vin)return
      job?.record(result)
      this.emit('result',{station:u.id,name:u.name,kind,result,raw})
      if(!u.defer||result.ok)return
      const defect={station:u.id,name:u.name,kind,code:result.code||'NG',step:result.step}
      if(owner){
        owner.car.defects??=[]
        owner.car.defects.push(defect)
        this.mes.dirty.add(owner.order)
      }else{
        if(!this.manualDefects.has(vin))this.manualDefects.set(vin,[])
        this.manualDefects.get(vin).push(defect)
      }
    }})
  }
  waitingSignOff(){
    return [...this.units.values()].filter(u=>u.car&&u.signOffReady&&!u.normal.length)
      .map(u=>({station:u.id,name:u.name,vin:u.car,version:this.version,
        available:this.running&&!this.blocked(u)}))
  }
  async signOff({station,vin,version}){
    if(this.busy||this.mes?.fault)throw Error('배포 또는 복구 중입니다.')
    this.busy=true
    try{
      await this.pending
      const u=this.units.get(station)
      if(version!==this.version||!vin||u?.car!==vin||!u.signOffReady||u.normal.length||this.held(u))
        throw Error('SIGN OFF 대상 차량과 배치 버전을 확인하세요.')
      if(!this.running||this.blocked(u)||
        !u.devices.every(d=>d.online&&complete(d.result)&&d.result.vin===vin))
        throw Error('라인 가동 및 설비 판정 상태를 확인하세요.')
      u.lastTransfer={car:vin,at:Date.now(),target:'출고',output:u.output}
      this.manualDefects.delete(vin)
      this.completed++
      const cleared=this.release(u)
      if(this.mes)await this.mes.after(vin)
      await cleared
      this.publish()
    }finally{this.busy=false}
  }
  release(u){
    u.round=0
    u.checking=false
    for(const d of u.devices)d.disarm?.()
    u.car=null
    u.arrival=null
    u.workSince=null
    u.signOffReady=false
    // Give counters and timers a falling sensor edge before the next vehicle.
    const clear=u.devices.reduce((m,d)=>{
      const bit=1n<<BigInt(bits[d.config.kind])
      return m|bit|(u.defer?bit<<5n:0n)
    },1n)
    return new Promise(done=>u.link.write(clear,0n,done))
  }
  async tick(){
    const generation=this.stopCount
    if(this.running&&this.mes)await this.mes.before()
    const available=u=>this.running&&!u.car&&!this.blocked(u)
    const now=this.scaled()
    if(this.running)for(const lane of this.lanes.values()){
      if(lane.config.plc&&this.blocked(this.units.get(lane.from)))lane.factor=0
      advance(lane,now)
    }
    const requests=Array.from(this.units.values(),async u=>{
      const rejected=u.qualityGate?!!this.defects(u.car).length:u.reject&&this.failed(u)
      const routes=rejected?[u.reject]:u.normal
      const target=routes.find(id=>{
        const lane=this.lanes.get(laneId(u.id,id))
        return lane?this.running&&space(lane):available(this.units.get(id))
      })
      const dest=this.units.get(target)
      const lane=this.lanes.get(laneId(u.id,target))
      const ready=(!routes.length||!!dest)&&!(u.repair&&this.held(u))
      const car=u.car
      const enabled=this.running&&!this.blocked(u)&&!(u.repair&&this.held(u))
      if(!enabled||!car||!u.link.image.online)u.workSince=null
      else if(u.workSince==null){u.workSince=Date.now();u.cycleStart=now}
      const elapsed=!u.minCycleMs||now-u.cycleStart>=u.minCycleMs
      let sensors=u.manual,passed=true
      if(u.drive){
        const {entry,occupied,exit,fault,motor}=conveyorSensors(u.drive)
        sensors&=~(31n<<10n)
        for(const [i,on] of [entry,occupied,exit,fault,motor].entries())if(on)sensors|=1n<<BigInt(10+i)
      }
      for(const d of u.devices){
        if(d.retryResult){
          // A reset may re-arm this failed attempt only. Preserve MES/QMS history.
          if(d.retryResult===d.result&&d.result.vin===car&&!u.defer&&!u.reject&&!u.repair&&
            ['remote','remote-plc'].includes(d.config.trigger))d.result=null
          d.retryResult=null
        }
        if(!car||!enabled||this.held(u)||(d.config.trigger==='remote-plc'&&!u.link.image.Q?.[bits[d.config.kind]-1]))d.disarm?.()
        const index=bits[d.config.kind],bit=1n<<BigInt(index)
        const doneBit=bit<<5n
        sensors&=~(u.defer?bit|doneBit:bit)
        const matching=car&&d.result?.vin===car
        const priorNG=u.defer&&matching&&this.defects(car).some(f=>f.station===u.id&&f.kind===d.config.kind)
        if(matching&&complete(d.result)&&d.online&&!priorNG)sensors|=bit
        const finished=matching&&d.online&&!d.waiting&&(u.defer?
          !d.result.count||d.result.step===d.result.count:complete(d.result))
        if(!finished)passed=false
        else if(u.defer)sensors|=doneBit
        const nextStep=matching&&(u.defer||d.result.ok)&&d.result.count&&d.result.step<d.result.count
        if(car&&enabled&&u.link.image.online&&!d.waiting&&!d.armed&&
          (nextStep||!matching)&&(d.config.trigger==='auto'||d.config.trigger==='remote'||u.link.image.Q?.[index-1]))this.requestWork(u,d)
      }
      if(car)this.mes?.sample?.(u,!enabled?'stoppedMs':
        elapsed&&now-u.cycleStart>=(timerMs(u.program)||0)&&passed&&routes.length&&!dest?'blockedMs':null)
      const mask=sensors|(car?1n:0n)|(ready?32n:0n)|(enabled?64n:0n)
      u.link.speed=this.speed
      const image=await new Promise(done=>u.link.scan?
        u.link.scan(mask,this.emergency||this.blocked(u),done):u.link.write((1n<<64n)-1n,mask,done))
      return {u,dest,lane,car,approved:elapsed&&!image?.fault&&(passed||!u.defer&&rejected&&u.devices.every(d=>!d.waiting))&&car&&ready&&image?.Q[u.output]&&image.I[6]}
    })
    // Commit once per snapshot. Two upstream CPUs cannot occupy the same slot.
    const resets=[]
    const responses=await Promise.all(requests)
    if(this.closed)return
    for(const lane of this.lanes.values())drive(lane,this)
    // Discharge at most one queued VIN per lane, before loading new arrivals.
    // A newly occupied destination was empty in this scan and cannot transfer twice.
    if(this.running&&generation===this.stopCount)for(const lane of this.lanes.values()){
      const dest=this.units.get(lane.to)
      if(!moving(lane)||lane.queue[0]?.position!==1||!available(dest))continue
      dest.car=lane.queue.shift().vin
      dest.arrival=null
    }
    for(const {u,dest,lane,car,approved} of responses){
      if(this.stopCount!==generation||!this.running||!approved||this.blocked(u)||u.car!==car)continue
      if(!dest){
        // Latch even a one-scan transfer pulse, but keep the terminal occupied.
        u.signOffReady=true
        continue
      }
      if(lane){
        if(!space(lane))continue
        load(lane,car,this.scaled())
        u.lastTransfer={car,at:Date.now(),target:dest.name+' 방면 이송',output:u.output}
        resets.push(this.release(u))
        continue
      }
      if(!available(dest))continue
      dest.car=car
      dest.arrival={from:u.id,to:dest.id,car,seq:++this.transferSerial,at:Date.now()}
      u.lastTransfer={car,at:dest.arrival.at,target:dest.name,output:u.output}
      resets.push(this.release(u))
    }
    await Promise.all(resets)
    if(this.closed)return
    if(this.mes)await this.mes.after()
    this.publish()
  }
  snapshot(){
    return {type:'line',running:this.running,version:this.version,completed:this.completed,stations:Object.fromEntries(
      Array.from(this.units,([id,u])=>[id,{...u.link.image,interlock:this.blocked(u),defer:u.defer,devices:deviceState(u.devices),car:u.car,enabled:u.enabled}]))}
  }
  syncLocks(){
    for(const u of this.units.values())if(u.listener&&u.link.rpc&&u.link.image.online){
      const locked=!!(this.busy||this.emergency||this.blocked(u))
      if(u.link.locked===locked)continue
      u.link.locked=locked
      u.link.rpc('LOCK '+Number(locked)).catch(()=>{u.link.locked=undefined})
    }
  }
  publish(){if(this.closed)return;this.syncLocks();this.faults?.sync();this.emit('state',this.snapshot())}
}
