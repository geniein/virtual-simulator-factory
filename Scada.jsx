import {describe} from './recipes.js'
import React,{useEffect,useLayoutEffect,useState,useRef} from 'react'
import {bounds,path,W,H} from './editor-model.js'

const names={barcode:'바코드',tightening:'체결기',vision:'비전'}
const accent=s=>s.alarm?'#ff8187':s.called?'#ffc269':['정지','SIGN OFF 대기'].includes(s.state)?'#ffc269':s.car?'#4de3c1':'#9fb9d6'
const wire=(a,b)=>path({x:a.x+W,y:a.y+H/2},{x:b.x,y:b.y+H/2})
const shorten=(s,n)=>s.length<=n?s:s.slice(0,n-1)+'…'
const stamp=t=>new Date(t).toLocaleTimeString('ko-KR',{hour12:false})

const travelMs=950
export function mergeFrame(prev,data){
  const layout=data.layout||prev?.layout
  const moves=[]
  if(!data.layout&&prev?.version===data.version&&layout){
    for(const e of layout.edges){
      const dest=data.stations[e.to],m=dest?.arrival
      if(!m||m.from!==e.from||m.to!==e.to||m.car!==dest.car||data.at-m.at>=travelMs/(data.speed||1))continue
      const existing=prev.moves?.find(v=>v.seq===m.seq)
      if(existing)moves.push(existing)
      else if(prev.stations[e.to]?.arrival?.seq!==m.seq)moves.push({...m,key:m.seq})
    }
  }
  return {...data,layout,moves}
}

function Vehicle({vin}){
  return <g>
    <rect x="-62" y="-38" width="124" height="20" rx="6" fill="#071523" stroke="#53efce"/>
    <text x="0" y="-24" fill="#effffc" fontSize="11" fontWeight="700" textAnchor="middle">{vin}</text>
    <path d="M-4 -18 H4 L0 -13Z" fill="#53efce"/>
    <path d="M-23 5 V-2 Q-23 -6 -15 -6 L-8 -13 H7 L16 -6 L23 -4 V5 Z" fill="#53efce" stroke="#dffff7" strokeWidth="1.4"/>
    <path d="M-12 -6 L-7 -11 H-2 V-6 Z M1 -11 H6 L12 -6 H1 Z" fill="#153955"/>
    {[-14,14].map(x=><circle key={x} cx={x} cy="5" r="4.5" fill="#081624" stroke="#a1d1dd" strokeWidth="2"/>)}
  </g>
}

const bay=n=>({x:n.x+W/2,y:n.y+H+50})
function StationVehicle({station,from,vin,move,speed=1}){
  const track=useRef(),body=useRef()
  const end=bay(station),start=from?bay(from):end
  const d=from?[
    'M',start.x,start.y,'Q',from.x+W+10,start.y,from.x+W,from.y+H/2,
    wire(from,station).replace(/^M[^C]+/,''),
    'Q',station.x-10,end.y,end.x,end.y
  ].join(' '):null
  useLayoutEffect(()=>{
    if(!d){
      body.current.setAttribute('transform','translate('+end.x+' '+end.y+')')
      return
    }
    const node=body.current,route=track.current
    const length=route.getTotalLength(),begin=performance.now()
    let raf
    function draw(now){
      const t=Math.min(1,Math.max(0,(now-begin)*speed/travelMs))
      const p=route.getPointAtLength(length*t*t*(3-2*t))
      node.setAttribute('transform','translate('+p.x+' '+p.y+')')
      if(t<1)raf=requestAnimationFrame(draw)
    }
    draw(begin)
    return ()=>cancelAnimationFrame(raf)
  },[d,move?.seq,end.x,end.y])
  return <g pointerEvents="none" data-vehicle={vin} data-transfer={move?.car}>
    {d&&<path ref={track} d={d} stroke="none" fill="none"/>}
    <g ref={body} transform={'translate('+end.x+' '+end.y+')'}><Vehicle vin={vin}/></g>
  </g>
}

export function Scada(){
  const [frame,set]=useState(null),[connected,connect]=useState(false)
  useEffect(()=>{
    let closed=false,socket,timer,watchdog
    function open(){
      socket=new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+'/ws/scada')
      const guard=()=>{clearTimeout(watchdog);watchdog=setTimeout(()=>socket.close(),4000)}
      guard()
      socket.onmessage=e=>{
        guard()
        const data=JSON.parse(e.data)
        set(prev=>mergeFrame(prev,data))
        connect(true)
      }
      socket.onclose=()=>{
        clearTimeout(watchdog)
        connect(false)
        if(!closed)timer=setTimeout(open,1500)
      }
    }
    open()
    return ()=>{closed=true;clearTimeout(timer);clearTimeout(watchdog);socket.close()}
  },[])
  return <ScadaPanel key={frame?.version} frame={frame} connected={connected}/>
}

