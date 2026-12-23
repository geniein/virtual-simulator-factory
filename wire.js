import {length as vendorLength} from './plc/vendors/index.js'
import net from 'node:net'
import {once} from 'node:events'
const host='127.0.0.1'

// Reassemble application frames. Dropping arbitrary TCP chunks would corrupt the next message.
export function splitter(kind){
  let rest=Buffer.alloc(0)
  return chunk=>{
    rest=rest.length?Buffer.concat([rest,chunk]):chunk
    const frames=[]
    while(rest.length){
      let n
      if(['mc','s7','cip'].includes(kind)){
        n=vendorLength(kind,rest)
        if(n>8192)throw Error('PDU length')
        if(!n)break
      }else if(kind==='modbus'){
        if(rest.length<7)break
        n=rest.readUInt16BE(4)+6
        if(n<8||n>260)throw Error('MBAP')
      }else if(kind==='opcua'){
        if(rest.length<8)break
        n=rest.readUInt32LE(4)
        if(n<8||n>16777216)throw Error('UA length')
      }else{
        n=rest.indexOf(kind==='tightening'?0:13)+1
        if(n>65536||(!n&&rest.length>65536))throw Error('TCP length')
        if(!n)break
      }
      if(rest.length<n)break
      frames.push(rest.subarray(0,n))
      rest=rest.subarray(n)
    }
    return frames
  }
}

export function describe(kind,b){
  if(kind==='mc')return {key:'3E',label:b[0]===80?'3E '+b.readUInt16LE(11).toString(16):'3E ACK',
    error:b[0]===208&&b.readUInt16LE(9)?'0x'+b.readUInt16LE(9).toString(16):''}
  if(kind==='s7'){
    if(b[5]!==240)return {key:'ISO',label:'COTP'}
    const ack=b[8]===3,fn=b[ack?19:17]
    let status=ack?b.readUInt16BE(17):0
    if(ack&&!status&&(fn===4||fn===5)){
      let pos=21
      for(let i=0;i<b[20]&&pos<b.length;i++){
        if(b[pos]!==255){status=b[pos]||'invalid';break}
        if(fn===5){pos++;continue}
        const size=Math.ceil(b.readUInt16BE(pos+2)/8)
        pos+=4+size+size%2
      }
    }
    return {key:b.readUInt16BE(11),label:'S7 '+fn,error:status?'S7 '+status:''}
  }
  if(kind==='cip'){
    const cmd=b.readUInt16LE(0),pos=cmd===111?40:cmd===112?46:0
    const status=b.readUInt32LE(8)
    const result=pos&&b[pos]&128?b[pos+2]:0
    return {key:b.toString('hex',12,20),label:'EIP '+cmd+(pos&&b[pos]?' · CIP '+(b[pos]&127):''),
      error:status?'EIP '+status:result?'CIP '+result:''}
  }
  if(kind==='modbus'){
    const fc=b[7]
    return {key:b.readUInt16BE(0),label:'FC'+(fc&127),error:fc&128?'EX '+b[8]:''}
  }
  if(kind==='opcua'){
    const label=b.toString('ascii',0,3)
    // SecurityPolicy None: symmetric header, sequence header, then service type.
    const msg=label==='MSG'&&b.length>=28
    const service=msg&&b[24]===1?b.readUInt16LE(26):0
    const status=[397,634,676].includes(service)&&b.length>=44?b.readUInt32LE(40):0
    return {key:msg?b.readUInt32LE(20):'channel',label:label+(service?' '+service:''),
      error:label==='ERR'&&b.length>=12?'0x'+b.readUInt32LE(8).toString(16):status?'0x'+status.toString(16):service===397?'ServiceFault':''}
  }
  if(kind==='tightening'){
    const mid=b.toString('ascii',4,8)
    const key=mid==='0002'?'0001':['0004','0005'].includes(mid)?b.toString('ascii',20,24):mid
    return {key,label:'MID '+mid,error:mid==='0004'?b.toString('ascii',24,26):''}
  }
  const raw=b.toString().slice(0,-1)
  return {key:'text',label:raw.split(',')[0].slice(0,24),error:/^(ER,|ERR,|NOREAD|WRONG-VIN)/.test(raw)?raw.slice(0,48):''}
}

