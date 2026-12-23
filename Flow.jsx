import {recipes,timerMs,cycleChange} from './recipes.js'
import {Deployment,useDeployment} from './Deployment.jsx'
import assembly20 from './examples/assembly-20.json'
import React,{useState,useEffect,useRef} from 'react'
import {address,signals,groups,validateFlow,exampleFlow,lineExample,reworkExample,stationProgram} from './flow-model.js'

import {W,H,blank,pick,key,toggle,history,startHistory,remove,cutout,connect,insert,bounds,area,shift,arrange,path} from './editor-model.js'
const local=location.protocol==='file:'
const empty={nodes:[],edges:[],version:0}
const tools={barcode:'바코드',tightening:'체결기',vision:'비전'}
const inputs={barcode:2,tightening:3,vision:4}
const locks=(n,defer)=>[0,5,6,...(defer?[7,8,9]:[]),...(n.devices||[]).map(d=>inputs[d.kind])]
const colors=['#1563c9','#007d70','#8850bf']
const bit=(image,bank,index)=>image.online&&index!==null?image[bank][index]:null
const tag=(bank,i)=>address(bank,i)+' '+(signals[bank][i]||'')
const ids=Array.from({length:64},(_,i)=>i)

function Mapping({bank,index,change}){
  return <label>{bank==='I'?'입력 · 센서':'출력 · 구동기'}
    <select value={index??''} onChange={e=>change(e.target.value===''?null:Number(e.target.value))}>
      <option value="">연결 안 됨</option>
      {ids.map(i=><option key={i} value={i}>{tag(bank,i)}</option>)}
    </select>
  </label>
}

function Signal({bank,index,image,write}){
  if(index===null)return null
  const value=bit(image,bank,index)
  const editable=bank==='I'&&index>=image.reserved&&!image.locked?.includes(index)
  return <div className="signal"><span>{tag(bank,index)}</span>
    <button className={value?'on':''} disabled={!image.online||!editable}
      onClick={()=>write(index,!value)}>{value===null?'—':value?'ON':'OFF'}</button></div>
}

export function Flow({page,persistent}){
  const [timeline,setTimeline]=useState(()=>startHistory(empty))
  const [saved,setSaved]=useState(empty), version=useRef(0)
  const [image,update]=useState({online:false})
  const [message,notify]=useState(''),[ready,enable]=useState(false)
  const [saving,saveBusy]=useState(false)
  const [failure,fail]=useState(null)
  const live=useDeployment(page==='flow'&&!local)
  const [line,setLine]=useState({stations:{}})
  const socket=useRef()
  function command(id,type,fields={}){
    if(socket.current?.readyState!==1)return notify('서버 연결 확인')
    socket.current.send(JSON.stringify({id,type,version:version.current,...fields}))
  }
  const doc=timeline.now,dirty=doc!==saved
  useEffect(()=>{
    async function load(){
      try{
        const data=local?JSON.parse(localStorage.getItem('vsf.flow')||'null')||empty:await (await fetch('/api/flow')).json()
        loadSaved(data)
        enable(true)
      }catch{notify('레이아웃 로드 실패 · 새로고침하세요.')}
    }
    load()
  },[])
  useEffect(()=>{
    if(page!=='plc'||local)return
    let closed=false,timer
    function open(){
      const ws=new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+'/ws/plc')
      socket.current=ws
      ws.onmessage=e=>{
        const data=JSON.parse(e.data)
        if(data.type==='line')setLine(data)
        else if(data.error)notify(data.error)
        else update(data)
      }
      ws.onclose=()=>{setLine({stations:{}});update({online:false});if(!closed)timer=setTimeout(open,1500)}
    }
    open()
    return ()=>{closed=true;clearTimeout(timer);socket.current?.close()}
  },[page])
  useEffect(()=>{
    if(!dirty)return
    const guard=e=>{e.preventDefault();e.returnValue=true}
    window.addEventListener('beforeunload',guard)
    return ()=>window.removeEventListener('beforeunload',guard)
  },[dirty])
  function write(index,value){
    if(socket.current?.readyState===1)socket.current.send(JSON.stringify({type:'write',index,value}))
  }
  async function save(){
    if(!dirty||saving||!ready)return
    if(live?.progress)return
    saveBusy(true)
    fail(null)
    notify('')
    let uncertain=false
    try{
      const payload={...validateFlow(doc),version:version.current}
      if(local){
        localStorage.setItem('vsf.flow',JSON.stringify(payload))
        loadSaved(payload,true)
      }else{
        uncertain=true
        const res=await fetch('/api/flow',{method:'PUT',headers:{'Content-Type':'application/json','X-VSF':'1'},body:JSON.stringify(payload)})
        const result=await res.json()
        uncertain=res.status>=500
        if(!res.ok)throw Error(result.error)
        loadSaved(result,true)
      }
      if(local||!payload.nodes.some(n=>n.program))notify('저장 완료')
    }catch(e){
      if(local)notify(e.message)
      else fail(uncertain?{title:'배포 결과 확인 필요',reason:'서버 응답을 확인하지 못했습니다. 새로고침 후 배포 버전을 확인하세요.'}:
        {title:'배포 실패',reason:e.message})
    }
    finally{saveBusy(false)}
  }
  const status=<b className={image.online?'ok':'bad'}>{local?'파일 미리보기':image.online?'● PLC RUN':'PLC 연결 대기'}</b>
  const [selectedCPU,inspect]=useState('')
  const options=saved.nodes.filter(n=>n.program)
  const active=options.find(n=>n.id===selectedCPU)
  const monitored=active?{...(line.version===version.current&&Object.hasOwn(line.stations,active.id)?line.stations[active.id]:{online:false}),reserved:0,locked:locks(active,line.stations[active.id]?.defer)}:image
  const setInput=active?(index,value)=>command(active.id,'input',{index,value}):write
  const watch=page==='plc'&&<main className="studio">
    <section><h1>Virtual PLC</h1>
      <select aria-label="PLC 선택" value={active?.id||''} onChange={e=>inspect(e.target.value)}>
        <option value="">공유 CPU 01</option>
        {options.map(n=><option key={n.id} value={n.id}>{n.group} · {n.name} · {n.id.slice(0,6)}</option>)}
      </select>
      {active?<b>{monitored.online?'PLC RUN':'연결 대기'}</b>:status}
      <span>{monitored.scans||0} 스캔 · 지연 {monitored.missed||0}회</span></section>
    {active&&<section className="operator">
      <b>{line.running?'라인 가동':'라인 정지'} · {monitored.car||'공차'}</b>
      {monitored.interlock&&<b className="bad">{monitored.interlock}</b>}
      {!saved.edges.some(e=>e.to===active.id)&&<button disabled={!line.running||!!monitored.interlock||!monitored.online||!!monitored.car||!monitored.enabled}
        onClick={()=>command(active.id,'feed')}>차량 1대 투입</button>}
      <button disabled={!monitored.online} onClick={()=>command(active.id,'enable',{value:!monitored.enabled})}>{monitored.enabled?'공정 정지':'공정 운전 허용'}</button>
      {(monitored.devices||[]).map(d=><DeviceResult key={d.kind} d={d} cpu={monitored} retry={()=>command(active.id,'retry',{kind:d.kind})}/>)}
      {!line.running&&<small>MES 탭에서 라인을 기동하세요.</small>}
    </section>}
    {line.version!=null&&line.version!==version.current&&<p className="bad">다른 화면에서 배포했습니다. 새로고침 후 조작하세요.</p>}
    {message&&<p role="status">{message}</p>}
    <p>입력은 클릭하여 전환합니다. 출력과 자동 운전 중인 공정 입력은 읽기 전용입니다.</p>
    <div className="bank">{['I','Q'].map(bank=><div key={bank}><h2>{bank==='I'?'입력 이미지':'출력 이미지'}</h2>
      {ids.map(index=><Signal key={index} index={index} bank={bank} image={monitored} write={setInput}/>)}</div>)}</div>
  </main>
  function loadSaved(data,keep=false){
    const graph=validateFlow(data)
    version.current=data.version
    setSaved(graph)
    setTimeline(h=>keep?{...h,now:graph}:startHistory(graph))
  }
  return <>{watch}<div hidden={page!=='flow'}><Editor version={version.current} {...{page,persistent,timeline,setTimeline,doc,dirty,saving,ready,save,message,notify,live,failure}}/></div></>
}

