import React,{useState,useEffect} from 'react'
import {createRoot} from 'react-dom/client'
import {factory,lines,cycle,changeOperation,receive} from './factory.js'

const local=location.protocol==='file:'
const preview=factory('preview')
let counter=0
function record(id,raw){
  const d=preview.devices.find(item=>item.id===id)
  const event=reading(id,raw)
  event.at=new Date(Date.now()-offset).toISOString()
  d.history=[event,...d.history.slice(0,9)]
  return true
}
function tick(step=false){
  cycle(preview,r=>receive(preview,{...r,id:++counter,at:new Date(Date.now()-offset).toISOString()}),record,step)
}
let offset=0
const time=r=>new Date(r.at).toTimeString().slice(0,8)
import {catalog,reading,sample} from './devices.js'
if(local){
  preview.devices=catalog.map(item=>({...item,role:'mock',status:'모의 실행',count:0,history:[]}))
  for(offset=45000;offset>0;offset-=3000)tick()
}

function Operation({data,set,connected}){
  const [error,report]=useState('')
  async function run(mode){
    report('')
    if(local){
      if(mode==='step')tick(true)
      else changeOperation(preview,mode)
      set({...preview})
      return
    }
    try{
      const res=await fetch('/simulation/'+mode,{method:'POST',headers:{'X-VSF':'1'}})
      if(!res.ok)throw Error()
    }catch{report('모드 변경 또는 실행에 실패했습니다. 연결을 확인하세요.')}
  }
  const modes={auto:'자동',production:'생산',manual:'수동'}
  const mixed=data.devices?.some(d=>d.role!=='mock')
  return <div className="operation">
    {Object.entries(modes).map(([key,label])=><button key={key} aria-pressed={data.operation===key}
      disabled={!connected||key==='production'&&mixed} onClick={()=>run(key)}>{label}</button>)}
    {data.operation==='manual'&&<button disabled={!connected||data.paused} onClick={()=>run('step')}>1회 진행</button>}
    <span>{data.operation==='manual'?'공정 진행과 설비 전송을 개별 실행합니다.':
      data.operation==='production'?'TR-01 바코드 → 체결 → 비전 합격 후 이송':
      'TR-01 차량 번호로 모의 바코드와 비전을 자동 전송합니다.'}</span>
    {data.operation!=='manual'&&<strong>{data.cycleMs/1000}초 주기</strong>}
    {error&&<span role="alert">{error}</span>}
  </div>
}

function Devices({data,connected,set}){
  const [error,report]=useState('')
  async function send(d){
    report('')
    if(local){
      d.history=[reading(d.id,sample(d.id,++d.count)),...d.history.slice(0,9)]
      set({...preview})
      return
    }
    try{
      const res=await fetch('/mock/'+d.id,{method:'POST',headers:{'X-VSF':'1'}})
      if(!res.ok)throw Error()
    }catch{report(d.model+' 모의 전송 실패 · 연결 상태를 확인하세요.')}
  }
  return <>
    <section><h2>설비 통신</h2><small>TCP Socket</small></section>
    <div className="devices">
      <div><small>체결기 · Open Protocol</small>
        <h3>MID 0061 <b className="ok">{data.mode==='live'?'실장비':'모의'}</b></h3>
        {connected?data.stations.filter(s=>s.online).length+'대 연결':'서버 단절'}
        <p>최근 체결　{data.history[0]?.station||'—'}　{data.history[0]?.torque??'—'} N·m</p>
      </div>
      {data.devices?.map(d=>{
        const last=d.history[0]
        return <div key={d.id}>
          {d.role==='mock'&&<button className="right" disabled={!connected} onClick={()=>send(d)}>모의 전송</button>}
          <small>KEYENCE · {d.name}</small>
          <h3>{d.model} <b className={d.role==='mock'?'ok':'real'}>{{mock:'모의',server:'서버',client:'클라이언트'}[d.role]}</b></h3>
          {connected?d.status:'서버 단절'} <small>{d.endpoint} {d.eol}</small>
          <p>최근 수신　{last?.raw||'—'}　{last&&time(last)}</p>
          <details><summary>수신 원문 · 최근 {d.history.length}건</summary>
            {d.history.map((r,i)=><p key={i}>{time(r)}　{r.raw}</p>)}
          </details>
        </div>
      })}
    </div>
    {error&&<p className="bad">{error}</p>}
  </>
}

