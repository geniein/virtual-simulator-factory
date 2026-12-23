import net from 'node:net'
import {decoder,frame} from './protocol.js'
import {linesFrom} from './devices.js'

export function toolPeer(socket){
  const decode=decoder()
  let started=false,subscribed=false,pending=false,noAck=false
  const queue=[]
  socket.setTimeout(30000,()=>socket.destroy())
  socket.on('data',chunk=>{
    try{
      for(const raw of decode(chunk)){
        const mid=raw.slice(4,8)
        const reject=code=>socket.write(frame('0004',mid+code))
        if(!/^\d{4}$/.test(mid))return socket.destroy()
        if(!['001','000','   '].includes(raw.slice(8,11))){reject('97');continue}
        if(!['0001','0003','0060','0062','0063','9999'].includes(mid)){reject('99');continue}
        if(raw.length!==20){reject('01');continue}
        if(mid==='0003')return socket.end()
        if(mid==='9999'){socket.write(frame('9999'));continue}
        if(mid==='0001'){
          started=true
          subscribed=pending=false
          queue.length=0
          socket.write(frame('0002','010001020103'+'VSF'.padEnd(25)))
        }else if(mid==='0063'){
          if(!subscribed){reject('10');continue}
          subscribed=pending=false
          queue.length=0
          socket.write(frame('0005',mid))
        }else if(mid==='0060'){
          if(subscribed){reject('09');continue}
          if(!started||!' 01'.includes(raw[11])){reject('01');continue}
          subscribed=true
          noAck=raw[11]==='1'
          socket.write(frame('0005',mid))
        }else if(!pending)reject('01')
        else if(queue.length)socket.write(queue.shift()+'\0')
        else pending=false
      }
    }catch{socket.destroy()}
  })
  return raw=>{
    if(!subscribed)return
    if(pending){
      if(queue.length>=128)return socket.destroy()
      queue.push(raw)
      return
    }
    pending=!noAck
    socket.write(raw+'\0')
  }
}

export function textPeer(socket,id,trigger){
  const split=linesFrom('\r')
  socket.on('data',chunk=>{
    try{
      for(const line of split(chunk)){
        const cmd=line.trim()
        const expected=id==='HR'?'SCAN':'TRG'
        if(cmd===expected)trigger(id)
        else{
          const name=cmd.split(/\s/)[0]
          socket.write('ER,'+(/^[a-z0-9]{1,32}$/i.test(name)?name:'CMD')+','+(name===expected?'02':'01')+'\r')
        }
      }
    }catch{socket.destroy()}
  })
  return raw=>socket.write(raw+'\r')
}

export async function directPorts(wire){
  const peers=new Map()
  const latest=new Map()
  const tools=[['OP',4545]]
  for(const [id,port] of [...tools,['HR',9101],['VS',9102]]){
    const clients=new Set()
    peers.set(id,clients)
    const server=net.createServer(socket=>{
      const send=id==='OP'?toolPeer(socket):textPeer(socket,id,()=>{
        if(latest.has(id))send(latest.get(id))
      })
      clients.add(send)
      socket.on('error',()=>socket.destroy())
      socket.on('close',()=>clients.delete(send))
    })
    await new Promise((resolve,reject)=>server.once('error',reject).listen(wire?0:port,'127.0.0.1',resolve))
    if(wire)await wire.listen({OP:'tightening',HR:'barcode',VS:'vision'}[id],port,server.address().port)
    console.log(id,'TCP 127.0.0.1:'+port)
  }
  return (id,raw)=>{
    latest.set(id,raw)
    for(const send of peers.get(id)||[])send(raw)
  }
}