const initial={x:0,y:0,k:1}
const multi=e=>e.shiftKey||e.ctrlKey||e.metaKey
const port=(n,side)=>({x:n.x+(side==='out'?W:0),y:n.y+H/2})
function Editor({version,page,persistent,timeline,setTimeline,doc,dirty,saving,ready,save,message,notify,live,failure}){
  const board=useRef(),drag=useRef(),file=useRef(),search=useRef(),nameField=useRef()
  const [view,move]=useState(initial),[selection,select]=useState(blank)
  const [preview,show]=useState(null),[link,wire]=useState(null),[box,marquee]=useState(null)
  const [clipboard,copy]=useState(null),[menu,popup]=useState(null),[query,filter]=useState('')
  const [snap,grid]=useState(true),[hand,pan]=useState(false)
  const space=useRef(false),pasteCount=useRef(0)
  const editable=ready&&!saving&&!live?.progress
  const {nodes,edges}=preview||doc
  const map=new Map(nodes.map(n=>[n.id,n]))
  const chosen=nodes.filter(n=>selection.ids.includes(n.id))
  const wires=edges.filter(e=>selection.wires.includes(key(e)))
  const amount=chosen.length+wires.length
  const current=amount===1&&chosen[0]
  const edge=amount===1&&wires[0]
  const independent=nodes.filter(n=>n.program)
  const round=x=>Math.round(x/(snap?10:1))*(snap?10:1)
  function world(e){
    const r=board.current.getBoundingClientRect()
    return {x:(e.clientX-r.left-view.x)/view.k,y:(e.clientY-r.top-view.y)/view.k}
  }
  function cancel(){
    drag.current=null;wire(null);show(null);marquee(null);popup(null)
  }
  function commit(graph,next=selection){
    if(!editable)return
    cancel()
    try{
      validateFlow(graph)
      setTimeline(h=>history(h,graph))
      select(next)
      notify('')
    }catch(error){notify(error.message)}
  }
  function change(fields){
    commit({...doc,nodes:doc.nodes.map(n=>selection.ids.includes(n.id)?{...n,...fields}:n)})
  }
  function travel(action){
    if(!editable)return
    cancel();select(blank());notify('')
    setTimeline(h=>history(h,action))
  }
  function erase(sel=selection){
    if(sel.ids.length+sel.wires.length)commit(remove(doc,sel),blank())
  }
  function fit(list=nodes){
    if(!list.length)return move(initial)
    const {x,y,w,h}=bounds(list),c=board.current
    const k=Math.max(.1,Math.min(1,(c.clientWidth-54)/w,(c.clientHeight-70)/h))
    move({k,x:(c.clientWidth-w*k)/2-x*k,y:(c.clientHeight-h*k)/2-y*k})
  }
  function zoom(factor,x=board.current.clientWidth/2,y=board.current.clientHeight/2){
    const k=Math.min(2.5,Math.max(.1,view.k*factor))
    move({k,x:x-(x-view.x)*k/view.k,y:y-(y-view.y)*k/view.k})
  }
  function paste(part=clipboard,point,split){
    if(!part?.nodes.length||!editable)return
    try{
      const b=bounds(part.nodes)
      const delta=40*(++pasteCount.current)
      const origin=point||{x:b.x+delta,y:b.y+delta}
      const result=insert(doc,part,{x:round(origin.x),y:round(origin.y)},split)
      commit(result.graph,result.selection)
      const first=result.graph.nodes.at(-part.nodes.length)
      if(first.x*view.k+view.x<0||first.x*view.k+view.x+W*view.k>board.current.clientWidth||
        first.y*view.k+view.y<0||first.y*view.k+view.y+H*view.k>board.current.clientHeight)
        fit(result.graph.nodes.slice(-part.nodes.length))
    }catch(e){notify(e.message)}
  }
  function add(group,point,split){
    let x=round((40-view.x)/view.k),y=round((45-view.y)/view.k+groups.indexOf(group)*150)
    while(nodes.some(n=>Math.abs(n.x-x)<W&&Math.abs(n.y-y)<H))x+=240
    const n={id:'new',name:'설비 '+(nodes.length+1),group,x:0,y:0,input:null,output:null}
    if(split&&map.get(split.from)?.program)Object.assign(n,{input:0,output:4,program:{format:'st',source:stationProgram}})
    paste({nodes:[n],edges:[]},point||{x,y},split)
    pasteCount.current=0
  }
  function duplicate(cut=false,now=false){
    if(!chosen.length)return
    const part=cutout(doc,selection.ids)
    pasteCount.current=0
    copy(part);popup(null)
    if(cut)erase()
    else if(now)paste(part)
    else notify(chosen.length+'개 복사됨')
  }
  function download(){
    const data=chosen.length?cutout(doc,selection.ids):doc
    const a=document.createElement('a')
    a.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}))
    a.download='vsf-flow.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)
  }
  function startWire(n,side,replacing){
    cancel()
    wire({id:n.id,side,replacing,point:port(n,side)})
  }
  function finishWire(id){
    const [from,to]=link.side==='out'?[link.id,id]:[id,link.id]
    cancel()
    try{commit(connect(doc,from,to,link.replacing),{ids:[],wires:[key({from,to})]})}
    catch(e){notify(e.message)}
  }
  function begin(e,n,side){
    if(saving||e.button>1)return
    popup(null)
    const pt=world(e)
    const base={pt,cx:e.clientX,cy:e.clientY,view,pointer:e.pointerId}
    if(space.current||e.button===1||(!n&&(hand||e.altKey))){
      drag.current={...base,type:'pan'}
    }else if(link&&n){
      finishWire(n.id);return
    }else if(side&&editable){
      startWire(n,side)
      drag.current={...base,type:'wire'}
    }else if(n){
      if(multi(e)){select(toggle(selection,'ids',n.id,true));return}
      const sel=selection.ids.includes(n.id)?selection:pick(n.id)
      select(sel)
      drag.current={...base,type:'move',ids:sel.ids}
    }else{
      if(link){cancel();return}
      if(!multi(e))select(blank())
      drag.current={...base,type:'box',prev:multi(e)?selection:blank()}
    }
    board.current.setPointerCapture(e.pointerId)
  }
  function motion(e){
    const d=drag.current
    if(!d&&!link)return
    const pt=world(e)
    if(link && (!d||d.type==='wire'))wire({...link,point:pt})
    if(!d||e.pointerId!==d.pointer)return
    const dx=e.clientX-d.cx,dy=e.clientY-d.cy
    if(!d.moved&&Math.hypot(dx,dy)<4)return
    d.moved=true
    if(d.type==='pan')move({...d.view,x:d.view.x+dx,y:d.view.y+dy})
    if(d.type==='move'){
      const a=doc.nodes.find(n=>n.id===d.ids[0])
      d.graph=shift(doc,d.ids,round(a.x+dx/view.k)-a.x,round(a.y+dy/view.k)-a.y)
      show(d.graph)
    }
    if(d.type==='box'){
      marquee({x:Math.min(d.pt.x,pt.x),y:Math.min(d.pt.y,pt.y),w:Math.abs(d.pt.x-pt.x),h:Math.abs(d.pt.y-pt.y)})
      select({...d.prev,ids:[...new Set([...d.prev.ids,...area(nodes,d.pt,pt)])]})
    }
  }
  function end(e){
    const d=drag.current
    if(!d||e.pointerId!==d.pointer)return
    drag.current=null;marquee(null);show(null)
    if(d.graph)commit(d.graph)
    if(d.type==='wire'&&link&&(d.moved||Math.hypot(e.clientX-d.cx,e.clientY-d.cy)>=4)){
      const target=document.elementFromPoint(e.clientX,e.clientY)?.closest('[data-node]')
      if(target)finishWire(target.dataset.node)
      else cancel()
    }
  }
  function context(e,n,w){
    e.preventDefault();e.stopPropagation()
    if(!editable)return
    cancel()
    if(n&&!selection.ids.includes(n.id))select(pick(n.id))
    if(w&&!selection.wires.includes(key(w)))select(toggle(blank(),'wires',key(w),false))
    if(!n&&!w)select(blank())
    popup({x:Math.min(e.clientX,window.innerWidth-184),y:Math.max(0,Math.min(e.clientY,window.innerHeight-300)),point:world(e)})
  }
  useEffect(()=>{cancel();space.current=false},[page])
  useEffect(()=>{
    if(page!=='flow')return
    function keydown(e){
      if(e.isComposing)return
      if(e.key==='Escape'){cancel();select(blank());return}
      if(e.target.closest?.('input,select,textarea,[contenteditable=true]'))return
      const k=e.key.toLowerCase(),cmd=e.ctrlKey||e.metaKey
      if(e.code==='Space'&&!e.target.closest?.('button')){e.preventDefault();space.current=true;return}
      if(!editable||drag.current)return
      const keys={a:()=>select({ids:nodes.map(n=>n.id),wires:[]}),z:()=>travel(e.shiftKey?'redo':'undo'),
        y:()=>travel('redo'),c:()=>duplicate(),x:()=>duplicate(true),v:()=>paste(),d:()=>duplicate(false,true),
        s:save,f:()=>search.current?.focus()}
      if(cmd&&Object.hasOwn(keys,k)){e.preventDefault();keys[k]();return}
      if(k==='delete'||k==='backspace'){e.preventDefault();erase()}
      if(k==='f2')nameField.current?.select()
      const dir={arrowleft:[-1,0],arrowright:[1,0],arrowup:[0,-1],arrowdown:[0,1]}[k]
      if(dir&&chosen.length){e.preventDefault();const step=e.shiftKey?10:1;commit(shift(doc,selection.ids,dir[0]*step,dir[1]*step))}
    }
    const release=()=>{space.current=false}
    window.addEventListener('keydown',keydown)
    window.addEventListener('keyup',release)
    window.addEventListener('blur',release)
    return ()=>{window.removeEventListener('keydown',keydown);window.removeEventListener('keyup',release);window.removeEventListener('blur',release)}
  })
  const list=nodes.filter(n=>[n.name,n.factory||'의장 공장',n.lineName||'1라인',n.group,n.id,n.input===null?'':tag('I',n.input),n.output===null?'':tag('Q',n.output)]
    .join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  const label=e=>(e.rework?'NG · ':'')+map.get(e.from).name+' → '+map.get(e.to).name
  const deleteButton=<button className="danger" disabled={!editable||!amount} onClick={()=>erase()} title="Delete / Backspace">삭제{amount?' '+amount:''}</button>
  return <main className="studio designer" onPointerDownCapture={e=>{
    if(nameField.current===document.activeElement&&e.target!==nameField.current)nameField.current?.blur()
    if(menu&&!e.target.closest('.flowMenu'))popup(null)
  }}>
    <section><h1>Flow Editor</h1><b>독립 PLC {independent.length}개</b>
      <span>편집 기준 v{version}</span>
      <small role="status">{message||(dirty?'저장되지 않은 변경':'')} · {local?'브라우저':persistent?'PostgreSQL':'메모리'}</small>
      <button className="action" disabled={!dirty||!editable} onClick={save}>{saving||live?.progress?(local?'저장 중…':'배포 중…'):independent.length&&!local?'저장 및 배포':'배치 저장'}</button>
    </section>
    {!local&&<Deployment {...{live,version,ready,saving,dirty}} error={failure}/>}
    <div className="workspace">
      <div className="panel palette"><h3>설비 팔레트</h3>
        <input type="search" ref={search} value={query} placeholder="이름 · 태그 검색" onChange={e=>filter(e.target.value)}/>
        {groups.map((group,i)=><div key={group}>
          <button style={{borderLeft:'4px solid '+colors[i]}} disabled={!editable}
            draggable={editable} onDragStart={e=>e.dataTransfer.setData('text/plain',group)}
            onClick={()=>add(group)}>{group}<span className="right">＋</span></button>
          {list.filter(n=>n.group===group).map(n=><button key={n.id} className="listing" aria-current={selection.ids.includes(n.id)}
            onClick={()=>{cancel();select(pick(n.id));fit([n])}}>{n.name}</button>)}
        </div>)}
        {<p>그룹을 끌어 설비를 추가합니다. 연결선 위에 놓으면 두 설비 사이에 삽입합니다.</p>}
        {!local&&[
          ['자동차 의장 20공정',()=>assembly20],
          ['독립 PLC 3공정 예제',()=>lineExample()],
          ['바코드 → 체결 → 비전',()=>lineExample(true)],
          ['컨베이어 + FIFO 예제',()=>{
            const part=lineExample(true)
            part.edges[0].transport={type:'conveyor',capacity:3,length:10,speed:0.5}
            part.edges[1].transport={type:'buffer',capacity:3}
            return part
          }],
          ['체결 NG 재작업 예제',reworkExample]
        ].map(([title,create])=><button key={title} disabled={!editable} onClick={()=>{
          const part=create()
          if(!nodes.length){
            const result=insert(doc,part,{x:30,y:30})
            commit(result.graph,result.selection);fit(result.graph.nodes)
          }else paste(part,{x:bounds(nodes).x,y:bounds(nodes).y+bounds(nodes).h+80})
        }}>＋ {title}</button>)}
        <button disabled={!nodes.length} onClick={download}>{chosen.length?'선택 내보내기':'전체 내보내기'}</button>
        {<button disabled={!editable} onClick={()=>file.current.click()}>JSON 가져오기</button>}
        <input ref={file} type="file" hidden accept=".json" onChange={async e=>{
          const f=e.target.files[0];e.target.value=''
          if(!f)return
          try{
            if(f.size>16000000)throw Error('파일이 너무 큽니다.')
            const part=validateFlow(JSON.parse(await f.text()))
            paste(part,{x:(40-view.x)/view.k,y:(40-view.y)/view.k})
          }catch(error){notify(error.message)}
        }}/>
      </div>
      <div className="drawing">
        <div className="flowBar">
          <button aria-pressed={!hand} onClick={()=>pan(false)}>선택</button>
          <button aria-pressed={hand} onClick={()=>pan(true)}>이동</button>
          {<>
            <button title="실행 취소 (⌘/Ctrl Z)" disabled={!editable||!timeline.past.length} onClick={()=>travel('undo')}>↶ 취소</button>
            <button title="다시 실행 (⌘/Ctrl Shift Z)" disabled={!editable||!timeline.future.length} onClick={()=>travel('redo')}>↷ 다시</button>
            <button disabled={!editable||!chosen.length} onClick={()=>duplicate(false,true)}>복제</button>
            {deleteButton}
            <button title="10 단위 격자 맞춤" aria-pressed={snap} onClick={()=>grid(!snap)}>격자</button>
          </>}
        </div>
        <div className={'board '+(hand?'pan ':'')+(link?'wiring':'')} ref={board}
          style={{backgroundPosition:view.x+'px '+view.y+'px',backgroundSize:20*view.k+'px '+20*view.k+'px'}}
          onPointerDown={e=>{if(!e.target.closest('button,.tools'))begin(e,null)}}
          onPointerMove={motion} onPointerUp={end} onPointerCancel={cancel}
          onLostPointerCapture={e=>{if(e.target===board.current&&drag.current?.pointer===e.pointerId)cancel()}}
          onContextMenu={e=>context(e)}
          onWheel={e=>{if(!drag.current){const r=board.current.getBoundingClientRect();zoom(e.deltaY>0?.9:1.1,e.clientX-r.left,e.clientY-r.top)}}}
          onDragOver={e=>e.preventDefault()} onDrop={e=>{
            e.preventDefault()
            const group=e.dataTransfer.getData('text/plain'),pt=world(e)
            const target=e.target.closest('[data-edge]')?.dataset.edge
            if(groups.includes(group)&&editable)add(group,{x:pt.x-W/2,y:pt.y-H/2},edges.find(w=>key(w)===target))
          }}>
          {!nodes.length&&<div className="blank"><div>첫 설비를 캔버스에 추가하세요
            {<button disabled={!editable} onClick={()=>{
              const graph=exampleFlow();commit(graph,pick('demo-0'));fit(graph.nodes)
            }}>3공정 예제 불러오기</button>}</div></div>}
          <div className="world" style={{transform:'translate('+view.x+'px,'+view.y+'px) scale('+view.k+')'}}>
            <svg width="1" height="1" style={{overflow:'visible',position:'absolute'}}>
              <defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 0 L10 5 L0 10Z" fill="#6481ab"/></marker></defs>
              {edges.map(e=>{
                const a=map.get(e.from),b=map.get(e.to),active=selection.wires.includes(key(e))
                const d=path(port(a,'out'),{x:b.x-9,y:b.y+H/2})
                return <g key={key(e)} data-edge={key(e)} className={'wire '+(active?'active':'')}
                  onContextMenu={ev=>context(ev,null,e)}
                  onPointerDown={ev=>{
                    if(space.current||ev.button!==0)return
                    ev.stopPropagation();cancel();select(toggle(selection,'wires',key(e),multi(ev)))
                  }}>
                  <title>{label(e)+(e.transport?' · '+(e.transport.type==='buffer'?'버퍼':'컨베이어')+' '+e.transport.capacity+'대':'')}</title>
                  <path d={d} fill="none" stroke="transparent" strokeWidth={16/view.k} pointerEvents="stroke"/>
                  <path d={d} fill="none" pointerEvents="none" stroke={active?'#245bea':e.rework?'#dc473b':e.transport?.type==='buffer'?'#9256c2':e.transport?'#008776':'#8c9eb7'} strokeDasharray={e.transport?'8 3':undefined}
                    strokeWidth={active?4:2.5} markerEnd="url(#arrow)"/>
                </g>
              })}
              {link&&map.has(link.id)&&<path d={link.side==='out'?path(port(map.get(link.id),'out'),link.point):path(link.point,port(map.get(link.id),'in'))}
                pointerEvents="none" fill="none" stroke="#245bea" strokeDasharray="6 4" strokeWidth="2.5"/>}
              {box&&<rect pointerEvents="none" x={box.x} y={box.y} width={box.w} height={box.h} fill="#286bf221" stroke="#286bf2"/>}
            </svg>
            {nodes.map(n=><div key={n.id} data-node={n.id} className={'entity '+(selection.ids.includes(n.id)?'chosen ':'')+(link?.id===n.id?'linking':'')}
              style={{left:n.x,top:n.y,'--accent':colors[groups.indexOf(n.group)]}}
              onContextMenu={e=>context(e,n)} onDoubleClick={()=>nameField.current?.select()}
              onPointerDown={e=>{e.stopPropagation();begin(e,n)}}>
              <small>{n.group}{n.vendor?' · '+n.vendor.kind.toUpperCase():''}{n.devices?.length?' · '+n.devices.map(d=>tools[d.kind]).join('/') : ''}{n.program?' · '+n.program.format.toUpperCase():''}</small><h3>{n.name}</h3>
              <div>{[['I',n.input],['Q',n.output]].map(([bank,i])=>
                <b key={bank}>{i===null?bank+' 미연결':address(bank,i)}</b>)}</div>
              {['in','out'].map(side=><button key={side} className={'port '+side} title={side==='in'?'입력 연결':'출력 연결'}
                onPointerDown={e=>{e.stopPropagation();begin(e,n,side)}}
                onClick={e=>{if(e.detail===0){if(link)finishWire(n.id);else startWire(n,side)}}}/>)}
            </div>)}
          </div>
          <div className="tools"><button onClick={()=>zoom(.8)}>−</button><button onClick={()=>fit()}>전체 보기 · {Math.round(view.k*100)}%</button><button onClick={()=>zoom(1.25)}>＋</button></div>
          {link&&<b className="hint">다른 설비에 연결 · Esc 취소</b>}
        </div>
        <div className="flowFoot"><strong>설비 {nodes.length}　연결 {edges.length}</strong><span>{amount?amount+'개 선택 · Delete 삭제':'드래그로 영역 선택 · Space + 드래그로 이동'}</span></div>
      </div>
      <div className="panel properties"><h3>{edge?'연결선':amount>1?'다중 선택':'설비 설정'}</h3>
          {current&&<>
            <label>설비명<input ref={nameField} maxLength={48} key={current.id+':'+current.name} defaultValue={current.name}
              onKeyDown={e=>{if(e.key==='Enter')e.target.blur();if(e.key==='Escape'){e.target.value=current.name;e.target.blur()}}}
              onBlur={e=>{const name=e.target.value.trim();if(name&&name!==current.name)change({name});else e.target.value=current.name}}/></label>
            {!current.program&&<Mapping bank="I" index={current.input} change={input=>change({input})}/>}
            <Mapping bank="Q" index={current.output} change={output=>change({output})}/>
            {current.program&&!edges.some(e=>e.from===current.id)&&<p>최종 공정 · PLC 승인 후 MES에서 VIN별 SIGN OFF가 필요합니다.</p>}
            {current.program&&<label><input type="checkbox" disabled={!editable} checked={!!current.qualityGate}
              onChange={()=>change({qualityGate:!current.qualityGate})}/> 종합품질검사 · 누적 NG를 Repair로 분기</label>}
            {current.program&&<Vendor current={current} nodes={nodes} change={change} disabled={!editable}/>}
            {current.program&&<StationConfig key={current.id} {...{current,nodes,change}} disabled={!editable}/>}
            {current.program&&<DeviceConfig items={current.devices||[]} change={change} disabled={!editable}/>}
            {current.program&&<Program key={current.id} program={current.program} change={change} notify={notify} disabled={!editable}/>}
            <button disabled={!editable} onClick={()=>startWire(current,'out')}>＋ 다른 설비에 연결</button>
          </>}
          {chosen.length>0&&!local&&<button disabled={!editable} onClick={()=>change(chosen.every(n=>n.program)?
            {program:undefined,vendor:undefined,permitFrom:undefined,minCycleMs:undefined,qualityGate:undefined,devices:undefined,input:null,output:null}:{program:{format:'st',source:stationProgram},input:0,output:4})}>
            {chosen.every(n=>n.program)?'공유 PLC로 전환':'독립 PLC 생성 (기본 ST)'}</button>}
          {chosen.length>0&&[['factory','공장','의장 공장'],['lineName','라인','1라인']].map(([key,label,base])=>{
            const value=chosen[0][key]||base
            const common=chosen.every(n=>(n[key]||base)===value)
            return <label key={key+selection.ids.join(',')+value}>{label}
              <input maxLength={48} placeholder="여러 값 · 일괄 변경" defaultValue={common?value:''}
                onKeyDown={e=>{if(e.key==='Enter')e.target.blur()}}
                onBlur={e=>{const v=e.target.value.trim();if(v&&(!common||v!==value))change({[key]:v});else e.target.value=common?value:''}}/>
            </label>
          })}
          {chosen.length>0&&<label>그룹<select value={chosen.every(n=>n.group===chosen[0].group)?chosen[0].group:''}
            onChange={e=>change({group:e.target.value})}><option disabled value="">여러 그룹</option>{groups.map(g=><option key={g}>{g}</option>)}</select></label>}
          {chosen.length>1&&<>
            <button onClick={()=>commit(arrange(doc,selection.ids,'x'))}>가로 정렬 · 균등 간격</button>
            <button onClick={()=>commit(arrange(doc,selection.ids,'y'))}>세로 정렬 · 균등 간격</button>
          </>}
          {edge&&<>
            <p>{label(edge)}</p>
            {map.get(edge.from).program&&<label><input type="checkbox" disabled={!editable} checked={!!edge.rework}
              onChange={()=>commit({...doc,edges:edges.map(e=>e===edge?{...e,rework:!e.rework}:e)})}/> NG 전용 · 재작업 공정으로 이송</label>}
            {map.get(edge.from).program?<TransportSettings key={key(edge)} edge={edge} disabled={!editable}
              apply={transport=>commit({...doc,edges:edges.map(e=>e===edge?{...e,transport}:e)})}/>:
              <p>컨베이어와 버퍼는 독립 PLC 공정 사이에 설정할 수 있습니다.</p>}
            <button onClick={()=>startWire(map.get(edge.to),'in',key(edge))}>출발 설비 변경</button>
            <button onClick={()=>startWire(map.get(edge.from),'out',key(edge))}>도착 설비 변경</button>
          </>}
          {amount>0&&deleteButton}
          {current&&edges.filter(e=>[e.from,e.to].includes(current.id)).map(e=><button key={key(e)} onClick={()=>select(toggle(blank(),'wires',key(e),false))}>{label(e)}</button>)}
          {!amount&&<><p>설비 양쪽의 점을 끌어 다른 설비에 놓으세요. 연결선을 선택하면 양 끝을 변경하거나 삭제할 수 있습니다.</p>
            <h3>단축키</h3><p>Shift + 클릭　다중 선택<br/>방향키　미세 이동<br/>Delete　선택 삭제<br/>Esc　취소</p>
            <p>⌘ / Ctrl + A　전체 선택<br/>⌘ / Ctrl + C / V　복사 / 붙여넣기<br/>⌘ / Ctrl + D　복제<br/>⌘ / Ctrl + Z　실행 취소<br/>⌘ / Ctrl + Shift + Z　다시 실행<br/>⌘ / Ctrl + S　배치 저장</p></>}
      </div>
    </div>
    {menu&&editable&&<div className="flowMenu" style={{left:menu.x,top:menu.y}} onContextMenu={e=>e.preventDefault()}>
      {current&&<button onClick={()=>startWire(current,'out')}>연결 시작</button>}
      {chosen.length>0&&<>
        <button onClick={()=>duplicate()}>복사</button><button onClick={()=>duplicate(true)}>잘라내기</button>
        <button onClick={()=>duplicate(false,true)}>복제</button>
      </>}
      <button disabled={!clipboard} onClick={()=>paste(clipboard,menu.point)}>여기에 붙여넣기</button>
      {amount?deleteButton:groups.map(g=><button key={g} onClick={()=>add(g,menu.point)}>{g} 설비 추가</button>)}
    </div>}
  </main>
}


