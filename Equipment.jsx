import {Watch} from './Watch.jsx'
import React,{useEffect,useState} from 'react'

const names={plc:'PLC',barcode:'바코드',tightening:'체결기',vision:'비전'}
function setting(app){
  const r=app.recipe
  if(!r)return ['vision','tightening'].includes(app.kind)?'MES 차종별':'—'
  return r.count?r.torque+' Nm × '+r.count:r.vision+' ≥ '+r.threshold
}

export function Equipment(){
  const [data,set]=useState({stations:[]}),[rev,refresh]=useState(0)
  const [busy,lock]=useState(false),[error,report]=useState(''),[offline,fail]=useState(true)
  const [watch,inspect]=useState(null)
  const [factory,site]=useState(''),[line,area]=useState('')
  const [filter,search]=useState(''),[blocked,onlyBlocked]=useState(false)
  useEffect(()=>{
    let stopped=false,timer
    const controller=new AbortController()
    async function load(){
      try{
        const res=await fetch('/api/mes?equipment=1',{signal:controller.signal})
        if(!res.ok)throw Error()
        const next=await res.json()
        if(!stopped){set(next);fail(false)}
      }catch{if(!stopped)fail(true)}
      if(!stopped)timer=setTimeout(load,1000)
    }
    load()
    return ()=>{stopped=true;clearTimeout(timer);controller.abort()}
  },[rev])
  async function send(operation,u,app,value){
    if(app&&operation!=='start'&&!confirm(u.name+' · '+names[app.kind]+' 앱을 '+(operation==='stop'?'정지':'재시작')+'합니다. 진행 중인 작업은 재시도될 수 있습니다. 계속할까요?'))return
    const emergency=operation==='emergency'
    if(!emergency)lock(true)
    report('')
    try{
      const res=await fetch('/api/mes',{method:'POST',headers:{'X-VSF':'1','Content-Type':'application/json'},
        body:JSON.stringify({action:'equipment',operation,station:u?.id,version:data.version,kind:app?.kind,pid:app?.pid,value})})
      const result=await res.json()
      if(!res.ok)throw Error(result.error)
    }catch(e){report(e.message)}
    finally{if(!emergency)lock(false);refresh(n=>n+1)}
  }
  const disabled=offline||busy||data.busy
  const apps=data.stations.flatMap(u=>u.apps)
  const sites=[...new Set(data.stations.map(u=>u.factory))]
  const lines=[...new Set(data.stations.filter(u=>!factory||factory===u.factory).map(u=>u.lineName))]
  const rows=data.stations.filter(u=>(!factory||factory===u.factory)&&(!line||line===u.lineName)&&(!blocked||u.reason)&&(u.name+' '+u.group+' '+(u.vin||'')).toLowerCase().includes(filter.trim().toLowerCase()))
  return <main className="equipment">
    <section><h1>설비 관리</h1>
      <b className={offline||data.emergency?'bad':'ok'}>{offline?'통신 확인 중':data.emergency?'비상정지':data.running?'RUN':'STOP'}</b>
      <span>앱 연결 {apps.filter(d=>d.online).length} / {apps.length}</span>
      <button className="trip" onClick={()=>send('emergency')}>전체 비상정지</button>
      {data.emergency&&<button disabled={disabled} onClick={()=>send('release')}>정지 잠금 해제</button>}
    </section>
    <p>가상 라인 전용 · 비상정지 해제 후 MES에서 START를 눌러야 재가동됩니다. 안전문을 닫거나 운전을 허가하면 RUN 중인 공정은 자동 재개됩니다.</p>
    <section>
      <select aria-label="공장" value={factory} onChange={e=>{site(e.target.value);area('')}}><option value="">전체 공장</option>{sites.map(s=><option key={s}>{s}</option>)}</select>
      <select aria-label="라인" value={line} onChange={e=>area(e.target.value)}><option value="">전체 라인</option>{lines.map(s=><option key={s}>{s}</option>)}</select>
      <input type="search" placeholder="공정명 · 그룹 · VIN" value={filter} onChange={e=>search(e.target.value)}/>
      <label><input type="checkbox" checked={blocked} onChange={e=>onlyBlocked(e.target.checked)}/> 인터록 정지 공정만</label>
      <small>{busy?'명령 처리 중':rows.length+'개 공정 · 1초마다 갱신'}</small>
    </section>
    {error&&<p role="alert" className="bad">{error}</p>}
    {!rows.length&&!offline&&<p>{apps.length?'해당 공정이 없습니다.':'Flow Editor에서 독립 PLC 공정을 배포하세요.'}</p>}
    {rows.map(u=><div className="equipmentUnit" key={u.id}>
      <section><strong>{u.factory} / {u.lineName} / {u.group} · {u.name}</strong><span>{u.vin||'차량 없음'}</span>
        <b className={u.reason?'bad':u.permit?'ok':''}>{u.reason||('I6 운전 허용 '+(u.permit?'ON':'OFF'))}</b>
        <small>{u.cycle?'설정 '+u.cycle/1000+'초':'PLC 제어'} · {u.parent?'연동 '+u.parent:'독립 운전'}</small>
        <button aria-pressed={watch===u.id} onClick={()=>inspect(watch===u.id?null:u.id)}>{watch===u.id?'감시 닫기':'PLC 온라인 감시'}</button>
        <button disabled={disabled} onClick={()=>send('permit',u,null,!u.enabled)}>{u.enabled?'운전 차단':'운전 허가'}</button>
        <button disabled={disabled} onClick={()=>send('guard',u,null,!u.guardOpen)}>{u.guardOpen?'안전문 닫기':'안전문 열기'}</button>
      </section>
      <details><summary>외부 제어 주소 · Modbus {u.io.base} · OPC UA {u.id}</summary>
        {u.vendor&&<p>{u.vendor.kind.toUpperCase()} · {u.vendor.host}:{u.vendor.port} · {u.vendor.kind==='mc'?'D':u.vendor.kind==='s7'?'DB':u.vendor.kind==='modbus'?'기준 주소 ':'태그 접두어 '}{u.vendor.base||String(u.vendor.base)}</p>}
        <p>데이터 메모리 · FC03 읽기 / FC06 단일 Word / FC16 전체 필드 쓰기</p>
        {u.io.fields?.map(f=><p key={f.name}>{f.name} · {f.type} · {u.io.base+f.offset} ({f.words}워드)</p>)}
        <p>쓰기 코일 {u.io.base+16}~{u.io.base+63} · 홀딩 레지스터 {u.io.base}~{u.io.base+2} · I16~I63</p>
        {Object.entries(u.io.symbols).filter(([,k])=>/^I/.test(k)&&Number(k.slice(1))>=16).map(([key,k])=>
          <p key={key}>{key} · {k} · 코일 {u.io.base+Number(k.slice(1))} · VSF.PLC.{u.id}.Input{k.slice(1)}</p>)}
      </details>
      {watch===u.id&&<Watch id={u.id}/>}
      <div className="scroll"><table><thead><tr>{['앱','상태','PID','TCP 포트','최근 응답','작업 조건','프로세스 제어'].map(t=><th key={t}>{t}</th>)}</tr></thead>
        <tbody>{u.apps.map(a=><tr key={a.kind}><td>{names[a.kind]}</td>
          <td><b className={a.online&&!a.error?'ok':'bad'}>{a.error||(!a.online?'정지':a.waiting?'처리 중':'연결')}</b></td>
          <td>{a.online?a.pid:'—'}</td><td>{a.port||'—'}</td><td>{a.latency!=null?a.latency+' ms':'—'}</td><td>{setting(a)}</td>
          <td>{(a.online?['stop','restart']:['start']).map(k=><button key={k} disabled={disabled} onClick={()=>send(k,u,a)}>{{start:'기동',stop:'정지',restart:'재시작'}[k]}</button>)}</td></tr>)}</tbody>
      </table></div>
    </div>)}
  </main>
}
