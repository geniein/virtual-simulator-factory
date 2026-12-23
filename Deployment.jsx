import React,{useEffect,useState} from 'react'

export function useDeployment(enabled){
  const [live,set]=useState(null)
  useEffect(()=>{
    if(!enabled){set(null);return}
    let stopped=false,retry,timeout,ws
    function connect(){
      ws=new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+'/ws/deploy')
      function arm(){
        clearTimeout(timeout)
        timeout=setTimeout(()=>{set(null);ws.close()},5000)
      }
      arm()
      ws.onmessage=e=>{
        if(stopped)return
        arm()
        set(JSON.parse(e.data))
      }
      ws.onclose=()=>{
        clearTimeout(timeout)
        if(stopped)return
        set(null)
        retry=setTimeout(connect,1500)
      }
    }
    connect()
    return ()=>{stopped=true;clearTimeout(timeout);clearTimeout(retry);ws.close()}
  },[enabled])
  return live
}

export function Deployment({live,version,ready,saving,error,dirty}){
  const p=live?.progress
  if(saving||p)return <div className="deployBar pending" role="status">
    <strong>배포 중 · v{p?.version??version+1}</strong>
    <progress aria-label="준비된 공정" max={p?.total||1} value={p?.total?p.done:undefined}/>
    {p?<span>{p.done} / {p.total} 공정 준비 · {p.step}</span>:<span>서버 응답 대기 중</span>}
  </div>
  if(error)return <div className="deployBar failed" role="alert"><strong>{error.title}</strong>{error.reason}</div>
  if(!ready||!live)return <div className="deployBar pending" role="status">배포 상태 수신 대기 · 서버 연결 확인 중</div>
  if(live.version!==version)return <div className="deployBar failed" role="alert">서버 배포 v{live.version} · 편집 화면과 버전이 다릅니다. 변경 사항을 내보낸 뒤 새로고침하세요.</div>
  if(!live.stations)return <div className="deployBar pending" role="status">
    {dirty?'미배포 · 저장 및 배포를 누르면 독립 PLC가 준비됩니다.':'배포된 독립 PLC가 없습니다.'}
  </div>
  const issue=live.online<live.stations||live.connected<live.devices||live.faults
  const state=issue?'연결 또는 PLC 이상 · Virtual PLC에서 확인':
    !live.running?'라인 정지 · MES에서 START를 누르세요.':
    live.signOff?'출고 대기 · MES에서 SIGN OFF를 확인하세요.':
    live.wip?'라인 가동 · 재공 '+live.wip+'대':
    live.orders?'라인 가동 · 차량 투입 대기':'생산 대기 · MES에서 작업지시를 시작하세요.'
  return <div role="status" className={'deployBar '+(issue?'failed':'complete')}>
    <strong>배포 완료 · v{version}</strong>
    <span>PLC {live.online}/{live.stations} · 장비 {live.connected}/{live.devices} 연결</span>
    <span>{state}</span>
    {dirty&&<b>편집 중인 변경 사항은 미반영</b>}
  </div>
}