function Program({program,change,notify,disabled}){
  const [draft,edit]=useState(program.source)
  useEffect(()=>edit(program.source),[program.source])
  return <div className="program">
    <p>독립 PLC · {program.format==='st'?'ST':'PLCopen XML'}<br/>I0 차량 · I5 후공정 준비 · I6 운전 허용<br/>선택한 출력이 이송 승인입니다.</p>
    <textarea disabled={disabled} aria-label="PLC 프로그램" spellCheck={false} value={draft} maxLength={65536} onChange={e=>{
        const source=e.target.value
        edit(source)
        if(source.trim())change({program:{...program,source}})
      }}
      onBlur={()=>edit(program.source)}/>
    <label>ST / LD 불러오기<input disabled={disabled} type="file" accept=".st,.xml" onChange={async e=>{
      const file=e.target.files[0];e.target.value=''
      if(!file)return
      try{
        const source=await file.text()
        if(!source.trim()||source.length>65536)throw Error('프로그램 크기 확인')
        change({minCycleMs:undefined,program:{source,format:file.name.toLowerCase().endsWith('.st')?'st':'xml'}})
      }catch(error){notify(error.message)}
    }}/></label>
    <button disabled={disabled} onClick={()=>change({minCycleMs:undefined,program:{format:'st',source:stationProgram},output:4})}>기본 ST 복원</button>
  </div>
}


