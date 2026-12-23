import React,{useState,useEffect,useRef} from 'react'
import example from './examples/assembly-scenario.json'

const match=(list,field,id,name)=>{
  const named=list.filter(t=>t.name===name)
  return list.find(t=>t[field]===id)||(named.length===1?named[0]:null)
}
const seconds=t=>t==null?'—':(t/1000).toFixed(1)+'초'
const status={paused:'투입 정지',running:'진행',done:'완료',cancelled:'취소'}
const initial={...example,name:'시나리오 A',entry:'',entryName:'',events:[],speed:1,autoSignOff:false}
export function ScenarioPage(){
  const [d,set]=useState({entries:[],targets:[],runs:[]}),[config,edit]=useState(initial)
  const [offline,fail]=useState(true),[busy,lock]=useState(false),[error,report]=useState(''),[rev,update]=useState(0)
  const file=useRef()
  useEffect(()=>{
    let closed=false,timer
    async function load(){
      try{
        const res=await fetch('/api/mes?scenario=1')
        if(!res.ok)throw Error()
        const data=await res.json()
        if(!closed){set(data);fail(false)}
      }catch{if(!closed)fail(true)}
      if(!closed)timer=setTimeout(load,750)
    }
    load()
    return ()=>{closed=true;clearTimeout(timer)}
  },[rev])
  const patch=values=>edit(c=>({...c,...values}))
  const entry=config.entry||d.entries[0]?.id
  const change=(index,values)=>patch({events:config.events.map((e,i)=>i===index?{...e,...values}:e)})
  const current=d.runs.find(o=>o.id===d.active)
  function snapshot(){
    return {...config,entry,entryName:d.entries.find(t=>t.id===entry)?.name,
      sequence:config.sequence.map(s=>s.trim()).filter(Boolean),
      events:config.events.map(e=>({...e,targetName:d.targets.find(t=>t.key===e.target)?.name}))}
  }
  function load(c){
    try{
      const start=match(d.entries,'id',c.entry,c.entryName)
      if(!start)throw Error('배포된 투입 공정과 파일을 확인하세요.')
      if(![c.model,c.name,...c.sequence].every(x=>typeof x==='string')||
        ![c.target,c.interval,c.speed,c.rates.tightening,c.rates.vision].every(Number.isFinite)||typeof c.autoSignOff!=='boolean')
        throw Error('생산 조건을 확인하세요.')
      const events=c.events.map(e=>{
        const t=match(d.targets,'key',e.target,e.targetName)
        if(!t?.options.includes(e.code)||![e.at,e.duration].every(Number.isFinite))throw Error('고장 대상과 발생 시간을 확인하세요.')
        return {...e,target:t.key}
      })
      edit({...c,entry:start.id,events})
      report('')
    }catch(e){report('불러오기 실패 · '+e.message)}
  }
  async function send(action){
    lock(true);report('')
    try{
      const res=await fetch('/api/mes',{method:'POST',headers:{'X-VSF':'1','Content-Type':'application/json'},
        body:JSON.stringify({action,id:d.active,version:d.version,config:action==='scenario-start'?snapshot():undefined})})
      const result=await res.json()
      if(!res.ok)throw Error(result.error)
      update(v=>v+1)
    }catch(e){report(e.message)}
    finally{lock(false)}
  }
  const disabled=busy||offline
  return <main className="scenario">
    <section><h1>생산 시나리오</h1><b className={d.running?'ok':''}>{d.running?'RUN':'STOP'} · {d.speed||1}×</b>
      <button disabled={disabled} onClick={()=>load(example)}>20공정 예제</button>
      <button disabled={!entry} onClick={()=>{
        const a=document.createElement('a')
        a.href=URL.createObjectURL(new Blob([JSON.stringify(snapshot(),null,2)],{type:'application/json'}))
        a.download=config.name+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)
      }}>JSON 저장</button>
      <button onClick={()=>file.current.click()}>JSON 불러오기</button>
      <input hidden type="file" accept=".json" ref={file} onChange={async e=>{
        const f=e.target.files[0];e.target.value=''
        if(!f)return
        try{if(f.size>140000)throw Error();load(JSON.parse(await f.text()))}catch{report('JSON 파일 형식과 크기를 확인하세요.')}
      }}/>
    </section>
    {(error||offline||d.error)&&<p className="bad" role="alert">{offline?'서버 연결 확인':error||d.error}</p>}
    {current&&<div className="scenarioRun">
      <section><h2>{current.config.name}</h2><strong>가상 경과 {seconds(d.elapsed)} · 출고 {current.completed} / {current.config.target}</strong>
        <button disabled={disabled} onClick={()=>send(d.running?'line-stop':'line-start')}>{d.running?'일시정지':'재개'}</button>
        <button disabled={disabled} onClick={()=>confirm('라인 정지와 고장 복구 후 종료합니다. 재공 차량은 MES에 남습니다.')&&send('scenario-stop')}>시나리오 중단</button>
      </section>
      {current.events.map((e,i)=><p key={i}>{d.targets.find(t=>t.key===e.target)?.name} · {d.labels[e.code]} · {e.state} · 발생 {seconds(e.raised)} / 복구 {seconds(e.cleared)}</p>)}
      <p>수리가 필요한 차량은 QMS에서 처리하세요. 자동 출고가 꺼져 있으면 MES에서 SIGN OFF가 필요합니다.</p>
    </div>}
    <form onSubmit={e=>{e.preventDefault();send('scenario-start')}}>
      <fieldset disabled={disabled||!!current}><legend>생산 조건</legend>
        <label>시나리오 이름<input required maxLength={60} value={config.name} onChange={e=>patch({name:e.target.value})}/></label>
        <label>투입 공정<select value={entry||''} required onChange={e=>patch({entry:e.target.value})}>{d.entries.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
        <label>차종<input required value={config.model} onChange={e=>patch({model:e.target.value})}/></label>
        <label>목표 대수<input required type="number" min="1" max="1000" value={config.target} onChange={e=>patch({target:+e.target.value})}/></label>
        <label>투입 간격 (초)<input required type="number" min="0.25" max="86400" step="0.01" value={config.interval} onChange={e=>patch({interval:+e.target.value})}/></label>
        <label>배속<select value={config.speed} onChange={e=>patch({speed:+e.target.value})}>{[0.5,1,2,5,10].map(s=><option key={s} value={s}>{s}×</option>)}</select></label>
        {['tightening','vision'].map(k=><label key={k}>{k==='vision'?'비전':'체결'} 건별 불량률 (%)<input type="number" min="0" max="100" step="0.01" required
          value={config.rates[k]} onChange={e=>patch({rates:{...config.rates,[k]:+e.target.value}})}/></label>)}
        <label>사양 순서 · 줄별 반복<textarea rows={3} value={config.sequence.join('\n')} onChange={e=>patch({sequence:e.target.value.split('\n')})}/></label>
        <label><span><input type="checkbox" checked={config.autoSignOff} onChange={e=>patch({autoSignOff:e.target.checked})}/> 승인 가능 차량 자동 SIGN OFF</span></label>
      </fieldset>
      <fieldset disabled={disabled||!!current}><legend>고장 및 자동 복구 · 가상 시간</legend>
        {config.events.map((e,i)=>{
          const t=d.targets.find(t=>t.key===e.target)
          return <div key={i}>
            <label>대상<select value={e.target} onChange={v=>{
              const target=v.target.value;change(i,{target,code:d.targets.find(t=>t.key===target).options[0]})
            }}>{d.targets.map(t=><option key={t.key} value={t.key}>{t.name}</option>)}</select></label>
            <label>유형<select value={e.code} onChange={v=>change(i,{code:v.target.value})}>{t?.options.map(k=><option key={k} value={k}>{d.labels[k]}</option>)}</select></label>
            <label>시작 후 (초)<input type="number" required min={0} step="0.1" value={e.at} onChange={v=>change(i,{at:+v.target.value})}/></label>
            <label>지속 (초)<input type="number" required min={0.1} step="0.1" value={e.duration} onChange={v=>change(i,{duration:+v.target.value})}/></label>
            <button type="button" onClick={()=>patch({events:config.events.filter((_,j)=>j!==i)})}>삭제</button>
          </div>
        })}
        <button type="button" disabled={!d.targets.length} onClick={()=>patch({events:[...config.events,{at:10,duration:5,target:d.targets[0].key,code:d.targets[0].options[0]}]})}>＋ 고장 추가</button>
      </fieldset>
      <section><small>빈 라인 STOP 상태에서 실행하세요. 실행 시 MES 작업지시와 라인이 시작됩니다.</small>
        <button className="action" disabled={disabled||d.running||!!current||!entry}>시나리오 실행</button></section>
    </form>
    <section><h2>실행 결과 비교</h2></section>
    <div className="scroll"><table><thead><tr>{['시나리오','상태','설정 배속','투입','출고 / 목표','NG 차량','가상 경과','설정'].map(t=><th key={t}>{t}</th>)}</tr></thead>
      <tbody>{d.runs.map(o=><tr key={o.id}><td>{o.config.name}</td><td>{status[o.status]||o.status}</td><td>{o.config.speed}×</td>
        <td>{o.issued}</td><td>{o.completed} / {o.config.target}</td><td>{o.ng}</td><td>{seconds(o.id===d.active?d.elapsed:o.elapsed)}</td>
        <td><button onClick={()=>load(o.config)}>불러오기</button></td></tr>)}</tbody></table></div>
  </main>
}
