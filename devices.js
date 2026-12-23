export const catalog=[
  {id:'HR',name:'바코드 스캐너',model:'HR-X100WB'},
  {id:'VS',name:'비전 카메라',model:'VS-L32CX'}
]

// A configurable application format, not a fixed KEYENCE telegram.
export function reading(id,raw,index=0){
  const token=raw.split(',')[index]?.trim().toUpperCase()
  const value=id==='HR'?raw:['OK','NG','NOK'].includes(token)?token:'판정 미확인'
  return {raw,value,at:new Date().toISOString()}
}

export function linesFrom(ending){
  let rest=Buffer.alloc(0)
  return chunk=>{
    rest=Buffer.concat([rest,chunk])
    const rows=[]
    for(;;){
      const end=rest.indexOf(ending)
      if(end>4096 || (end<0 && rest.length>4096&&!(ending==="\r\n"&&rest.length===4097&&rest[4096]===13))) throw Error('전문 길이 초과')
      if(end<0)return rows
      if(end) rows.push(rest.toString('utf8',0,end))
      rest=rest.subarray(end+ending.length)
    }
  }
}