function Setting({title,value,min=1,max,step=1,onValue}){
  return <label>{title}<input key={value} type="number" min={min} max={max} step={step} defaultValue={value}
    onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur()}}
    onBlur={e=>{
      const field=e.currentTarget
      if(!field.value||!field.validity.valid){field.value=String(value);return}
      if(field.valueAsNumber!==value)onValue(field.valueAsNumber)
    }}/></label>
}

function Vendor({current,nodes,change,disabled}){
  const v=current.vendor
  function select(kind){
    if(!kind)return change({vendor:undefined})
    const ports=new Set(nodes.flatMap(n=>[n.vendor?.port,...(n.devices||[]).map(d=>d.port)]))
    let port={mc:5000,s7:1102,cip:44818,modbus:15020}[kind]
    while(ports.has(port))port++
    change({vendor:{kind,host:'127.0.0.1',port,base:{mc:100,s7:1,cip:'',modbus:10000}[kind]}})
  }
  function field(name,title){
    return <label>{title}<input key={current.id+name+v[name]} defaultValue={v[name]}
      onBlur={e=>{
        const raw=e.target.value.trim()
        const value=typeof v[name]==='number'?Number(raw):raw
        e.target.value=v[name]
        if(v[name]!==value)change({vendor:{...v,[name]:value}})
      }}/></label>
  }
  return <fieldset className="attachments" disabled={disabled}><legend>제조사 통신</legend>
    <select aria-label="PLC 프로토콜" value={v?.kind||''} onChange={e=>select(e.target.value)}>
      <option value="">기본 통신만</option><option value="modbus">Modbus TCP · Rust</option><option value="mc">Mitsubishi MC 3E</option>
      <option value="s7">Siemens S7</option><option value="cip">Rockwell EtherNet/IP</option>
    </select>
    {v&&<>{field('host','로컬 IP (127.x.x.x)')}{field('port','TCP 포트')}
      {field('base',{mc:'D 시작 번호',s7:'DB 번호',cip:'태그 접두어',modbus:'Modbus 기준 주소'}[v.kind])}
      <small>{v.kind==='modbus'?'FC03 '+(v.base+16):v.kind==='mc'?'D'+v.base:v.kind==='s7'?'DB'+v.base+'.DBW0':v.base+'Word3'} = Word3 · {v.kind==='modbus'?'코일 '+(v.base+16):'M0'} = I16</small></>}
  </fieldset>
}