export function ScadaPanel({frame,connected}){
  const [focus,select]=useState(null),[view,move]=useState(null)
  const drag=useRef(),svg=useRef()
  const {nodes:layoutNodes=[],edges=[]}=frame?.layout||{}
  // Reserve space under each station without modifying the editor coordinates.
  const lanes=frame?.lanes||[]
  const transports=new Map(lanes.map(l=>[l.id,l]))
  const inTransit=lanes.reduce((sum,l)=>sum+l.queue.length,0)
  const nodes=layoutNodes.map(n=>({...n,x:n.x*(lanes.length?1.9:1),y:n.y*(lanes.length?2.5:1.75)}))
  const moving=new Map(connected?frame?.moves?.map(m=>[m.to,m]):[])
  const stations=frame?.stations||{}
  const byId=new Map(nodes.map(n=>[n.id,n]))
  const alarms=nodes.filter(n=>stations[n.id]?.alarm)
  const active=byId.get(focus)||alarms[0]||nodes.find(n=>stations[n.id]?.car)||nodes[0]
  const detail=active&&stations[active.id]
  const b=nodes.length?bounds(nodes):{x:0,y:0,w:500,h:300}
  const box=view||{x:b.x-120,y:b.y-55,w:b.w+240,h:b.h+165}
  function zoom(k){
    if(box.w*k<140||box.w*k>Math.max(5000,b.w*3))return
    move({x:box.x+box.w*(1-k)/2,y:box.y+box.h*(1-k)/2,w:box.w*k,h:box.h*k})
  }
  return <main className="scada">
    <section><h1>SCADA</h1><b className={!connected?'bad':frame.running?'ok':''}>{!connected?'통신 대기':frame.emergency?'비상정지':frame.running?'● RUN':'■ STOP'}</b>
      <span>배포 v{frame?.version??'–'} · {frame?.speed||1}× · 읽기 전용</span>
      {location.hash!=='#scada'&&<a href="/#scada" target="_blank" rel="noopener">별도 창 ↗</a>}
      <small>{frame&&stamp(frame.at)} {!connected&&frame?' · 마지막 수신값':''}</small>
      {frame?.fault&&<b className="bad">MES 저장 지연</b>}
    </section>
    {!!frame?.calls?.length&&<div className="alarmStrip" role="status"><strong>ANDON · {frame.calls.length}건</strong>
      {frame.calls.map(a=><span key={a.id}>{a.name} · {a.call.team}팀 · {a.call.operator||'접수 대기'} · {a.message}</span>)}</div>}
    {!!frame?.alarms?.length&&<div className="alarmStrip" role="status">
      <strong>{connected?'활성 알람':'마지막 수신 알람'} {frame.alarms.length}건 · 미확인 {frame.alarms.filter(a=>!a.ack).length}건</strong>
      {frame.alarms.map(a=><span key={a.id}>{a.name} · {a.message} {a.ack?'(ACK)':''}</span>)}
    </div>}
    <div className="scMetrics">{[['배포 공정',nodes.length],['재공 차량',inTransit+nodes.filter(n=>stations[n.id]?.car).length],['서버 기동 후 출고',frame?.completed||0],['설비 이상 공정',alarms.length]].map(([label,count])=>
      <div key={label}>{label}<strong>{count}</strong></div>)}</div>
    <div className="scBody"><div className="mimic">
      <div className="scButtons"><button onClick={()=>zoom(1.25)}>−</button><button onClick={()=>move(null)}>전체 보기</button><button onClick={()=>zoom(.8)}>＋</button></div>
      {!nodes.length?<p>{connected?'Flow Editor에서 공정을 배포하세요.':'배포 정보 수신 대기'}</p>:
      <svg ref={svg} viewBox={[box.x,box.y,box.w,box.h].join(' ')}
        onPointerDown={e=>{
          if(e.target.closest('[data-station]'))return
          drag.current={x:e.clientX,y:e.clientY,box,scale:svg.current.getScreenCTM().a}
          svg.current.setPointerCapture(e.pointerId)
        }}
        onPointerMove={e=>{const d=drag.current;if(d)move({...d.box,x:d.box.x-(e.clientX-d.x)/d.scale,y:d.box.y-(e.clientY-d.y)/d.scale})}}
        onLostPointerCapture={()=>drag.current=null}>
        <defs><marker id="scArrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 0 L10 5 L0 10Z" fill="#7ba2c8"/></marker></defs>
        {edges.map(e=>{
          const id=e.from+':'+e.to,lane=transports.get(id),d=wire(byId.get(e.from),byId.get(e.to))
          return lane?<Lane key={id} d={d} lane={lane} running={connected&&frame.running} pulse={connected&&frame.alarms?.some(a=>a.target==='conveyor:'+id&&!a.ack)}/>:
            <path key={id} d={d} fill="none" stroke={e.rework?"#ef786d":"#6384a6"} strokeWidth="3" markerEnd="url(#scArrow)"/>
        })}
        {nodes.map(n=>{
          const s=stations[n.id],color=accent(s)
          const desc=s.vehicle?('#'+s.vehicle.number+' '+s.vehicle.model+' · '+s.vehicle.spec):n.managed?s.devices.map(d=>names[d.kind]).join(' · '):'I '+(s.sensor??'–')+'   Q '+(s.output??'–')
          return <g key={n.id} data-station="" role="button" tabIndex="0" aria-label={n.name+' 상세'} onClick={()=>select(n.id)}
            onKeyDown={e=>{if(e.key==='Enter')select(n.id)}} transform={'translate('+n.x+' '+n.y+')'}>
            <title>{[n.name,s.state,s.car,desc].filter(Boolean).join(' · ')}</title>
            <rect className={connected&&s.alarm&&frame.alarms?.some(a=>!a.ack&&a.station===n.id)?'alarmPulse':''} width={W} height={H} rx="9" fill="#182f46" stroke={n===active?'#fff':color} strokeWidth={n===active?2:1}/>
            <text x="11" y="19" fill={color} fontSize="11">{s.called?'ANDON':n.group} · {s.state}</text>
            <text x="11" y="40" fill="white" fontWeight="700" fontSize="14">{shorten(n.name,12)}</text>
            <text x="11" y="59" fill={color} fontSize="12">{s.car?s.defectCount?'누적 NG '+s.defectCount+'건':'차량 점유':'—'}</text>
            <text x="11" y="77" fill="#b9d0e6" fontSize="11">{shorten(desc,16)}</text>
            <rect x="11" y="87" width="130" height="6" rx="3" fill="#324c64"/>
            <rect x="11" y="87" width={s.progress*1.3} height="6" rx="3" fill={color}/>
            <text x="179" y="94" textAnchor="end" fill={color} fontSize="10">{s.car?(s.timed?'≈':'')+s.progress+'%':''}</text>
          </g>
        })}
        {nodes.map(n=>{
          const vin=stations[n.id].car,m=moving.get(n.id)
          return vin&&<StationVehicle speed={frame.speed} key={vin} station={n} vin={vin} move={m} from={m&&byId.get(m.from)}/>
        })}
      </svg>}
    </div>
    <div className="scDetails">
      <h2>공정 상세</h2>
      {active&&<><select aria-label="표시할 공정" value={active.id} onChange={e=>select(e.target.value)}>{nodes.map(n=><option value={n.id} key={n.id}>{n.group} · {n.name}</option>)}</select>
        <p><b>{detail.state}</b> · {detail.scans||0} 스캔</p>
        {detail.interlock&&<p className="bad">{detail.interlock}</p>}
        {!!detail.cycle&&<p>설정 시간 {detail.cycle/1000}초</p>}
        {detail.pid&&<small>PLC · PID {detail.pid} · TCP {detail.port??'—'}</small>}
        <p>감지 {detail.sensor??'–'}　출력 {detail.output??'–'}</p>
        {detail.car&&<><b>{detail.car}</b><p>{detail.vehicle?'순번 '+detail.vehicle.number+' · '+detail.vehicle.model+' / '+detail.vehicle.spec:'수동 투입'}</p>
          {detail.vehicle?.recipe&&<p>MES 기본 · {describe(detail.vehicle.recipe)}</p>}
          <p>{detail.timed?'작업 시간 추정':'확인 단계 기준'} {detail.progress}% · {(detail.elapsed/1000).toFixed(1)}초</p></>}
        {!!detail.remote?.length&&<div className="scDevice"><b>외부 제어 · PLC 스캔</b>
          {detail.remote.map(({name,slot,on})=><p key={slot}>{slot} · {name} · <b className={on?'ok':''}>{on==null?'—':on?'ON':'OFF'}</b></p>)}
        </div>}
        {detail.lastTransfer&&<div className="scDevice">
          <b>최근 이송 · {stamp(detail.lastTransfer.at)}</b>
          <p>{detail.lastTransfer.car} → {detail.lastTransfer.target}</p>
          <small>PLC Q{detail.lastTransfer.output} 승인 확인</small>
        </div>}
        {detail.devices.map(d=><div key={d.kind} className="scDevice">
          <b>{names[d.kind]} · {!d.online?'연결 끊김':d.hold?d.hold:d.waiting?'처리 중':d.result?d.result.ok?'OK':'NG':'대기'}</b>
          <div><small>PID {d.pid} · TCP {d.port||'—'}</small></div>
          {d.recipe&&<p>장비 설정 · {d.recipe.count?d.recipe.torque+' Nm × '+d.recipe.count:d.recipe.vision+' ≥ '+d.recipe.threshold}</p>}
          {d.result&&<p>최근 {d.result.vin}<br/>{d.kind==='tightening'?'Pset '+(d.result.pset||'—')+' · '+d.result.step+'/'+d.result.count+'회 · '+d.result.torque+' Nm / '+d.result.angle+'°':d.kind==='vision'?(d.result.vision||'비전')+' 점수 '+d.result.score:''}</p>}
        </div>)}</>}
      {!!lanes.length&&<h2>이송 구간 · {inTransit}대</h2>}
      {lanes.map(l=><div className="scDevice" key={l.id}>
        <strong>{l.name}</strong>
        <p className={l.mode==='FAULT'?'bad':''}>{l.mode} · {l.type==='buffer'?'버퍼':'컨베이어'} {l.queue.length}/{l.capacity}대</p>
        {l.type==='conveyor'&&<small>{l.length}m / {l.speed}m/s · {Number((l.length/l.speed).toFixed(3))}초</small>}
        {l.plc&&<p>PLC · {l.actualSpeed} m/s · 입구 {+l.sensors.entry} / 점유 {+l.sensors.occupied} / 출구 {+l.sensors.exit}</p>}
        {l.queue.map(item=><p key={item.vin}>{item.vin} · {l.type==='buffer'?'대기':item.position===1?'도착 대기':Math.floor(item.position*100)+'%'}
          {item.vehicle&&<small><br/>{item.vehicle.model} · {item.vehicle.spec}</small>}</p>)}
      </div>)}
      <h2>이상 공정</h2>{alarms.length?alarms.map(n=><button key={n.id} className="bad" onClick={()=>select(n.id)}>{n.name} · {stations[n.id].state}</button>):<p>감지된 이상 없음</p>}
    </div></div>
  </main>
}


