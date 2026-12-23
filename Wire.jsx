import React,{useState,useEffect} from 'react'
const names={mc:'Mitsubishi MC',s7:'Siemens S7',cip:'Rockwell CIP',barcode:'바코드',vision:'비전',tightening:'Open Protocol',modbus:'Modbus TCP',opcua:'OPC UA'}
const modes={normal:'정상',delay:'응답 지연',loss:'응답 유실',offline:'연결 차단'}
const raw=e=>e.hex?.replace(/../g,p=>{const n=parseInt(p,16);return n>=32&&n<127?String.fromCharCode(n):'·'})||''
export function Wire(){
  const [port,select]=useState(0),[ports,list]=useState([]),[rows,set]=useState([])
  const [paused,pause]=useState(false),[delay,time]=useState(500),[err,report]=useState('')
  const [hex,format]=useState(false),[filter,search]=useState(''),[stations,map]=useState({})
  useEffect(()=>{
    let stopped=false,timer,since=0
    async function poll(){
      try{
        const res=await fetch('/api/wire?port='+port+'&since='+since)
        const data=await res.json()
        if(stopped)return
        if(!res.ok)throw Error(data.error)
        list(data.ports)
        if(!paused){
          const replace=!since||since>data.seq
          set(old=>[...data.events.reverse(),...(replace?[]:old)].slice(0,200))
          since=data.seq
        }
        report('')
      }catch(e){if(!stopped)report(e.message)}
      if(!stopped)timer=setTimeout(poll,800)
    }
    poll()
    return ()=>{stopped=true;clearTimeout(timer)}
  },[port,paused])
  const keys=ports.map(p=>p.port).join()
  useEffect(()=>{
    fetch('/api/mes?equipment=1').then(r=>r.json()).then(({stations})=>
      map(Object.fromEntries(stations.flatMap(s=>s.apps.map(a=>[a.port,s.name]))))).catch(()=>{})
  },[keys])
  async function apply(mode){
    try{
      const r=await fetch('/api/wire',{method:'POST',headers:{'X-VSF':'1','Content-Type':'application/json'},
        body:JSON.stringify({port,mode,delay:mode==='delay'?delay:500})})
      const data=await r.json()
      if(!r.ok)throw Error(data.error)
      list(data.ports)
    }catch(e){window.alert(e.message)}
  }
  const target=ports.find(p=>p.port===port)
  return <main className="wire">
    <section><h1>통신 모니터</h1><b className={err?'bad':'ok'}>{err||(paused?'화면 정지':'실시간')}</b>
      <button className="action" onClick={()=>pause(!paused)}>{paused?'다시 보기':'화면 일시정지'}</button></section>
    <article><div>외부 포트<strong>{ports.length}</strong></div><div>연결 수<strong>{ports.reduce((n,p)=>n+p.count,0)}</strong></div>
      <div>장애 적용 중<strong>{ports.filter(p=>p.mode!=='normal').length}</strong></div></article>
    <section><select aria-label="통신 포트" value={port} onChange={e=>{select(+e.target.value);set([]);pause(false)}}>
      <option value={0}>전체 포트</option>{ports.map(p=><option key={p.port} value={p.port}>{p.port} {stations[p.port]} {names[p.kind]} · {modes[p.mode]} ({p.count})</option>)}</select>
      <input placeholder="MID, FC, VIN, 오류 검색" value={filter} onChange={e=>search(e.target.value)}/>
      <label><input type="checkbox" checked={hex} onChange={e=>format(e.target.checked)}/> HEX</label></section>
    {target?<section><strong>외부 연결 시험</strong>
      <label><input type="number" min="1" max="10000" value={delay} onChange={e=>time(+e.target.value)}/> ms</label>
      {Object.entries(modes).map(([m,label])=><button key={m} aria-pressed={target.mode===m} onClick={()=>apply(m)}>{label}{m==='delay'&&target.mode===m?' '+target.delay+' ms':''}</button>)}</section>:
      <p>포트를 선택하면 장애 시험을 시작할 수 있습니다.</p>}
    <p>응답이 유실돼도 쓰기 명령은 실행될 수 있습니다. 정상 복구 후 클라이언트의 재접속을 확인하세요.</p>
    <div className="scroll"><table><thead><tr>{['시각','포트 / 세션','방향','전문','응답 ms','오류','원문 · 최대 512 B'].map(t=><th key={t}>{t}</th>)}</tr></thead>
    <tbody>{rows.filter(e=>[e.label,e.dir,e.error,raw(e),e.hex].join(' ').toLowerCase().includes(filter.toLowerCase())).map(e=>
      <tr key={e.seq} className={e.error||['DROP','REJECT'].includes(e.dir)?'warn':''}>
        <td>{new Date(e.at).toISOString().slice(11,23)} UTC</td><td>{e.port} / {e.sid||'—'}</td><td>{e.dir}</td>
        <td>{e.label}</td><td>{e.ms??'—'}</td><td>{e.error}</td><td><code>{hex?e.hex:raw(e)}</code></td></tr>)}</tbody></table>
      {!rows.length&&<p>통신 대기 중</p>}</div></main>
}