function StationConfig({current,nodes,change,disabled}){
  const ms=timerMs(current.program)
  return <fieldset className="attachments" disabled={disabled}><legend>사이클 타임 · 인터록</legend>
    <Setting title={ms!=null?'PLC 작업시간 (초)':'최소 작업시간 (초)'} value={(ms??current.minCycleMs??0)/1000}
      min={0} max={3600} step={0.001} onValue={seconds=>change(cycleChange(current,Math.round(seconds*1000)))}/>
    <small>{ms!=null?'ST Work 타이머에 반영됩니다.':'PLC 이송 승인과 최소 시간이 모두 필요합니다.'}</small>
    <label>운전 허가 연동 PLC<select value={current.permitFrom||''} onChange={e=>change({permitFrom:e.target.value||undefined})}>
      <option value="">독립 운전</option>
      {nodes.filter(n=>n.program&&n!==current).map(n=><option key={n.id} value={n.id}>{n.name}</option>)}
    </select></label>
    <small>선택한 공정이 고장 또는 운전 차단 상태면 이 공정도 정지합니다.</small>
  </fieldset>
}

function Override({kind,recipe,update}){
  if(kind==='barcode')return null
  const tool=kind==='tightening'
  const set=patch=>update({recipe:{...recipe,...patch}})
  return <>
    <label><input type="checkbox" checked={!!recipe} onChange={e=>update({recipe:e.target.checked?
      (tool?{count:4,torque:25}:{vision:'GENERAL',threshold:90}):undefined})}/>장비별 레시피 사용</label>
    {!recipe?<small>MES 차종 레시피 적용</small>:tool?<><Setting title="목표 토크 (Nm)" min={10} max={900} value={recipe.torque} onValue={torque=>set({torque})}/>
      <Setting title="체결 수량" max={9999} value={recipe.count} onValue={count=>set({count})}/></>:<>
      <label>검사 모드<select value={recipe.vision} onChange={e=>set({vision:e.target.value})}>
        {recipes.map(r=><option key={r.vision} value={r.vision}>{r.inspection}</option>)}</select></label>
      <Setting title="최소 합격 점수" min={61} max={100} value={recipe.threshold} onValue={threshold=>set({threshold})}/>
    </>}
  </>
}