function Lane({lane,d,running,pulse}){
  const track=useRef(),label=useRef()
  const active=running&&lane.mode==='RUN'&&(!lane.plc||lane.sensors.motor)
  const color=lane.mode==='FAULT'?'#ff767e':!active?'#ffc269':
    lane.type==='buffer'?'#bd9bff':'#4de3c1'
  useLayoutEffect(()=>{
    const p=track.current.getPointAtLength(track.current.getTotalLength()/2)
    label.current.setAttribute('transform','translate('+p.x+' '+(p.y+29)+')')
  },[d])
  return <g pointerEvents="none">
    <path className={pulse?'alarmPulse':''} d={d} stroke="#233f56"  strokeWidth="14" fill="none"/>
    <path ref={track} d={d} stroke={color} strokeWidth="3" strokeDasharray="7 4" fill="none" markerEnd="url(#scArrow)"/>
    <g ref={label}>
      <rect x="-65" y="-14" rx="5" width="130" height="21" fill="#091827" stroke={color}/>
      <text textAnchor="middle" fill={color} fontSize="11">{lane.type==='buffer'?'FIFO':'CV'} · {lane.queue.length}/{lane.capacity} · {lane.mode==='FAULT'?'FAULT':active?lane.mode:'STOP'}</text>
    </g>
    {lane.queue.map(item=><Cargo key={item.vin} d={d} track={track} item={item} running={active}/>)}
  </g>
}

function Cargo({track,item,d,running}){
  const node=useRef(),position=useRef(item.position)
  useLayoutEffect(()=>{
    const route=track.current
    const length=route.getTotalLength(),start=performance.now(),from=position.current
    let raf
    function draw(now){
      const t=running?Math.min(1,Math.max(0,(now-start)/240)):1
      position.current=from+(item.position-from)*t
      const p=route.getPointAtLength(length*(0.12+0.76*position.current))
      node.current.setAttribute('transform','translate('+p.x+' '+p.y+') scale(.69)')
      if(t<1&&from!==item.position)raf=requestAnimationFrame(draw)
    }
    draw(start)
    return ()=>cancelAnimationFrame(raf)
  },[track,d,item.position,running])
  return <g ref={node} data-vehicle={item.vin}><Vehicle vin={item.vin}/></g>
}
