import {randomUUID} from 'node:crypto'

const options={
  plc:['CPU_STOP','STUCK_ON','STUCK_OFF','DROP'],
  tightening:['LOW','HIGH','DELAY','SILENT','LOSS','DROP'],
  barcode:['NOREAD','WRONG','DELAY','SILENT','LOSS','DROP'],
  vision:['NG','CAMERA','DELAY','SILENT','LOSS','DROP'],
  conveyor:['JAM']
}
const labels={CPU_STOP:'CPU 정지',STUCK_ON:'차량 감지 고착 ON',STUCK_OFF:'차량 감지 고착 OFF',
  DROP:'통신 단절',LOSS:'응답 전문 유실',LOW:'토크 미달',HIGH:'토크 초과',DELAY:'응답 지연',NOREAD:'판독 실패',
  WRONG:'오판독',SILENT:'응답 없음',NG:'검사 NG',CAMERA:'카메라 오류',JAM:'이송 걸림'}
const names={plc:'PLC',barcode:'바코드',tightening:'체결기',vision:'비전',conveyor:'이송 구간'}
const assert=(ok,msg)=>{if(!ok)throw Error(msg)}

function observed(t,now,prior){
  const {kind,u,d}=t
  if(kind==='conveyor')return d.mode==='FAULT'?'JAM':null
  if(kind==='plc')return d.image.online?d.image.fault:'DROP'
  if(!d.online&&d.fault==='LOSS')return 'LOSS'
  if(!d.online)return d.error==='설비 응답 시간 초과'?'SILENT':'DROP'
  if(d.waiting&&prior&&prior.vin===u.car&&['LOW','HIGH','NG','NOREAD','WRONG','CAMERA'].includes(prior.code))return prior.code
  if(d.waiting&&now-d.sentAt>=800)return 'DELAY'
  if(d.result&&d.result.vin===u.car&&!d.result.ok)return d.result.code||'NG'
  return null
}