function DeviceConfig({items,change,disabled}){
  return <fieldset className="attachments" disabled={disabled}><legend>독립 설비 · TCP</legend>
    {Object.entries(tools).map(([kind,name])=>{
      const d=items.find(v=>v.kind===kind)
      const update=patch=>change({devices:items.map(v=>v===d?{...d,...patch}:v)})
      return <div key={kind}><label><input type="checkbox" checked={!!d}
        onChange={()=>change({devices:d?items.filter(v=>v!==d):[...items,{kind,port:0,trigger:'auto'}]})}/>
        {name} · I{inputs[kind]}</label>
        {d&&<><select aria-label={name+' 작동 조건'} value={d.trigger} onChange={e=>update({trigger:e.target.value})}>
          <option value="auto">차량 감지 시 작동</option><option value="plc">PLC Q{inputs[kind]-1} 작동</option>
          {kind!=='tightening'&&<option value="remote-plc">PLC 허가 후 외부 TCP 트리거</option>}
          {kind!=='tightening'&&<option value="remote">외부 TCP 트리거</option>}</select>
          <label>포트 · 0 자동<input type="number" key={d.port} min="0" max="65535" defaultValue={d.port}
            onBlur={e=>{const port=Number(e.target.value);e.target.value=d.port;if(port!==d.port)update({port})}}/></label><Override kind={kind} recipe={d.recipe} update={update}/></>}
      </div>
    })}
    <small>종합검사 본선은 판정 완료 후 이송합니다. 완료 입력은 바코드 I7, 체결 I8, 비전 I9입니다.</small>
  </fieldset>
}

