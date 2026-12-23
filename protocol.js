export const widths=[4,2,25,25,2,3,4,4,1,1,1,6,6,6,6,5,5,5,5,19,19,1,10]
const pad=(n,w)=>String(n).padStart(w,'0')
export function frame(mid,body=''){
  return pad(20+body.length,4)+mid+'001         '+body+'\0'
}

export function decoder(){
  let buffer=''
  return chunk=>{
    buffer+=chunk.toString('latin1')
    const frames=[]
    while(buffer.length>=4){
      const n=Number(buffer.slice(0,4))
      if(!/^\d{4}/.test(buffer)||n<20) throw Error('Invalid length')
      if(buffer.length<=n) break
      if(buffer[n]!=='\0') throw Error('Missing terminator')
      frames.push(buffer.slice(0,n))
      buffer=buffer.slice(n+1)
    }
    return frames
  }
}

export function mockResult(r,id){
  const date=r.at.slice(0,19).replace('T',':')
  const values=[1,1,'VSF'.padEnd(25),r.vin.padEnd(25),1,1,1,1,+r.ok,+r.ok,1,
    2000,3000,2500,Math.round(r.torque*100),90,150,120,r.angle,date,date,1,id]
  return frame('0061',widths.map((w,i)=>pad(i+1,2)+pad(values[i],w)).join(''))
}

export function parse(raw,station){
  if(raw.slice(4,11)!=='0061001'||raw.slice(0,4)!==pad(raw.length,4)) throw Error('Expected MID 0061 rev 1')
  let pos=20
  const f=widths.map((w,i)=>{
    if(raw.slice(pos,pos+2)!==pad(i+1,2)) throw Error('Bad field '+(i+1))
    pos+=2+w
    return raw.slice(pos-w,pos)
  })
  if(pos!==raw.length || !/^[01]$/.test(f[8]) ||
    ![f[1],f[6],f[7],f[13],f[14],f[18],f[22]].every(x=>/^\d+$/.test(x))) throw Error('Invalid result')
  return {station,channel:f[1],vin:f[3].trim(),id:f[22],ok:f[8]==='1',
    pset:f[5],count:Number(f[6]),step:Number(f[7]),target:Number(f[13])/100,
    torque:Number(f[14])/100,angle:Number(f[18]),deviceTime:f[19],at:new Date().toISOString()}
}

export async function session(socket,save,status){
  const decode=decoder()
  let phase='0002'
  socket.write(frame('0001'))
  for await(const chunk of socket){
    for(const raw of decode(chunk)){
      const mid=raw.slice(4,8)
      if(mid==='9999') continue
      if(mid==='0004') throw Error('Controller rejected '+raw.slice(20))
      if(mid!==phase) throw Error('Unexpected MID '+mid)
      if(mid==='0002'){
        socket.write(frame('0060'))
        phase='0005'
      }else if(mid==='0005'){
        if(raw.slice(20,24)!=='0060') throw Error('Subscription failed')
        phase='0061'
        status(true)
      }else{
        await save(raw)
        if(raw[11]!=='1') socket.write(frame('0062'))
      }
    }
  }
}
