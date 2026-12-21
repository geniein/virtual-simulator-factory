import {randomUUID} from 'node:crypto'

export function journal(limit=1000){
  const epoch=randomUUID()
  let seq=0
  const events=[]
  function publish(topic,mode,payload){
    events.push({seq:++seq,topic,mode,payload})
    if(events.length>limit)events.shift()
  }
  function read(cursor){
    const [session,id]=String(cursor).split(':')
    const reset=!!cursor && (session!==epoch || !Number.isSafeInteger(+id) || +id>seq || +id<0)
    const after=reset||!cursor?Math.max(0,seq-20):+id
    const batch=events.filter(e=>e.seq>after).slice(0,100)
    return {cursor:epoch+':'+(batch.at(-1)?.seq??seq),reset,
      dropped:Math.max(0,seq-events.length-after),events:batch}
  }
  return {publish,read}
}

export function nextTightening(){
  let pending=null
  return {
    queue(ok){
      if(pending!==null)return false
      pending=ok
      return true
    },
    apply(r){
      if(r.station!=='TR-01'||pending===null)return r
      const ok=pending
      pending=null
      return {...r,ok,torque:ok?25:12}
    }
  }
}