function DeviceResult({d,cpu,retry}){
  const r=d.result
  return <div className="deviceResult">
    <b>{tools[d.kind]} · {d.online?'연결':'오프라인'}</b>
    <small>127.0.0.1:{d.port} · PID {d.pid}</small>
    {d.error&&<span className="bad">{d.error}</span>}
    {d.waiting&&d.online?'처리 중':r&&<div className={r.ok?'ok':'bad'}>{r.vin} · {r.ok?'OK':'NG'}
      {r.torque!=null&&<div>{r.step}/{r.count}회 · 목표 {r.target} Nm<br/>{r.torque} Nm · {r.angle}°</div>}
      {r.score!=null&&<div>점수 {r.score}</div>}</div>}
    {(!d.online||!cpu.defer&&cpu.car&&r?.vin===cpu.car&&!r.ok)&&<button onClick={retry}>{d.online?'재검사':'설비 재시작'}</button>}
  </div>
}


function TransportSettings({edge,disabled,apply}){
  const t=edge.transport
  function field(key,label){
    return <label>{label}<input key={key+'-'+t[key]} type="number" min={key==='capacity'?1:0.001}
      max={key==='capacity'?100:100000} step={key==='capacity'?1:'any'} defaultValue={t[key]}
      onKeyDown={e=>{if(e.key==='Enter')e.target.blur()}}
      onBlur={e=>{
        const v=Number(e.target.value)
        e.target.value=t[key]
        if(v!==t[key])apply({...t,[key]:v})
      }}/></label>
  }
  return <fieldset className="attachments" disabled={disabled}>
    <legend>공정 간 이송</legend>
    <label>이송 방식<select value={t?.type||'instant'} onChange={e=>{
      const type=e.target.value
      apply(type==='instant'?null:{type,capacity:t?.capacity||3,...(type==='conveyor'?{length:10,speed:0.5}:{})})
    }}>
      <option value="instant">즉시 이송</option><option value="conveyor">컨베이어</option><option value="buffer">FIFO 버퍼</option>
    </select></label>
    {t&&field('capacity','최대 적재량 (대)')}
    {t?.type==='conveyor'&&<>
      {field('length','길이 (m)')}{field('speed','속도 (m/s)')}
      <label><input type="checkbox" checked={!!t.plc} onChange={e=>apply({...t,plc:e.target.checked})}/>출발 PLC 구동</label>
      {t.plc&&<small>프로그램에 Q16 운전, Q17 저속, Q18 고속을 연결하세요. I10~14는 구간 센서입니다.</small>}
      <p>기본 이동 시간 <strong>{Number((t.length/t.speed).toFixed(3))}초</strong></p>
    </>}
    {t&&<small>배포 후 MES에서 구간 운전 상태를 제어합니다.</small>}
  </fieldset>
}