export function monitor(){
  const ports=new Map(),events=[]
  let seq=0,session=0
  function log(p,data){
    events.push({seq:++seq,at:Date.now(),port:p.port,kind:p.kind,...data})
    if(events.length>2000)events.shift()
  }
  function configure({port,mode,delay=500}){
    const p=ports.get(port)
    if(!p||!['normal','delay','loss','offline'].includes(mode)||!Number.isInteger(delay)||delay<1||delay>10000)
      throw Error('대상 포트 또는 장애 설정 확인')
    p.mode=mode
    p.delay=delay
    log(p,{label:mode,dir:'SET'})
    if(mode==='offline')for(const close of p.clients)close()
  }
  function attach(p,client,target){
    const sid=++session
    const pending=new Map(),queue=[]
    let timer,closed=false,bytes=0
    function close(e){
      if(closed)return
      closed=true
      clearTimeout(timer)
      p.clients.delete(close)
      client.destroy()
      target.destroy()
      log(p,{sid,dir:'CLOSE',error:e?.code||e?.message})
    }
    function flush(){
      timer=null
      while(queue.length&&!closed){
        const {due,b,meta}=queue[0]
        if(due>Date.now()){timer=setTimeout(flush,due-Date.now());return}
        queue.shift()
        bytes-=b.length
        client.write(b)
        record('TX',b,meta)
      }
    }
    function record(dir,b,meta){
      const now=Date.now()
      let ms
      if(dir==='RX'){
        if(pending.size>=256)pending.delete(pending.keys().next().value)
        pending.set(meta.key,now)
      }else if(pending.has(meta.key)){
        ms=now-pending.get(meta.key)
        pending.delete(meta.key)
      }
      log(p,{sid,dir,...meta,ms,size:b.length,hex:b.subarray(0,512).toString('hex')})
    }
    p.clients.add(close)
    log(p,{sid,dir:'OPEN'})
    for(const [socket,dir] of [[client,'RX'],[target,'TX']]){
      const split=splitter(p.kind)
      socket.on('error',close).on('close',()=>close()).on('data',chunk=>{
        if(closed)return
        try{
          for(const b of split(chunk)){
            const meta=describe(p.kind,b)
            if(dir==='RX'){
              record(dir,b,meta)
              target.write(b)
            }else if(p.mode==='loss')record('DROP',b,meta)
            else{
              bytes+=b.length
              if(bytes>16777216||queue.length>=4096)throw Error('delay overflow')
              queue.push({b,meta,due:Date.now()+(p.mode==='delay'?p.delay:0)})
              if(!timer)flush()
            }
          }
          if(target.writableLength>16777216||client.writableLength>16777216)throw Error('socket overflow')
        }catch(e){close(e)}
      })
    }
    return close
  }
  async function listen(kind,port,internal,address=host){
    const p={kind,port,mode:'normal',clients:new Set(),delay:500}
    const server=net.createServer(client=>{
      if(p.mode==='offline'){log(p,{dir:'REJECT'});client.destroy();return}
      attach(p,client,net.connect(internal,host))
    })
    server.listen(port,address)
    await once(server,'listening')
    p.port=server.address().port
    ports.set(p.port,p)
    return {port:p.port,close(){
      server.close()
      for(const close of p.clients)close()
      ports.delete(p.port)
    }}
  }
  function snapshot(port=0,since=0){
    return {ports:[...ports.values()].map(({clients,...p})=>({...p,count:clients.size})),
      events:events.filter(e=>e.seq>since&&(!port||e.port===port)).slice(-200),seq}
  }
  async function api(req,res){
    res.setHeader('Content-Type','application/json')
    res.setHeader('Cache-Control','no-store')
    try{
      if(req.method==='POST'&&req.headers['x-vsf']==='1'){
        let body=''
        for await(const chunk of req){body+=chunk;if(body.length>1024)throw Error('크기 초과')}
        configure(JSON.parse(body))
      }else if(req.method!=='GET')return res.writeHead(405).end('{}')
      const q=new URL(req.url,'http://localhost').searchParams
      res.end(JSON.stringify(snapshot(Number(q.get('port')),Number(q.get('since')))))
    }catch(e){res.writeHead(400).end(JSON.stringify({error:e.message}))}
  }
  return {listen,configure,snapshot,api,attach,ports}
}
