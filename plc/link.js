import net from 'node:net'
import {EventEmitter} from 'node:events'

export function decodeImage(line){
  const [state,extra,data]=line.split(' | ')
  if(extra){
    const parts=extra.split(' ')
    if(extra==='-'&&/^[0-9a-f]{192}$/.test(data))return {...decodeImage(state),bank:Buffer.from(data,'hex')}
    if(parts.length!==69)throw Error('Invalid watch response')
    if(data&&!/^[0-9a-f]{192}$/.test(data))throw Error('Invalid data bank')
    return {...decodeImage(state),...(data?{bank:Buffer.from(data,'hex')}:{}),memory:parts.slice(0,5),blocks:parts.slice(5)}
  }
  if(!/^STATE \d+ \d+ \d+ \d+(?: (?:STUCK_ON|STUCK_OFF|CPU_STOP))?$/.test(line))throw Error('Invalid PLC response')
  const [,scans,i,q,missed,fault]=line.split(' ')
  const bits=value=>Array.from({length:64},(_,n)=>Number((BigInt(value)>>BigInt(n))&1n))
  return {online:true,scans,missed,...(fault?{fault}:{}),I:bits(i),Q:bits(q)}
}

// One in-flight operation per connection; writes are never replayed after a drop.
export class PlcLink extends EventEmitter {
  image={online:false}
  queue=[]
  pending=null
  connect(port){
    const start=()=>{
      const socket=net.connect({host:'127.0.0.1',port})
      socket.setTimeout(2000,()=>socket.destroy())
      socket.on('error',()=>socket.destroy())
      socket.once('connect',()=>this.attach(socket))
      socket.once('close',()=>setTimeout(start,1200).unref())
    }
    start()
  }
  attach(socket){
    this.socket=socket
    socket.once('end',()=>socket.destroy())
    let rest=''
    socket.on('data',chunk=>{
      rest+=chunk.toString()
      if(rest.length>(this.pending?.raw?16500:2048) || !this.pending)return socket.destroy()
      if(!rest.endsWith('\n'))return
      const task=this.pending
      let response
      if(task.raw)response=rest.trim()
      else try{
        response=decodeImage(rest.trim())
        const {memory,blocks,bank,...image}=response
        this.image=image
        if(bank&&task.revision===this.revision){
          this.dataBank=bank
          this.external=BigInt(rest.split(' ')[2])&~65535n
        }
      }catch{return socket.destroy()}
      rest=''
      this.pending=null
      if(!task.raw)this.emit('image',this.image)
      task.done?.(response)
      if(this.queue.length)this.pump()
    })
    const timer=setInterval(()=>this.pump(),100).unref()
    socket.once('close',()=>{
      clearInterval(timer)
      this.socket=null
      this.image={online:false}
      for(const task of [this.pending,...this.queue])task?.done?.(null)
      this.pending=null
      this.queue=[]
      this.emit('image',this.image)
    })
    this.pump()
  }
  pump(){
    if(!this.socket?.writable||this.pending)return
    this.pending=this.queue.shift()||{command:'READ'}
    this.pending.revision=this.revision
    this.socket.write(this.pending.command+'\n')
  }
  revision=0
  rpc(command){
    return new Promise((resolve,reject)=>{
      if(!this.image.online||this.queue.length>=16)return reject(Error('PLC 연결 또는 큐 확인'))
      this.queue.push({command,raw:true,done:line=>{
        if(!line||!/^OK(?: |$)/.test(line))reject(Error(line||'PLC 연결 종료'))
        else resolve(line.slice(3))
      }})
      this.pump()
    })
  }
  sendBank(buf,pos=0){
    if(!this.image.online||this.queue.length>=16)return false
    this.revision++
    this.rpc('PATCH '+pos+' '+buf.toString('hex')).catch(()=>this.socket?.destroy())
    return true
  }
  setExternal(mask,value){
    if(!this.image.online||this.queue.length>=16)return false
    this.external=((this.external??0n)&~mask)|(value&mask)
    this.revision++
    this.write(mask,value&mask,()=>{})
    return true
  }
  scan(value,blocked,done){
    if(!this.image.online||this.queue.length>=16)return done(null)
    this.queue.push({command:'SCAN '+(value&65535n)+' '+(this.speed||1)*10+' '+Number(!!blocked),done})
    this.pump()
  }
  watch(){
    return new Promise(resolve=>{
      if(!this.image.online||this.queue.length>=16)return resolve(null)
      this.queue.push({command:'WATCHDATA',done:resolve})
      this.pump()
    })
  }
  inject(code){
    return new Promise((resolve,reject)=>{
      if(!this.image.online||this.queue.length>=16)return reject(Error('PLC 연결 확인'))
      this.queue.push({command:'FAULT '+code,done:image=>{
        if(code==='DROP'?!image:image&&(image.fault||'CLEAR')===code)resolve()
        else reject(Error('PLC 고장 명령 응답 확인'))
      }})
      this.pump()
    })
  }
  write(mask,value,done){
    if(!this.image.online||this.queue.length>=16)return done(null)
    this.queue.push({command:'WRITE '+mask+' '+value+(this.speed?' '+this.speed*10:''),done})
    this.pump()
  }
}
