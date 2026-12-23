// Simulation presets. Existing orders without a snapshot keep their original single cycle.
export const recipes=[
  {id:'basic',name:'기본형',torque:25,count:4,vision:'GENERAL',inspection:'일반 검사',threshold:90},
  {id:'premium',name:'고급형',torque:30,count:6,vision:'OPTION',inspection:'옵션 부품 검사',threshold:93},
  {id:'ev',name:'전기차',torque:40,count:8,vision:'HV',inspection:'고전압 부품 검사',threshold:96}
]

function match(text){
  const tokens=text.toLowerCase().split(/[\s/,|·]+/)
  return recipes.find(r=>tokens.includes(r.name)||tokens.includes(r.id))
}
export function planRecipes(model,sequence,selection='auto'){
  const fixed=recipes.find(r=>r.id===selection)
  if(!fixed&&selection!=='auto')throw Error('작업 레시피를 확인하세요.')
  return (sequence.length?sequence:['']).map(spec=>({
    ...(fixed||match(spec)||match(model)||recipes[0])
  }))
}
export const describe=r=>r.name+' · '+r.torque+' Nm × '+r.count+' · '+r.inspection+' ≥ '+r.threshold
export const complete=r=>!!r?.ok&&(!r.count||r.step===r.count)

export function deviceRecipe(kind,value){
  if(value===undefined)return
  if(kind==='tightening'&&Number.isInteger(value?.torque)&&value.torque>=10&&value.torque<=900&&
    Number.isInteger(value.count)&&value.count>=1&&value.count<=9999)
    return {torque:value.torque,count:value.count}
  if(kind==='vision'&&recipes.some(r=>r.vision===value?.vision)&&Number.isInteger(value.threshold)&&value.threshold>=61&&value.threshold<=100)
    return {vision:value.vision,threshold:value.threshold}
  throw Error('체결 토크 10~900 Nm, 수량 1~9999, 비전 기준 61~100 정수 확인')
}
export function effectiveRecipe(base,override){
  if(!override)return base
  const r={...(base||recipes[0]),...override}
  if(override.vision)r.inspection=recipes.find(v=>v.vision===override.vision).inspection
  return r
}

// Edit only the dedicated Work timer in the bundled ST template.
const workTimer=/^(\s*Work\s*\(\s*IN\s*:=\s*[^,;\n]+,\s*PT\s*:=\s*T#)(\d+)(ms|s)(\s*\)\s*;)/im
export function timerMs(program){
  const m=program?.format==='st'&&program.source.match(workTimer)
  return m?Number(m[2])*(m[3].toLowerCase()==='s'?1000:1):null
}
export function cycleChange(node,ms){
  if(!Number.isInteger(ms)||ms<0||ms>3600000)throw Error('작업시간은 0~3600초 범위로 입력하세요.')
  if(timerMs(node.program)==null)return {minCycleMs:ms}
  return {minCycleMs:undefined,program:{...node.program,source:node.program.source.replace(workTimer,(_,prefix,n,unit,end)=>prefix+ms+'ms'+end)}}
}
