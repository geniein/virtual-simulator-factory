import {recipes,planRecipes,describe} from './recipes.js'
import React,{useEffect,useState} from 'react'

const labels={planned:'계획',running:'진행',paused:'투입 정지',done:'완료',cancelled:'취소'}
const time=t=>new Date(t).toLocaleString('ko-KR',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})
export function MesPage(){
  const [model,setModel]=useState(''),[sequence,setSequence]=useState(''),[recipe,choose]=useState('auto')
  const specs=sequence.split('\n').map(x=>x.trim()).filter(Boolean)
  const preview=planRecipes(model,specs,recipe)
  const [data,set]=useState({entries:[],orders:[],vehicles:[]})
  const [id,select]=useState(''),[error,report]=useState(''),[busy,lock]=useState(false)
  const [history,showHistory]=useState(false),[notice,announce]=useState('')
  const [offline,fail]=useState(false),[rev,refresh]=useState(0)
  useEffect(()=>{
    let stopped=false,timer
    async function load(){
      try{
        const res=await fetch('/api/mes?id='+encodeURIComponent(id))
        if(!res.ok)throw Error()
        const value=await res.json()
        if(!stopped){set({...value,id});fail(false)}
      }catch{if(!stopped)fail(true)}
      if(!stopped)timer=setTimeout(load,1000)
    }
    load()
    return ()=>{stopped=true;clearTimeout(timer)}
  },[id,rev])
  async function send(body){
    lock(true);report('');announce('')
    try{
      const res=await fetch('/api/mes',{method:'POST',headers:{'X-VSF':'1','Content-Type':'application/json'},body:JSON.stringify(body)})
      const result=await res.json()
      if(!res.ok)throw Error(result.error)
      if(result.id)select(result.id)
      if(body.action==='simulation-reset'){
        select('');showHistory(false)
        announce('초기화 완료 · 기존 기록은 이전 실적에서 확인할 수 있습니다. 새 계획을 등록하세요.')
      }
      refresh(n=>n+1)
    }catch(e){report(e.message)}
    finally{lock(false)}
  }
  const visible=data.orders.filter(o=>(o.archivedAt!=null)===history)
  const totals=k=>data.orders.filter(o=>o.archivedAt==null).reduce((sum,o)=>sum+o[k],0)
  const selected=data.orders.find(o=>o.id===id)
  const disabled=busy||offline||data.fault
  return <main className="mes">
    <section><h1>MES · 생산 관리</h1><small>독립 PLC 라인 · 1초마다 갱신</small></section>
    <section className="lineControl">
      <strong>독립 PLC 전체 · {offline||data.running==null?'상태 미확인':data.emergency?'비상정지 · 설비 관리에서 해제':data.running?'RUN':'STOP'}</strong>
      <button disabled={disabled||data.emergency||data.running!==false} onClick={()=>send({action:'line-start'})}>▶ START</button>
      <button disabled={offline||!data.running} onClick={()=>send({action:'line-stop'})}>■ STOP</button>
      <button disabled={disabled||data.running!==false} onClick={()=>{if(confirm('재공 차량과 생산실적은 유지하고 모든 독립 PLC의 메모리·타이머·수동 입력을 초기화합니다. 계속할까요?'))send({action:'line-reset'})}}>↻ RESET</button>
      <label>시뮬레이션 배속<select disabled={disabled||!data.version} value={data.speed||1}
        onChange={e=>send({action:'speed',value:Number(e.target.value),version:data.version})}>
        {[0.5,1,2,5,10].map(s=><option key={s} value={s}>{s}×</option>)}</select></label>
      <button className="simReset"  disabled={disabled||data.running!==false||!data.reset} onClick={()=>{
        const {orders,vehicles,token}=data.reset
        if(confirm('작업지시 '+orders+'건을 취소하고 수동 투입 포함 재공 차량 '+vehicles+'대를 제거합니다.\nPLC와 이송 구간, 고장 및 예약, 현재 실적 집계가 초기화됩니다. 배치와 과거 기록은 보존됩니다.\n초기화 후 되돌릴 수 없습니다. 계속할까요?'))
          send({action:'simulation-reset',token})
      }}>시뮬레이션 초기화</button>
      <small>STOP은 투입과 이송을 멈춥니다. 초기화 전 STOP을 누르세요. RESET은 차량을 유지합니다.</small>
    </section>
    {notice&&<p role="status" className="ok">{notice}</p>}
    {(offline||data.fault||error)&&<p className="bad" role="alert">{offline?'MES 연결 확인':data.fault?'저장 지연 · 복구 대기':error}</p>}
    <article>{[['투입','issued'],['재공','wip'],['출고','completed']].map(([label,k])=><div key={k}>{label}<strong>{totals(k)} 대</strong></div>)}</article>
    {!!data.lanes?.length&&<div className="signOff">
      <h2>공정 간 이송 제어</h2>
      {data.lanes.map(l=><section key={l.id}>
        <strong>{l.name}</strong><span>{l.type==='buffer'?'FIFO 버퍼':'컨베이어'} · {l.queue.length}/{l.capacity}대</span>
        <small>{!data.running?'라인 정지':l.mode!=='RUN'?l.mode:l.accepting?'진입 가능':'진입 대기'}</small>
        <select aria-label={l.name+' 운전 상태'} disabled={disabled} value={l.mode}
          onChange={e=>send({action:'transport',id:l.id,mode:e.target.value,version:data.version})}>
          <option value="RUN">RUN · 운전</option><option value="STOP">STOP · 정지</option><option value="FAULT">FAULT · 고장</option>
        </select>
      </section>)}
    </div>}
    <div className="signOff">
      <h2>SIGN OFF · 최종 출고 승인</h2>
      {!data.signOff?.length&&<p>마지막 공정의 검사와 PLC 승인이 끝나면 차량이 표시됩니다.</p>}
      {data.signOff?.map(({station,name,vin,version,available})=><section key={station}>
        <strong>{name}</strong><span>VIN　{vin}</span>
        <button className="action" disabled={disabled||!available} onClick={()=>{
          if(confirm(vin+' 차량을 최종 출고하시겠습니까?'))send({action:'sign-off',station,vin,version})
        }}>SIGN OFF</button>
      </section>)}
    </div>
    <h2>생산계획 등록</h2>
    {!data.entries.length?<p>Flow Editor에서 독립 PLC 3공정 예제를 추가하고 저장 및 배포하세요.</p>:
      <form onSubmit={e=>{
        e.preventDefault()
        const f=Object.fromEntries(new FormData(e.currentTarget))
        send({...f,sequence:specs,action:'plan',target:Number(f.target),seconds:Number(f.seconds),start:f.start?new Date(f.start).getTime():null})
      }}>
        <label>차종<input required name="model" value={model} onChange={e=>setModel(e.target.value)} placeholder="예) SUV-A" maxLength={40}/></label>
        <label>투입 공정<select name="entry">{data.entries.map(n=><option key={n.id} value={n.id}>{n.name} · {n.id.slice(0,6)} · {!n.online?'오프라인':!n.enabled?'정지':n.car?'점유':'대기'}</option>)}</select></label>
        <label>목표 수량<input required type="number" name="target" min="1" max="1000" defaultValue="10"/></label>
        <label>투입 간격(초)<input required type="number" step="0.25" min="0.25" max="86400" name="seconds" defaultValue="3"/></label>
        <label>시작 예정 · 선택<input type="datetime-local" name="start"/></label>
        <label>작업 레시피<select name="recipe" value={recipe} onChange={e=>choose(e.target.value)}>
          <option value="auto">차량별 자동 선택</option>
          {recipes.map(r=><option key={r.id} value={r.id}>{r.name} · {r.torque} Nm × {r.count}</option>)}
        </select></label>
        <label className="sequence">사양별 생산순서 · 한 줄에 한 대, 목표 수량까지 반복<textarea name="sequence" rows="3" value={sequence} onChange={e=>setSequence(e.target.value)} placeholder={'흰색 / 기본형\n검정 / 고급형\n청색 / 전기차'} /></label>
        <div className="recipePreview">
          <b>투입 순서별 작업 조건</b>
          <p>{recipe==='auto'?'사양에 기본형, 고급형, 전기차 중 하나를 적으세요. 지정하지 않으면 차종을 확인하고 일치 항목이 없으면 기본형을 적용합니다.':'선택한 레시피를 모든 차량에 적용합니다.'}</p>
          {preview.map((r,i)=><div key={i}>{i+1}. {specs[i]||model||'기본'}　<strong>{describe(r)}</strong></div>)}
        </div>
        <button className="action" disabled={disabled}>계획 등록</button>
      </form>}
    <section><h2>{history?'이전 실적':'작업지시'}</h2>
      <button onClick={()=>{showHistory(!history);select('')}}>{history?'현재 작업지시':'이전 실적'}</button><small>{history?'초기화 이전의 작업지시와 차량 이력입니다.':'시작을 누르면 예정 시각부터 투입합니다. 투입 정지 중에도 재공 차량은 이동합니다.'}</small></section>
    <div className="scroll"><table><thead><tr>{['지시 번호','차종 / 투입구','시작 예정','간격','목표','투입','재공','출고','상태','작업'].map(t=><th key={t}>{t}</th>)}</tr></thead>
      <tbody>{visible.map(o=>{
        const action=(a,text)=><button disabled={disabled} onClick={()=>send({action:a,id:o.id})}>{text}</button>
        return <tr key={o.id} className={o.id===id?'selected':''}>
          <td><button onClick={()=>select(o.id)}>{o.id.slice(0,8)}</button></td><td>{o.model} / {o.name}{o.recipes?<details><summary>사양 및 레시피</summary>{o.recipes.map((r,i)=><div key={i}>{i+1}. {o.sequence[i]} · {describe(r)}</div>)}</details>:<small> {o.sequence?.join(' → ')}</small>}</td><td>{time(o.start)}</td>
          <td>{o.seconds}초</td><td>{o.target}</td><td>{o.issued}</td><td>{o.wip}</td><td>{o.completed}</td>
          <td>{o.waiting||labels[o.status]}</td>
          <td>{o.status==='planned'&&action('start','시작')}{o.status==='paused'&&action('start','재개')}
            {o.status==='running'&&action('pause','투입 정지')}
            {!o.wip&&['planned','paused'].includes(o.status)&&action('cancel','취소')}</td></tr>
      })}</tbody></table>{!visible.length&&<p>표시할 작업지시가 없습니다.</p>}</div>
    <section><h2>차량별 공정 이력</h2><small>{selected?selected.model+' · '+id.slice(0,8):'지시 번호를 선택하세요.'}</small></section>
    {selected&&data.id===id&&<div className="scroll"><table><thead><tr><th>순번 · 차량 번호</th><th>사양</th><th>공정별 진입 → 이탈</th><th>출고</th></tr></thead>
      <tbody>{data.vehicles.slice().reverse().map(c=><tr key={c.id}><td>{c.number} · {c.id}</td><td>{c.spec||"기본"}{c.recipe&&<div><small>{describe(c.recipe)}</small></div>}</td><td>{c.path.map(p=><div key={p.id}>{p.name}　{time(p.at)} → {p.left?time(p.left):p.position!=null?'구간 재공':'작업 중'}
        {!!p.attempts?.length&&<details><summary>작업 상세 · {p.attempts.length}건</summary>
          {p.attempts.map((r,i)=><div key={i}>{time(r.at)}　{r.kind==='tightening'?r.step+'/'+r.count+'회 · '+r.torque+' Nm / '+r.angle+'°':r.kind==='vision'?(r.vision||'비전')+' · '+r.score:'바코드 '+(r.raw||r.vin)}　<b className={r.ok?'ok':'bad'}>{r.ok?'OK':r.code||'NG'}</b></div>)}
        </details>}
        {p.results?.map(r=><small key={r.kind}> · {r.kind==='tightening'?r.torque+' Nm / '+r.angle+'°':r.kind==='vision'?'비전 '+r.score:'바코드 '+r.vin} {r.ok?'OK':'NG'}</small>)}</div>)}</td><td>{c.removedAt!=null?'초기화로 제거':c.done?time(c.done):'재공'}</td></tr>)}</tbody></table>
      {!data.vehicles.length&&<p>투입된 차량이 없습니다.</p>}</div>}
  </main>
}
