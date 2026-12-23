import {oee} from './production.js'
import React,{useState,useEffect} from 'react'

const seconds=ms=>(ms/1000).toFixed(2)+'초'
const percent=(a,b)=>b?(a*100/b).toFixed(1)+'%':'—'
const duration=ms=>Math.floor(ms/60000)+'분 '+Math.floor(ms/1000%60)+'초'
const labels={running:'진행',paused:'투입 정지',planned:'계획',done:'완료',cancelled:'취소'}

export function Production(){
  const [data,set]=useState(null),[offline,fail]=useState(false)
  useEffect(()=>{
    let stopped=false,timer
    const controller=new AbortController()
    async function refresh(){
      try{
        const res=await fetch('/api/mes?production=1',{signal:controller.signal})
        if(!res.ok)throw Error()
        const value=await res.json()
        if(!stopped){set(value);fail(false)}
      }catch{if(!stopped)fail(true)}
      if(!stopped)timer=setTimeout(refresh,1000)
    }
    refresh()
    return ()=>{stopped=true;clearTimeout(timer);controller.abort()}
  },[])
  return <main className="production">
    <section><h1>생산 실적</h1>
      {offline?<b className="bad">연결 끊김 · 마지막 수신값</b>:data?<b className={data.running?'ok':''}>{data.running?'● RUN':'■ STOP'}</b>:<span>실적 수신 중</span>}
      {data&&<small>{new Date(data.now).toLocaleTimeString('ko-KR')} 기준 · MES 차량만 집계</small>}
    </section>
    {data&&<ProductionReport data={data}/>}
  </main>
}

export function ProductionReport({data:d}){
  const [ideal,change]=useState('')
  const s=d.session
  const k=oee(s,ideal===''?s.ideal:Number(ideal)*1000)
  const peak=Math.max(1,...d.buckets)
  const cards=[
    ['시간당 생산량',d.uph+' 대','최근 60분 SIGN OFF · UPH'],
    ['생산 달성률',percent(d.completed,d.target),d.completed+'대 출고 / 계획 '+d.target+'대'],
    ['라인 가동률',percent(d.run,d.elapsed),'RUN '+duration(d.run)+' / '+duration(d.elapsed)],
    ['차량 불량률',percent(d.ng,d.inspected),'NG '+d.ng+'대 / 검사 완료 '+d.inspected+'대']
  ]
  return <>
    <section><h2>설비종합효율 · OEE</h2>
      <label>이상 사이클(초) <input type="number" min="0.001" step="any" value={ideal}
        placeholder={s.ideal?String(s.ideal/1000):'목표 입력'} onChange={e=>change(e.target.value)}/></label>
      <small>첫 START 이후 시뮬레이션 시간 · RUN {seconds(s.run)} / 전체 {seconds(s.elapsed)} · 초회 양품 {s.good} / 출고 {s.count}대</small>
    </section>
    <div className="prodCards">{[['OEE',k.total],['가동률',k.availability],['성능률',k.performance],['초회 양품률',k.quality]].map(([label,value])=>
      <div key={label}>{label}<strong>{value==null?'—':percent(value,1)}</strong></div>)}</div>
    <p>기본 목표는 본선 최장 설정 시간입니다. 재시작과 초기화 시 집계를 다시 시작합니다. OEE 계산에는 성능률을 최대 100%까지 반영합니다.</p>
    {k.performance>1&&<p className="bad">성능률이 100%를 초과했습니다. 이상 사이클을 확인하세요.</p>}
    <section><h2>생산 현황</h2><small>실시간 기준 · 초기화 이후 작업지시</small></section>
    <div className="prodCards">{cards.map(([title,value,desc])=><div key={title}>
      {title}<strong>{value}</strong><small>{desc}</small>
    </div>)}</div>
    <div className="prodChart">
      <section><h2>출고 추이</h2><small>5분 단위 · 대</small>
        <strong>투입 {d.issued}대　재공 {d.wip}대　출고 {d.completed}대</strong>
      </section>
      <div className="prodBars">{d.buckets.map((count,i)=><div key={i} title={(12-i)*5+'분 전부터 5분간 '+count+'대'}>
        {count}<div style={{height:(count/peak*110+2)+'px'}}/>
        <small>{i===11?'최근 5분':'−'+(12-i)*5+'분'}</small>
      </div>)}</div>
    </div>
    <section><h2>작업지시별 실적</h2><small>시뮬레이션 초기화 이후 · 취소한 지시는 출고 수량만 목표에 반영</small></section>
    <div className="scroll"><table><thead><tr>{['작업지시','차종','상태','계획','재공','출고','달성률'].map(t=><th key={t}>{t}</th>)}</tr></thead>
      <tbody>{d.orders.map(o=><tr key={o.id}><td>{o.id.slice(0,8)}</td><td>{o.model}</td><td>{labels[o.status]}</td>
        <td>{o.target}</td><td>{o.wip}</td><td>{o.completed}</td>
        <td><progress value={o.completed} max={o.target}/> {percent(o.completed,o.target)}</td></tr>)}</tbody>
    </table>{!d.orders.length&&<p>MES에 생산계획을 등록하면 작업지시별 실적이 표시됩니다.</p>}</div>
    <section><h2>공정별 사이클 타임</h2><small>실측은 진입부터 이탈까지의 체류시간입니다. 대기와 정지가 포함됩니다.</small></section>
    <div className="scroll"><table><thead><tr>{['공정','설정 시간','통과 대수','평균 체류','최장 체류','평균 후속 대기','평균 정지','평균 순체류','분석'].map(t=><th key={t}>{t}</th>)}</tr></thead>
      <tbody>{d.cycles.map(r=><tr key={r.id}><td>{r.name}</td><td>{r.planned?seconds(r.planned):'PLC 제어'}</td><td>{r.count}</td>
        <td>{r.count?seconds(r.average):'—'}</td><td>{r.count?seconds(r.max):'—'}</td>
        <td>{r.sampled?seconds(r.blocked/r.sampled):'—'}</td>
        <td>{r.sampled?seconds(r.stopped/r.sampled):'—'}</td>
        <td>{r.sampled?seconds(r.active/r.sampled):'—'}</td>
        <td>{r.slowest&&<b className="bad">순체류 병목 후보 </b>}{r.bottleneck?<b className="bad">총체류 최장</b>:r.repair?'수리':r.terminal?'출고':''}</td></tr>)}</tbody></table></div>
    <p>후속 대기는 설비 작업과 최소 시간이 충족된 뒤 다음 공정이나 컨베이어에 자리가 없거나 진입할 수 없는 시간입니다. 순체류는 정지와 후속 대기를 뺀 값입니다. 세 항목은 측정 기록이 있는 통과 차량만 집계합니다.</p>
    <p>가동률은 서버 재시작 또는 초기화 후 첫 START부터 경과한 시간 중 RUN 비율입니다. 공정 정체 시간도 포함합니다.</p>
    <p>불량률은 종합검사에서 한 번이라도 NG가 기록된 차량을 수리 후에도 한 대로 계산합니다. 종합검사가 없는 배치는 출고된 검사 차량을 기준으로 합니다.</p>
  </>
}
