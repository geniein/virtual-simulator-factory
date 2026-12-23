import {spawn} from 'node:child_process'
import net from 'node:net'
import {Duplex} from 'node:stream'
import {decoder,frame,parse} from './protocol.js'
import {linesFrom} from './devices.js'

export const bits={barcode:2,tightening:3,vision:4}

// One owned process per attachment. Only a matching VIN can complete a pending cycle.
export async function launchDevice(config,pipe=false,onPipe,wire){
  const {kind,port}=config
  const tool=kind==='tightening'
  let remote=['remote','remote-plc'].includes(config.trigger)&&!tool
  const args=pipe?['--pipe']:[String(wire?0:port),'--managed']
  const child=spawn('plc/target/release/vsf-'+kind,args)
  const device={config,pid:child.pid,online:false,port,close,request,inject,disarm,setTrigger}
  const exited=new Promise(done=>child.once('close',done))
  let gateway,starting=false,transport,pending,timer,control,closed=false,resolve,reject
  const ready=new Promise((ok,no)=>{resolve=ok;reject=no})
  const startup=setTimeout(()=>close('설비 기동 시간 초과'),4000)
  function close(reason='설비 연결 종료'){
    if(closed)return exited
    closed=true
    device.online=false
    device.armed=false
    device.hold=null
    device.waiting=false
    if(control)finishControl('DROP')
    device.error=reason
    clearTimeout(startup)
    clearTimeout(timer)
    gateway?.close()
    transport?.destroy()
    child.kill()
    reject(Error(reason))
    return exited
  }
  child.once('error',()=>close('설비 실행 파일 확인 · npm run build:plc'))
  child.once('exit',()=>close('설비 종료 · 포트 또는 프로세스 확인'))
  child.stdin.on('error',()=>{})
  child.stderr.on('data',data=>{device.log=data.toString().slice(0,200)})
  function online(){
    clearTimeout(startup)
    device.online=true
    resolve(device)
  }
  function finishControl(code){
    if(!control)return
    const c=control
    control=null
    clearTimeout(c.timer)
    if(c.code!==code)return c.reject(Error('설비 제어 응답 오류'))
    device.fault=code==='CLEAR'?null:code
    c.resolve()
  }
  function inject(code){
    return new Promise((resolve,reject)=>{
      if(!device.online||(pending&&!device.armed)||control)return reject(Error('설비가 응답 대기 중이거나 연결되지 않았습니다.'))
      if(code==='LOSS'){device.fault=code;return resolve()}
      control={code,resolve,reject,timer:setTimeout(()=>close('설비 제어 시간 초과'),2500)}
      transport.write(tool?frame('9001',code):'FAULT '+code+'\r')
    })
  }
  function setTrigger(mode){
    if(tool||remote===(['remote','remote-plc'].includes(mode)))return
    disarm()
    remote=['remote','remote-plc'].includes(mode)
    transport.write(remote?'REMOTE\r':'LOCAL\r')
  }
  function disarm(){
    if(!device.armed)return
    device.armed=false
    device.hold=null
    pending=null
    if(device.online)transport.write('DISARM\r')
  }
  function busy(){
    device.armed=false
    device.hold=null
    device.waiting=true
    device.sentAt=Date.now()
    timer=setTimeout(()=>close('설비 응답 시간 초과'),3000)
  }
  function request(vin,job={}){
    if(!device.online||control||pending||!vin||Date.now()<device.retryAfter)return
    pending={vin,...job}
    if(remote){
      device.armed=true
      device.hold=kind==='barcode'?'바코드 트리거 대기':'비전 트리거 대기'
    }else busy()
    const recipe=job.recipe
    const params=!recipe?'':tool?'|'+(recipe.torque*100)+'|'+recipe.count+'|'+job.step:
      kind==='vision'?'|'+recipe.vision+(device.config.recipe?'|'+recipe.threshold:''):''
    const rate=job.ngRate==null?'':'|NG='+Math.round(job.ngRate*100)
    transport.write(tool?frame('9000',vin+params+rate):(remote?'ARM ':kind==='barcode'?'SCAN ':'TRG ')+vin+params+rate+'\r')
  }
  function receive(raw){
    if(!tool&&(raw==='REMOTE'||raw==='LOCAL'))return online()
    if(remote&&raw==='BUSY'){
      if(pending&&device.armed)busy()
      return
    }
    if(!tool&&raw==='CLEARED'){
      device.fault=null
      if(remote&&device.result&&!device.result.ok&&!pending)device.retryResult=device.result
      return
    }
    if(!tool&&raw.startsWith('FAULT '))return finishControl(raw.slice(6))
    if(device.fault==='LOSS'&&pending)return
    if(!tool&&raw.startsWith('ER,')&&pending&&!device.armed){
      clearTimeout(timer)
      device.waiting=false
      pending=null
      device.hold=raw.endsWith(',07')?'비전 프로그램 불일치':'외부 트리거 차단'
      device.retryAfter=Date.now()+500
      return
    }
    if(device.armed)return
    let result
    if(tool){
      const mid=raw.slice(4,8)
      if(mid==='9002')return finishControl(raw.slice(20))
      if(mid==='0002')return transport.write(frame('0060'))
      if(mid==='0005'&&raw.slice(20,24)==='0060')return online()
      if(mid==='0004'&&pending&&raw.slice(20,24)==='9000'){
        const reason={'03':'Pset과 작업 토크 불일치','04':'체결기 비활성','08':'등록 VIN 불일치'}[raw.slice(24)]
        if(reason){
          clearTimeout(timer)
          pending=null
          device.waiting=false
          device.hold=reason
          device.retryAfter=Date.now()+500
          return
        }
      }
      if(mid!=='0061')return close('체결기 응답 확인')
      const {vin,ok,torque,angle,id,pset,target,count,step}=parse(raw,kind)
      result={vin,ok,torque,angle,id,pset,target,count,step,code:ok?null:torque>target+5?'HIGH':torque<target-5?'LOW':'NG'}
      transport.write(frame('0062'))
    }else if(kind==='vision'){
      const [status,vin,score,vision]=raw.split(',')
      result={vin,vision,ok:status==='OK',score:Number(score),code:status==='ERR'?'CAMERA':status==='OK'?null:'NG'}
    }else if(raw==='NOREAD'||raw==='WRONG-VIN'){
      result={vin:pending?.vin,raw,ok:false,code:raw==='NOREAD'?'NOREAD':'WRONG'}
    }else result={vin:raw,ok:true}
    if(!pending||result.vin!==pending.vin)return
    const {recipe,step,record}=pending
    if(recipe&&tool&&(result.target!==recipe.torque||result.count!==recipe.count||result.step!==step))
      return close('체결 레시피 응답 불일치')
    if(recipe&&kind==='vision')result.threshold=recipe.threshold
    if(recipe&&kind==='vision'&&result.code!=='CAMERA'&&
      (result.vision!==recipe.vision||!Number.isFinite(result.score)||result.ok!==(result.score>=recipe.threshold)))
      return close('비전 레시피 응답 불일치')
    clearTimeout(timer)
    pending=null
    device.waiting=false
    device.hold=null
    device.result={...result,latency:Date.now()-device.sentAt,at:new Date().toISOString()}
    record?.(device.result,raw)
  }
  function attach(socket){
    transport=socket
    const split=tool?decoder():linesFrom('\r')
    socket.on('error',()=>close())
    socket.on('close',()=>close())
    socket.on('end',()=>close())
    socket.on('data',chunk=>{
      try{for(const row of split(chunk))receive(row)}
      catch{close('설비 전문 오류')}
    })
    const start=()=>tool?socket.write(frame('0001')):socket.write(remote?'REMOTE\r':'LOCAL\r')
    if(pipe)start()
    else socket.once('connect',start)
  }
  if(pipe){
    attach(Duplex.from({readable:child.stdout,writable:child.stdin}))
    onPipe?.(transport)
  }
  else{
    let text=''
    child.stdout.on('data',async chunk=>{
      text+=chunk
      const found=text.match(/^READY (\d+)\n/)
      if(!starting&&found&&!closed){
        starting=true
        const internal=Number(found[1])
        if(wire){
          try{gateway=await wire.listen(kind,port,internal)}
          catch(e){return close('외부 장비 포트 연결 실패 '+e.message)}
          if(closed)return gateway.close()
        }
        device.port=gateway?.port??internal
        attach(net.connect({host:'127.0.0.1',port:internal}))
      }
    })
  }
  return ready
}

export function deviceState(devices){
  return devices.map(({config,pid,port,online,waiting,error,result,hold})=>({kind:config.kind,...(config.recipe?{recipe:config.recipe}:{}),pid,port,online,waiting,error,result,...(hold?{hold}:{})}))
}
