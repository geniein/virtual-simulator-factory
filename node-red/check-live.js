import {setTimeout as wait} from 'node:timers/promises'
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
const layout=JSON.parse(readFileSync(new URL('../examples/assembly-20-control.json',import.meta.url)))
const expected=layout.nodes.flatMap(n=>n.devices.map(d=>({key:n.id+'_'+d.kind,...d})))
export function missing(data,ports,baseline={}){
  const errors=[]
  const connected=port=>ports.some(p=>p.port===port&&p.count>0&&p.mode==='normal')
  if(!connected(4840)||data.online!==21||!data.ua||data.at-data.ua>5000)errors.push('OPC UA')
  if(!connected(1502))errors.push('Modbus')
  for(const n of layout.nodes){
    const sample=data.received[n.id+'_plc']
    if(!sample||data.at-sample.at>5000)errors.push(n.id+'_plc')
  }
  for(const d of expected){
    const sample=data.received[d.key]
    if(!connected(d.port)||!(sample?.n>(baseline[d.key]?.n||0)))errors.push(d.key)
  }
  return errors
}
async function read(base,path,token){
  const r=await fetch(base.replace(/\/$/,'')+path,{headers:token?{Authorization:'Bearer '+token}:{},
    redirect:'error',signal:AbortSignal.timeout(5000)})
  if(!r.ok)throw Error(path+' HTTP '+r.status)
  return r.json()
}
async function main(){
  const red=process.env.NODE_RED_URL||'http://127.0.0.1:1880'
  const vsf=process.env.VSF_URL||'http://127.0.0.1:3100'
  let baseline,previous
  console.log('수신 검증 시작 · 시운전 시작 후 MES에서 20공정 시나리오를 실행하세요.')
  for(let i=0;i<120;i++){
    const [data,wire]=await Promise.all([read(red,'/vsf/received',process.env.NODE_RED_TOKEN),
      read(vsf,'/api/wire?since=9007199254740991')])
    baseline??=data.received
    const pending=missing(data,wire.ports,baseline)
    if(!pending.length)return console.log('PASS OPC UA 21 PLC · Modbus 21 PLC · 바코드/비전/체결 28대 신규 수신')
    if(previous!==pending.join(' '))console.log('미확인',previous=pending.join(' '))
    await wait(1000)
  }
  throw Error('수신 검증 시간 초과')
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  main().catch(e=>{console.error('검증 실패',e.cause?.message||e.message);process.exitCode=1})
