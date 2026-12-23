import React,{useEffect,useState} from 'react'
// Render compiler instructions as contacts, parallel paths and coils.
function network(row,bit){
  const stack=[]
  for(const t of row){
    if(t==='AND'||t==='OR'){
      const right=stack.pop(),left=stack.pop()
      stack.push(t==='OR'?<span className="parallel">{left}<br/>{right}</span>:<>{left} ─ {right}</>)
    }else if(t==='NOT')stack.push(<>¬({stack.pop()})</>)
    else if(t.startsWith('='))return <>{stack.pop()} ─ ({bit(t.slice(1))})</>
    else if(t.includes(':')){
      const [kind,id,preset]=t.split(':')
      return <>{stack.map((term,j)=><React.Fragment key={j}>{j?' / ':''}{term}</React.Fragment>)} → {kind} [{preset}] → {bit('B'+id)}</>
    }else stack.push(t==='TRUE'?'ON':t==='FALSE'?'OFF':bit(t))
  }
}
export function Watch({id}){
  const [d,set]=useState(null),[error,fail]=useState('')
  useEffect(()=>{
    const controller=new AbortController()
    let timer
    async function read(){
      try{
        const r=await fetch('/api/mes?watch='+encodeURIComponent(id),{signal:controller.signal})
        const value=await r.json()
        if(!r.ok)throw Error(value.error)
        set(value);fail('')
      }catch(e){fail(e.message)}
      if(!controller.signal.aborted)timer=setTimeout(read,300)
    }
    read()
    return ()=>{clearTimeout(timer);controller.abort()}
  },[id])
  if(error||!d)return <p>{error||'PLC 스캔 수신 중'}</p>
  const bit=key=><span className={d.values[key]?'lit':''} title={key}>{d.names[key]||key} · {+d.values[key]}</span>
  return <div className="watch">
    <strong>온라인 감시 · 스캔 {d.scans} · 주기 초과 {d.missed} · {d.fault||'정상'}</strong>
    <details open><summary>데이터 메모리 · Rust PLC</summary>
      {Object.entries(d.data||{}).map(([name,value])=><span key={name}>{name} · {JSON.stringify(value)}</span>)}
    </details>
    <p>변수</p>{Object.keys(d.names).map(k=><React.Fragment key={k}>{bit(k)}</React.Fragment>)}
    {d.blocks.map(b=><p key={b.name}>{b.name} · {b.type} · {/^(TON|TP|TOF)$/.test(b.type)?'ET / PT (ms)':/^CT/.test(b.type)?'CV / PV':'상태'} {b.value} / {b.preset} · Q {+b.q}</p>)}
    <details open><summary>ST / LD 논리 회로 · 녹색 ON · ¬ 반전</summary>
      {d.networks.map((row,i)=><div key={i}>{i+1} │ {network(row,bit)} │</div>)}
    </details>
    <details><summary>I / Q / M 전체 비트</summary>
      {['I','Q','M'].map(k=><div key={k}>{Array.from({length:64},(_,i)=><React.Fragment key={i}>{bit(k+i)}</React.Fragment>)}</div>)}
    </details>
  </div>
}
