import {ids} from './factory.js'
import net from 'node:net'
import {decoder,frame} from './protocol.js'
import {linesFrom} from './devices.js'

export function toolPeer(socket){
  const decode=decoder()
  let phase='0001',pending=false
  socket.setTimeout(30000,()=>socket.destroy())
  socket.on('data',chunk=>{
    try{
      for(const raw of decode(chunk)){
        const mid=raw.slice(4,8)
        if(mid==='0003')return socket.end()
        if(mid==='9999'){socket.write(frame('9999'));continue}
        if(mid!==phase || (mid==='0062'&&!pending)){
          socket.write(frame('0004',mid+'01'))
          continue
        }
        if(mid==='0001'){
          phase='0060'
          socket.write(frame('0002','010001020103'+'VSF'.padEnd(25)))
        }else if(mid==='0060'){
          phase='0062'
          socket.write(frame('0005','0060'))
        }else pending=false
      }
    }catch{socket.destroy()}
  })
  return raw=>{
    if(phase!=='0062')return
    if(pending)return socket.destroy()
    pending=true
    socket.write(raw+'\0')
  }
}

export function textPeer(socket,id,trigger){
  const split=linesFrom('\r')
  socket.on('data',chunk=>{
    try{
      for(const line of split(chunk)){
        if(line===(id==='HR'?'SCAN':'TRG'))trigger(id)
      }
    }catch{socket.destroy()}
  })
  return raw=>socket.write(raw+'\r')
}

export async function directPorts(trigger){
  const peers=new Map()
  const tools=ids.map((id,i)=>[id,4545+i])
  for(const [id,port] of [...tools,['HR',9101],['VS',9102]]){
    const clients=new Set()
    peers.set(id,clients)
    const server=net.createServer(socket=>{
      const send=ids.includes(id)?toolPeer(socket):textPeer(socket,id,trigger)
      clients.add(send)
      socket.on('error',()=>socket.destroy())
      socket.on('close',()=>clients.delete(send))
    })
    await new Promise((resolve,reject)=>server.once('error',reject).listen(port,'127.0.0.1',resolve))
    console.log(id,'TCP 127.0.0.1:'+port)
  }
  return (id,raw)=>{
    for(const send of peers.get(id)||[])send(raw)
  }
}
