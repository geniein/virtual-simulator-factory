import React,{useState,useEffect} from 'react'

const time=t=>new Date(t).toLocaleString('ko-KR',{hour12:false})
function measurement(r){
  if(r.kind==='tightening')return r.step+' / '+r.count+' · '+r.torque+' Nm (목표 '+r.target+' Nm) · '+r.angle+'°'
  if(r.kind==='vision')return r.vision+' · '+r.score+(r.threshold?' (기준 '+r.threshold+')':'')
  return r.raw||r.vin
}
export function Quality(){
  const [data,set]=useState({rows:[],queue:[]}),[vin,select]=useState('')
  const [filter,search]=useState(''),[ng,onlyNG]=useState(false)
  const [error,report]=useState(''),[offline,fail]=useState(false),[busy,lock]=useState(false)
  useEffect(()=>{
    let stopped=false,timer
    async function load(){
      try{
        const response=await fetch('/api/mes?quality=1&vin='+encodeURIComponent(vin))
        if(!response.ok)throw Error()
        const next=await response.json()
        if(!stopped){set(next);fail(false)}
      }catch{if(!stopped)fail(true)}
      if(!stopped)timer=setTimeout(load,1000)
    }
    load()
    return ()=>{stopped=true;clearTimeout(timer)}
  },[vin,busy])
  async function repair(e,item){
    e.preventDefault()
    const form=new FormData(e.currentTarget)
    const note=form.get('note'),confirmed=form.getAll('defect').map(Number)
    report('');lock(true)
    try{
      const response=await fetch('/api/mes',{method:'POST',headers:{'X-VSF':'1','Content-Type':'application/json'},
        body:JSON.stringify({action:'repair',version:data.version,station:item.station,vin:item.vin,round:item.round,note,confirmed})})
      if(!response.ok)throw Error((await response.json()).error)
      select(item.vin)
    }catch(e){report(e.message)}finally{lock(false)}
  }
  const rows=data.rows.filter(r=>(!ng||r.failures)&&r.vin.toLowerCase().includes(filter.trim().toLowerCase()))
  return <main className="mes quality">
    <h2>QMS · 품질 관리</h2>
    {(offline||error)&&<p className="bad" role="alert">{offline?'MES 연결 확인':error}</p>}
    <h3>재작업 공정 · {data.queue.length}대</h3>
    {!data.queue.length&&<p>재작업 공정에 있는 차량이 없습니다.</p>}
    {data.queue.map(item=><form className="lineControl" key={item.vin+'-'+item.round} onSubmit={e=>repair(e,item)}>
      <button type="button" onClick={()=>select(item.vin)}>{item.vin}</button>
      <strong>{item.name} · {item.waiting?'수리 대기':item.defects?'수리 완료 · 출고 게이트 이송 대기':'재검사 / 이송 대기'} · 수리 {item.round}회</strong>
        {item.waiting&&item.defects&&<fieldset className="defectList">
        <legend>수리 완료 항목 · 총 {item.defects.length}건</legend>
        {item.defects.map((d,i)=><label key={i}>
          <input type="checkbox" required name="defect" value={i}/>
          {d.name} · {{vision:'비전',barcode:'바코드',tightening:'체결'}[d.kind]} {d.step&&d.step+'번'} · {d.code}
        </label>)}
      </fieldset>}
      {item.waiting&&<><input name="note" placeholder="수리 내용" required maxLength={200}/>
        <button className="action" disabled={!item.available||offline||busy}>{item.defects?'전체 수리 완료 · SIGN OFF로 이송':'수리 등록 후 재검사'}</button></>}
    </form>)}
    {data.car&&data.car.id===vin&&<section>
      <h3>{vin} · {data.car.model} · {data.car.spec}</h3>
      <p>{data.car.done?'SIGN OFF '+time(data.car.done):data.car.removedAt?'초기화 '+time(data.car.removedAt):'생산 중'}
        {' · '}<a download={vin+'.json'} href={'data:application/json;charset=utf-8,'+encodeURIComponent(JSON.stringify(data.car,null,2))}>전체 이력 JSON 저장</a></p>
      {data.car.path.map((v,i)=><div key={i}>
        <h4>{v.name} · {time(v.at)} → {v.left==null?'진행 중':time(v.left)+' · '+((v.left-v.at)/1000).toFixed(2)+'초'}</h4>
        {v.blockedMs!=null&&<small>후속 대기 {(v.blockedMs/1000).toFixed(2)}초 · 정지 {(v.stoppedMs/1000).toFixed(2)}초</small>}
        {v.repairs?.map((r,j)=><p key={j}>{j+1}차 수리 · {time(r.at)} · {r.note}</p>)}
        {(v.attempts??v.results??[]).map((r,j)=><p key={j}>
          {time(r.at)} · {r.kind} · <b className={r.ok?'':'bad'}>{r.ok?'OK':'NG · '+(r.code||'미분류')}</b> · {measurement(r)}
        </p>)}
      </div>)}
    </section>}
    <h3>MES 차량 이력 · {rows.length}대</h3>
    <div className="lineControl"><input placeholder="VIN 검색" value={filter} onChange={e=>search(e.target.value)}/>
      <label><input type="checkbox" checked={ng} onChange={e=>onlyNG(e.target.checked)}/> NG 이력만</label></div>
    <div className="scroll"><table><thead><tr><th>VIN · 상세 보기</th><th>차종</th><th>위치</th><th>종합판정</th><th>NG 횟수</th><th>최근 불량 코드</th></tr></thead>
      <tbody>{rows.map(r=><tr key={r.vin}><td><button onClick={()=>select(r.vin)}>{r.vin}</button></td>
        <td>{r.model}</td><td>{r.removed?'초기화로 제거':r.done?'출고':r.station}</td><td>{r.verdict}</td><td>{r.failures}</td><td>{r.code||'–'}</td></tr>)}</tbody>
    </table></div>
  </main>
}
