import React,{useEffect,useState} from 'react'

const time=t=>t==null?'—':new Date(t).toLocaleString('ko-KR',{hour12:false})
function duration(a){
  const s=Math.floor(((a.cleared??Date.now())-a.raised)/1000)
  return Math.floor(s/60)+'분 '+s%60+'초'
}

export function FaultPage({alarms,andon}){
  const [data,set]=useState({targets:[],alarms:[],active:[],labels:{}})
  const [busy,lock]=useState(false),[error,report]=useState(''),[offline,disconnect]=useState(false)
  const [rev,update]=useState(0),[limit,more]=useState(200)
  const [selected,select]=useState(''),[mode,method]=useState('inject'),[filter,show]=useState('all')
  const [query,search]=useState('')
  useEffect(()=>{
    let closed=false,timer
    async function load(){
      try{
        const r=await fetch('/api/faults?limit='+limit)
        if(!r.ok)throw Error()
        const result=await r.json()
        if(!closed){set(result);disconnect(false)}
      }catch{if(!closed)disconnect(true)}
      if(!closed)timer=setTimeout(load,1000)
    }
    load()
    return ()=>{closed=true;clearTimeout(timer)}
  },[rev,limit])
  async function send(payload){
    lock(true);report('')
    try{
      const r=await fetch('/api/faults?limit='+limit,{method:'POST',headers:{'X-VSF':'1','Content-Type':'application/json'},
        body:JSON.stringify({...payload,version:data.version})})
      const result=await r.json()
      if(!r.ok)throw Error(result.error)
      set(result)
    }catch(e){report(e.message)}
    finally{lock(false);update(v=>v+1)}
  }
  const disabled=busy||offline
  const target=data.targets.find(t=>t.key===selected)||data.targets[0]
  const rows=(filter==='active'?data.active:data.alarms).filter(a=>
    (filter!=='open'||!a.ack)&&(filter!=='closed'||a.cleared)&&
    [a.name,a.vin,a.message,a.code].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  if(andon)return <Andon {...{data,send,disabled,offline,error}}/>
  const labels=data.labels
  return <main className="faultPage">
    <section><h1>{alarms?'Alarm Manager · 알람 관리':'Fault Simulator · 고장 시뮬레이션'}</h1>
      <small>배포 v{data.version??'–'} · 독립 PLC 라인</small></section>
    {offline&&<p className="bad">통신 단절 · 마지막 수신값입니다.</p>}
    {data.storageError&&<p className="bad">알람 저장 지연 · 재시도 중</p>}
    {(error||data.error)&&<p role="alert" className="bad">{error||data.error}</p>}
    <article><div>활성 알람<strong>{data.active.length}</strong></div>
      <div>활성 미확인<strong>{data.active.filter(a=>!a.ack).length}</strong></div>
      <div>중대 발생 중<strong>{data.active.filter(a=>a.severity==='중대').length}</strong></div></article>
    {alarms?<><section>
      <select aria-label="알람 상태" value={filter} onChange={e=>show(e.target.value)}>
        <option value="all">전체 이력</option><option value="active">발생 중</option>
        <option value="open">미확인</option><option value="closed">해제됨</option>
      </select>
      <input type="search" placeholder="설비 · 코드 · VIN 검색" value={query} onChange={e=>search(e.target.value)}/>
      <small>ACK는 확인만 기록합니다. 고장 복구는 Fault Simulator에서 진행하세요.</small>
    </section>
    <div className="scroll"><table><thead><tr>{['등급','상태','설비 / VIN','알람','발생','확인','해제','지속 시간'].map(k=><th key={k}>{k}</th>)}</tr></thead>
      <tbody>{rows.map(a=><tr key={a.id}>
        <td><b className={a.severity==='중대'?'bad':''}>{a.severity}</b></td><td>{a.cleared?a.reason:'발생 중'}</td>
        <td>{a.name}<br/>{a.vin}</td><td>{a.message}<br/><small>{a.code}</small></td><td>{time(a.raised)}</td>
        <td>{a.ack?time(a.ack):<button disabled={disabled} onClick={()=>send({action:'ack',id:a.id})}>ACK · 확인</button>}</td>
        <td>{time(a.cleared)}</td><td>{duration(a)}</td>
      </tr>)}</tbody></table>{!rows.length&&<p>표시할 알람이 없습니다.</p>}</div>
      {data.total>limit&&filter!=='active'&&<button onClick={()=>more(limit+200)}>이전 이력 더 보기</button>}
    </>:!target?<p>Flow Editor에서 독립 PLC 공정과 설비를 배포하세요.</p>:<>
      <form onSubmit={e=>{
        e.preventDefault()
        const f=new FormData(e.currentTarget)
        send({target:target.key,action:mode,code:f.get('code'),autoReconnect:f.has('autoReconnect'),at:new Date(f.get('at')).getTime(),chance:Number(f.get('chance'))})
      }}>
        <label>대상<select value={target.key} onChange={e=>select(e.target.value)}>
          {data.targets.map(t=><option key={t.key} value={t.key}>{t.name} · {t.key.split(':')[1].slice(0,6)}</option>)}
        </select></label>
        <label>고장 유형<select name="code" key={target.key}>{target.options.map(c=><option key={c} value={c}>{labels[c]}</option>)}</select></label>
        {target.kind!=='conveyor'&&<label><input type="checkbox" name="autoReconnect"/>단절·유실·무응답 후 앱 자동 재기동</label>}
        <label>발생 방식<select value={mode} onChange={e=>method(e.target.value)}>
          <option value="inject">즉시</option><option value="schedule">시각 예약</option><option value="probability">확률</option>
        </select></label>
        {mode==='schedule'&&<label>발생 시각<input required name="at" type="datetime-local" step="1"/></label>}
        {mode==='probability'&&<label>초당 확률(%)<input required name="chance" type="number" min="0.01" max="100" step="0.01" defaultValue="5"/></label>}
        <button disabled={disabled} className="action">{mode==='inject'?'고장 주입':'예약 등록'}</button>
      </form>
      <p>검사 고장은 다음 검사에서 감지됩니다. 확률은 매초 한 번 판정하고 첫 발생 후 예약이 끝납니다. 재배포하면 예약은 취소됩니다.</p>
      <div className="scroll"><table><thead><tr><th>대상</th><th>주입 상태</th><th>감지된 알람</th><th>예약</th><th>조치</th></tr></thead>
      <tbody>{data.targets.map(t=><tr key={t.key}>
        <td><button aria-pressed={target.key===t.key} onClick={()=>select(t.key)}>{t.name}</button></td>
        <td>{labels[t.applied]||'—'}{t.reconnecting?' · 자동 복구 대기':''}</td><td>{t.code?<b className="bad">{labels[t.code]}</b>:t.waiting?'응답 대기':'—'}</td>
        <td>{t.plan&&<>{labels[t.plan.code]} · {t.plan.chance?t.plan.chance+'% / 초':time(t.plan.next)}
          <button disabled={disabled} onClick={()=>send({action:'cancel',target:t.key})}>예약 취소</button></>}</td>
        <td><button disabled={disabled||t.waiting||(!t.applied&&!t.code)} onClick={()=>send({action:'recover',target:t.key})}>복구</button></td>
      </tr>)}</tbody></table></div>
    </>}
  </main>
}

const teams=['보전','품질','생산']
const elapsed=(from,to=Date.now())=>Math.max(0,Math.floor((to-from)/1000))+'초'
function Andon({data,send,disabled,offline,error}){
  const calls=data.calls||[],waiting=data.active.filter(a=>!a.call)
  const [team,setTeam]=useState('보전')
  const history=data.alarms.filter(a=>a.call?.closed).sort((a,b)=>b.call.closed-a.call.closed)
  const open=(e,a)=>{
    e.preventDefault()
    const form=new FormData(e.currentTarget)
    send({action:'call',team,id:a?.id,target:form.get('target'),note:form.get('note')})
  }
  return <main className="faultPage andon">
    <section><h1>ANDON · 현장 호출</h1><small>현장 대응시간은 실제 시간 기준입니다.</small></section>
    {(offline||error||data.storageError)&&<p role="alert" className="bad">{offline?'통신 확인':error||'저장 지연'}</p>}
    <article>{[['미호출 알람',waiting.length],['접수 대기',calls.filter(a=>!a.call.accepted).length],
      ['담당자 배정',calls.filter(a=>a.call.accepted&&!a.call.work).length],['조치 중',calls.filter(a=>a.call.work).length]]
      .map(([k,n])=><div key={k}>{k}<strong>{n}</strong></div>)}</article>
    <form onSubmit={e=>open(e)}>
      <label>호출 팀<select value={team} onChange={e=>setTeam(e.target.value)}>{teams.map(t=><option key={t}>{t}</option>)}</select></label>
      <label>수동 호출 대상<select name="target" required>{data.targets.map(t=><option value={t.key} key={t.key}>{t.name}</option>)}</select></label>
      <label>호출 사유<input name="note" maxLength={160} required/></label>
      <button disabled={disabled||!data.targets.length} className="action">현장 호출</button>
    </form>
    <section><h2>미호출 알람</h2><small>위에서 호출 팀을 선택하세요.</small></section>
    {waiting.map(a=><section key={a.id}><b className="bad">{a.name}</b>{a.message} · {duration(a)}
      <button disabled={disabled} onClick={()=>send({action:'call',id:a.id,team})}>{team}팀 호출</button></section>)}
    {!waiting.length&&<p>미호출 알람이 없습니다.</p>}
    <section><h2>진행 중인 호출</h2></section>
    {calls.map(a=>{
      const c=a.call
      const action=!c.accepted?'accept':!c.work?'work':'finish'
      const needsRecovery=a.code!=='CALL'&&!a.cleared
      return <form key={a.id+action} onSubmit={e=>{
        e.preventDefault()
        send({action,id:a.id,...Object.fromEntries(new FormData(e.currentTarget))})
      }}>
        <b className={c.work?'ok':'bad'}>{c.team}팀 · {c.operator||'접수 대기'}</b>
        <strong>{a.name} · {a.message}</strong>
        <span>{a.vin} · 호출 후 {elapsed(c.at)}</span>
        {action==='accept'&&<label>담당자<input name="operator" maxLength={60} required/></label>}
        {action==='finish'&&<label>조치 내용<input name="note" maxLength={160} required/></label>}
        {needsRecovery&&<small>Fault Simulator에서 실제 고장 복구 후 완료할 수 있습니다.</small>}
        <button disabled={disabled||action==='finish'&&needsRecovery}>{({accept:'접수',work:'조치 시작',finish:'조치 완료'})[action]}</button>
      </form>
    })}
    {!calls.length&&<p>진행 중인 호출이 없습니다.</p>}
    <section><h2>조치 이력</h2></section>
    <div className="scroll"><table><thead><tr>{['호출 시각','위치 / 사유','팀 / 담당자','접수까지','조치 시간','총 경과','조치 내용'].map(t=><th key={t}>{t}</th>)}</tr></thead>
      <tbody>{history.map(({id,name,message,call:c})=><tr key={id}><td>{time(c.at)}</td><td>{name} · {message}</td>
        <td>{c.team} / {c.operator}</td><td>{elapsed(c.at,c.accepted)}</td><td>{elapsed(c.work,c.closed)}</td>
        <td>{elapsed(c.at,c.closed)}</td><td>{c.note}</td></tr>)}</tbody></table></div>
  </main>
}
