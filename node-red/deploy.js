import {readFileSync} from 'node:fs'
const file=process.argv.includes('--vendors')?'vendors.json':process.argv.includes('--memory')?'memory.json':process.argv.includes('--integrated')?'assembly-20-control.json':process.argv.includes('--keyence')?'keyence.json':process.argv.includes('--control')?'control.json':process.argv.includes('--mqtt')?'mqtt.json':process.argv.includes('--opcua')?'opcua.json':process.argv.includes('--modbus')?'modbus.json':process.argv.includes('--tcp')?'tcp.json':'vsf.json'
const [tab,...nodes]=JSON.parse(readFileSync(new URL(file,import.meta.url)))
const base=(process.env.NODE_RED_URL||'http://127.0.0.1:1880').replace(/\/$/,'')
const headers={'Content-Type':'application/json'}
if(process.env.NODE_RED_TOKEN)headers.Authorization='Bearer '+process.env.NODE_RED_TOKEN
async function request(path,body){
  const res=await fetch(base+path,{headers,method:body?'POST':'GET',body:JSON.stringify(body),
    signal:AbortSignal.timeout(8000),redirect:'error'})
  if(!res.ok)throw Error(path+' HTTP '+res.status)
  return res.json()
}
try{
  const result=await request('/flows')
  const current=Array.isArray(result)?result:result.flows
  if(current.some(n=>n.type==='tab'&&n.label===tab.label)){
    console.log('동일한 이름의 탭이 있어 기존 플로우를 유지합니다.')
  }else{
    const configs=nodes.filter(n=>['MC Protocol Connection','s7 endpoint','eth-ip endpoint'].includes(n.type)||n.type==='mqtt-broker'||n.type==='OpcUa-Endpoint'||n.type==='op config'||n.type==='modbus-client')
    const created=await request('/flow',{label:tab.label,info:tab.info,
      nodes:nodes.filter(n=>!configs.includes(n)),configs})
    console.log('탭 추가 완료',base+'/#flow/'+created.id)
  }
}catch(e){
  console.error(base,e.cause?.message||e.message,'직접 가져오기: node-red/'+file)
  process.exitCode=1
}