export class Faults{
  history=[]
  active=new Map()
  plans=new Map()
  reconnect=new Map()
  dirty=new Set()
  constructor(line,db=null,clock=Date.now,random=Math.random){
    Object.assign(this,{line,db,clock,random})
  }
  async init(){
    if(this.db){
      await this.db.query('CREATE TABLE IF NOT EXISTS vsf_alarms (id text PRIMARY KEY, data jsonb NOT NULL)')
      this.history=(await this.db.query("SELECT data FROM vsf_alarms ORDER BY (data->>'raised')::bigint DESC")).rows.map(r=>r.data)
      for(const a of this.history)if(!a.cleared&&a.code!=='CALL')this.active.set(a.target,a)
    }
    this.line.faults=this
    this.sync()
    return this
  }
  targets(){
    const all=new Map()
    const add=(id,kind,name,u,d)=>{
      const key=kind+':'+id
      all.set(key,{key,kind,name:name+' · '+names[kind],u,d})
    }
    for(const [id,u] of this.line.units){
      add(id,'plc',u.name,u,u.link)
      for(const d of u.devices)add(id,d.config.kind,u.name,u,d)
    }
    for(const [id,l] of this.line.lanes){
      const name=this.line.units.get(l.from).name+' → '+this.line.units.get(l.to).name
      add(id,'conveyor',name,null,l)
    }
    return all
  }
  sync(){
    const targets=this.targets(),now=this.clock()
    for(const [key,a] of this.active){
      const t=targets.get(key)
      if(!t||observed(t,now,a)!==a.code){
        a.cleared=now
        a.reason=t?'상태 해제':'배포에서 제거'
        this.active.delete(key)
        this.dirty.add(a)
      }
    }
    for(const [key,t] of targets){
      const code=observed(t,now)
      if(!code||this.active.has(key))continue
      const a={id:randomUUID(),target:key,name:t.name,station:t.u?.id,vin:t.u?.car,
        code,message:labels[code],severity:['DELAY','LOW','HIGH','NG','NOREAD'].includes(code)?'경고':'중대',
        raised:now,ack:null,cleared:null}
      this.history.unshift(a)
      this.active.set(key,a)
      this.dirty.add(a)
    }
    for(const [key,p] of this.plans)if(p.version!==this.line.version||!targets.has(key))this.plans.delete(key)
    this.flush()
  }
  flush(){
    if(!this.db){this.dirty.clear();return}
    if(this.writing||!this.dirty.size)return this.writing
    this.writing=(async()=>{
      while(this.dirty.size){
        const [a]=this.dirty
        this.dirty.delete(a)
        try{
          await this.db.query('INSERT INTO vsf_alarms VALUES ($1,$2) ON CONFLICT(id) DO UPDATE SET data=excluded.data',[a.id,JSON.stringify(a)])
          this.storageError=false
        }catch(e){this.dirty.add(a);this.storageError=true;console.error(e);break}
      }
    })().finally(()=>{this.writing=null})
    return this.writing
  }
  start(){
    this.timer=setInterval(()=>{this.sync();this.evaluate().catch(e=>{this.error=e.message})},250).unref()
  }
  async evaluate(){
    if(this.line.busy)return
    const now=this.clock()
    for(const [key,r] of this.reconnect){
      const t=this.targets().get(key)
      if(r.version!==this.line.version||t?.d!==r.device){this.reconnect.delete(key);continue}
      if(t.kind==='plc'?t.d.image.online:t.d.online)continue
      r.next??=now+2000
      if(now<r.next)continue
      r.next=now+3000
      if(++r.attempts>=3)this.reconnect.delete(key)
      await this.command({action:'recover',target:key,version:r.version})
      return
    }
    for(const [key,p] of this.plans){
      if(now<p.next)continue
      if(p.chance&&this.random()*100>=p.chance){p.next=now+1000;continue}
      const t=this.targets().get(key)
      if(t?.d.waiting&&t.d.online){
        p.chance=null
        continue
      }
      this.plans.delete(key)
      await this.command({...p,action:'inject'})
      break
    }
  }
  async andon({action,id,target,team,operator,note,version}){
    const now=this.clock()
    let alarm=this.history.find(a=>a.id===id)
    const valid=s=>typeof s==='string'&&s.trim()&&s.length<=160
    if(action==='call'){
      assert(version===this.line.version&&['보전','품질','생산'].includes(team),'배포 버전 또는 호출 팀 확인')
      if(!id){
        const t=this.targets().get(target)
        assert(t&&valid(note),'대상과 호출 사유를 확인하세요.')
        alarm={id:randomUUID(),target,name:t.name,station:t.u?.id,vin:t.u?.car,code:'CALL',
          message:note.trim(),severity:'호출',raised:now,ack:null,cleared:null}
        this.history.unshift(alarm)
      }
      assert(alarm&&!alarm.cleared&&!alarm.call,'이미 호출했거나 해제된 알람입니다.')
      alarm.call={team,at:now}
    }else{
      const call=alarm?.call
      assert(call&&!call.closed,'진행 중인 호출이 없습니다.')
      if(action==='accept'){
        assert(!call.accepted&&valid(operator),'담당자를 확인하세요.')
        Object.assign(call,{operator:operator.trim(),accepted:now})
        alarm.ack??=now
      }else if(action==='work'){
        assert(call.accepted!=null&&call.work==null,'접수 후 조치를 시작하세요.')
        call.work=now
      }else{
        assert(call.work!=null&&valid(note),'조치 내용을 입력하세요.')
        assert(alarm.code==='CALL'||alarm.cleared!=null,'Fault Simulator에서 설비를 먼저 복구하세요.')
        Object.assign(call,{closed:now,note:note.trim()})
        if(alarm.code==='CALL'){alarm.cleared=now;alarm.reason='조치 완료'}
      }
    }
    this.dirty.add(alarm)
    await this.flush()
  }
  async command({action,id,version,target,code,at,chance,autoReconnect,operator,team,note}){
    if(['call','accept','work','finish'].includes(action))return this.andon({action,id,version,target,team,note,operator})
    if(action==='ack'){
      const alarm=this.history.find(a=>a.id===id)
      assert(alarm,'알람을 찾을 수 없습니다.')
      alarm.ack??=this.clock()
      this.dirty.add(alarm)
      await this.flush()
      return
    }
    const line=this.line
    assert(line.version===version&&!line.busy,'배포 버전 또는 처리 상태 확인')
    const t=this.targets().get(target)
    assert(t,'대상이 없습니다.')
    if(action==='cancel'){this.plans.delete(target);return}
    assert(action==='recover'||options[t.kind].includes(code),'고장 유형 확인')
    if(action==='schedule'||action==='probability'){
      const now=this.clock()
      if(action==='schedule')assert(Number.isSafeInteger(at)&&at>now,'미래 시각을 지정하세요.')
      else assert(Number.isFinite(chance)&&chance>0&&chance<=100,'확률 범위 확인')
      this.plans.set(target,{version,target,code,autoReconnect,chance:action==='probability'?chance:null,next:action==='schedule'?at:now+1000})
      this.error=null
      return
    }
    assert(action==='recover'||action==='inject','명령 확인')
    const reset=action==='recover'
    if(t.kind==='conveyor'){
      line.setLane(t.d.id,reset?'RUN':'FAULT',version)
    }else{
      line.busy=true
      try{
        await line.pending
        const {u,d,kind}=this.targets().get(target)
        if(kind==='plc'){
          if(!d.image.online&&reset){
            const replacement=await line.start(u.program)
            await line.replaceCpu(u,replacement)
          }else await d.inject(reset?'CLEAR':code)
          u.workSince=null
        }else if(!d.online&&reset){
          const fresh=await line.device(d.config)
          if(d.result?.vin===u.car)fresh.result=d.result
          u.devices[u.devices.indexOf(d)]=fresh
          d.close()
        }else{
          await d.inject(reset?'CLEAR':code)
          if(d.online&&!line.held?.(u)&&!(u.defer&&u.car&&d.result?.vin===u.car)){
            d.result=null
            if(u.car&&u.enabled&&line.running&&!u.link.image.fault&&u.link.image.online&&
              (reset||d.config.trigger==='auto'))line.requestWork(u,d)
          }
        }
        u.signOffReady=false
      }finally{line.busy=false}
    }
    this.reconnect.delete(target)
    if(!reset&&autoReconnect===true&&['DROP','LOSS','SILENT'].includes(code))
      this.reconnect.set(target,{device:t.d,version,attempts:0})
    this.plans.delete(target)
    this.error=null
    line.publish()
  }
  view(limit=200){
    return {version:this.line.version,calls:this.history.filter(a=>a.call&&!a.call.closed),labels,storageError:this.storageError,error:this.error,
      targets:[...this.targets().values()].map(({key,name,kind,d})=>({
        key,name,kind,reconnecting:this.reconnect.has(key),options:options[kind],plan:this.plans.get(key),code:this.active.get(key)?.code,
        applied:kind==='plc'?d.image.fault:kind==='conveyor'?d.mode==='FAULT'?'JAM':null:d.fault,
        waiting:d.waiting&&d.online
      })),alarms:this.history.slice(0,limit),active:[...this.active.values()],total:this.history.length}
  }
}

export function faultApi(service){
  return async(req,res)=>{
    const respond=(status,data)=>res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(data))
    if(!service)return respond(403,{error:'시뮬레이션 전용'})
    try{
      if(req.method==='POST'&&req.headers['x-vsf']==='1'){
        let raw=''
        req.setEncoding('utf8')
        for await(const chunk of req){
          raw+=chunk
          if(raw.length>4096)return respond(413,{error:'요청 크기 초과'})
        }
        await service.command(JSON.parse(raw))
      }else if(req.method!=='GET')return respond(405,{error:'요청 방식 확인'})
      const limit=Number(new URL(req.url,'http://localhost').searchParams.get('limit'))
      respond(200,service.view(Number.isSafeInteger(limit)&&limit>0?limit:200))
    }catch(e){respond(400,{error:e.message})}
  }
}
