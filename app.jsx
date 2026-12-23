import {Wire} from './Wire.jsx'
import {ScenarioPage} from './Scenario.jsx'
import {Equipment} from './Equipment.jsx'
import {Production} from './Production.jsx'
import {Quality} from './Quality.jsx'
import {FaultPage} from './FaultPage.jsx'
import {Scada} from './Scada.jsx'
import {MesPage} from './Mes.jsx'
import {Flow} from './Flow.jsx'
import React,{useState,useEffect} from 'react'
import {createRoot} from 'react-dom/client'

const local=location.protocol==='file:'
const pages={scada:'SCADA',flow:'Flow Editor',plc:'Virtual PLC',mes:'MES',production:'생산 실적',
  quality:'QMS',equipment:'설비 관리',wire:'통신 모니터',andon:'ANDON',scenario:'시나리오',faults:'Fault Simulator',alarms:'Alarm Manager'}

export function App(){
  const [page,navigate]=useState(local?'flow':'scada')
  const [studio,open]=useState(local)
  const [persistent,setPersistent]=useState(null)
  useEffect(()=>{
    if(local)return
    fetch('/api/runtime').then(r=>r.json()).then(data=>setPersistent(data.persistent)).catch(()=>{})
  },[])
  return <>
    <header><div><strong><i>///</i> VSF</strong><nav>{Object.entries(local?{flow:pages.flow}:pages).map(([id,label])=>
      <button key={id} aria-pressed={page===id} onClick={()=>{navigate(id);if(id==='flow'||id==='plc')open(true)}}>{label}</button>)}</nav>
    <span className="right">{local?'로컬 편집':persistent==null?'':persistent?'PostgreSQL':'메모리'}</span></div></header>
    {page==='scada'&&<Scada/>}
    {page==='scenario'&&<ScenarioPage/>}
    {page==='andon'&&<FaultPage andon/>}
    {(page==='faults'||page==='alarms')&&<FaultPage key={page} alarms={page==='alarms'}/> }
    {page==='mes'&&<MesPage/>}
    {page==='production'&&<Production/>}
    {page==='quality'&&<Quality/>}
    {page==='wire'&&<Wire/>}
    {page==='equipment'&&<Equipment/>}
    {studio&&<div hidden={page!=='flow'&&page!=='plc'}><Flow page={page} persistent={persistent}/></div>}
  </>
}
if(typeof document!=='undefined') createRoot(document.getElementById('root')).render(location.hash==='#scada'&&!local?<Scada/>:<App/>)