export function App(){
  const [data,set]=useState(local?preview:factory('loading'))
  const [connected,link]=useState(local)
  const [filter,select]=useState('')
  useEffect(()=>{
    if(local){
      const timer=setInterval(()=>{tick();set({...preview})},3000)
      return ()=>clearInterval(timer)
    }
    const stream=new EventSource('/events')
    stream.onmessage=e=>{set(JSON.parse(e.data));link(true)}
    stream.onerror=()=>link(false)
    return ()=>stream.close()
  },[])
  const live=data.mode==='live'
  const results=data.history.filter(r=>!filter||r.station===filter)
  const active=data.stations.filter(s=>s.online).length
  const toggle=()=>{
    if(local){preview.paused=!preview.paused;set({...preview})}
    else fetch(data.paused?'/resume':'/pause',{method:'POST',headers:{'X-VSF':'1'}})
  }
  return <>
    <header><div><strong><i>///</i> VSF</strong> 의장 공장 모니터
    <span className="right">{local?'로컬 데모':live?'실제 체결기':'가상 체결기'}　·　{data.persistent?'PostgreSQL':'메모리'}</span></div></header>
    <main>
      <section><h1>공정 현황</h1>
        <b className={connected?'ok':'bad'}>● {connected?(data.paused?'일시정지':'실시간'):'서버 연결 끊김'}</b>
        {!live&&<button className="action" disabled={!connected} onClick={toggle}>{data.paused?'▶  재개':'Ⅱ  일시정지'}</button>}
      </section>
      {!live&&data.operation&&<Operation data={data} set={set} connected={connected}/>}
      <article>
        <div>체결기 연결 <strong>{active} / {data.stations.filter(s=>local||s.configured).length}</strong></div>
        <div>{live?'결과 수신 공정':'생산 완료'} <strong>{live?data.stations.filter(s=>s.last).length:data.produced}</strong></div>
        <div>최근 체결 <strong>{data.history.length}</strong></div>
        <div>최근 NOK <strong style={{color:'#ca4837'}}>{data.history.filter(r=>!r.ok).length}</strong></div>
      </article>
      <Devices data={data} connected={connected} set={set}/>
      {lines.map(([prefix,name],i)=><div className="line" key={prefix}>
        <aside>0{i+1}<h2>{name}</h2>{['TRIM','CHASSIS','FINAL'][i]}</aside>
        {data.stations.filter(s=>s.id.startsWith(prefix)).map(s=>{
          const r=s.last
          const status=!connected?'서버 단절':!s.online?(s.configured?'연결 끊김':'미설정'):live?'연결됨':!s.car?'대기':s.done?'완료':s.awaitVision?'비전 대기':r?.vin===s.car&&!r.ok?'재작업':'작업 중'
          return <button key={s.id} className={'card '+(filter===s.id?'selected ':'')+(r&&!r.ok?'warn':'')} onClick={()=>select(filter===s.id?'':s.id)}>
            <strong>{s.id}</strong><small className={'right '+(!s.online||!connected?'':status==='재작업'?'bad':'ok')}>{status}</small>
            <p>{(live?r?.vin:s.car)||'—'}</p>
            {r?<><b className={r.ok?'ok':'bad'}>{r.ok?'OK':'NOK'}</b> <strong>{r.torque.toFixed(2)}</strong> N·m
            <footer>{time(r)} <span className="right">{r.angle}°</span></footer></>:<footer>수신 대기</footer>}
          </button>
        })}
      </div>)}
      <section><h2>체결 이력</h2><small>최근 200건 기준</small>
        {filter&&<button onClick={()=>select('')}>{filter}　×</button>}
      </section>
      <div className="scroll"><table><thead><tr>{['수신 시각','공정','차량 번호','체결 ID','토크 (N·m)','각도','판정'].map(x=><th key={x}>{x}</th>)}</tr></thead>
      <tbody>{results.map((r,i)=><tr key={i}><td>{time(r)}</td><td>{r.station}</td><td>{r.vin||'—'}</td><td>{r.id}</td><td>{r.torque.toFixed(2)}</td><td>{r.angle}°</td><td><b className={r.ok?'ok':'bad'}>{r.ok?'OK':'NOK'}</b></td></tr>)}</tbody></table>
      {!results.length&&<p>체결 결과를 기다리고 있습니다.</p>}</div>
    </main></>
}
if(typeof document!=='undefined') createRoot(document.getElementById('root')).render(<App/>)
