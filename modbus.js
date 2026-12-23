import {bank,writeBank} from './plc/data.js'
import net from 'node:net'
import {baseAddress,stride,input,writeInput} from './plc/io.js'

// FC03 exposes the current deployment in node order, six registers per independent PLC.
export function registers(line){
  const words=[]
  for(const u of line.units.values()){
    const last=u.devices.find(d=>d.config.kind==='tightening')?.result
    const done=u.car&&(u.signOffReady||u.link.image.Q?.[u.output]&&u.devices.every(d=>
      d.result?.vin===u.car&&(!d.result.count||d.result.step===d.result.count)))
    words.push(+!!u.link.image.online,+!!u.car,+!!done,last?(last.ok?1:2):0,
      last?Math.round(last.torque*100):0,last?.angle??0)
  }
  while(words.length<120)words.push(0)
  return words
}

// Extended FC03 image: 24 words per deployed PLC from register 1000.
// The original six-word layout remains available at address zero.
export function stationImage(line){
  const data=[]
  for(const u of line.units.values()){
    const {image}=u.link
    const flags=[image.online,!!u.car,line.running,u.enabled,image.fault,!!line.blocked(u),
      u.signOffReady,u.repair,u.checking,u.qualityGate,line.emergency,u.devices.some(d=>d.waiting),image.Q?.[u.output],
      ...['barcode','vision'].map(k=>u.devices.some(d=>d.config.kind===k&&d.armed))]
    const mask=bits=>bits.reduce((n,b,i)=>n|(b?1<<i:0),0)
    const vin=Buffer.alloc(26)
    vin.write(u.car||'',0,25,'ascii')
    const ports=['barcode','tightening','vision'].map(kind=>u.devices.find(d=>d.config.kind===kind)?.port||0)
    data.push(mask(flags),mask(image.I?.slice(0,16)||[]),mask(image.Q?.slice(0,16)||[]),
      u.car?line.defects(u.car).length:0,...ports,u.pid>>>16,u.pid&65535,
      line.version&65535,u.output,...Array.from({length:13},(_,i)=>vin.readUInt16BE(2*i)))
  }
  return data
}

function ioRequest(line,adu,fc,address,value,fail){
  const index=Math.floor((address-baseAddress)/stride)
  const offset=(address-baseAddress)%stride
  const u=[...line.units.values()][index]
  const multi=fc===15||fc===16
  const single=fc===5||fc===6
  const bit=fc===1||fc===2||fc===5||fc===15
  const count=single?1:value
  const bytes=bit?Math.ceil(count/8):count*2
  if(!count||count>({1:2000,2:2000,3:125,4:125,15:1968,16:123}[fc]??1))return fail(3)
  if(multi&&(adu.length!==13+bytes||adu[12]!==bytes))return fail(3)
  if(u&&!bit&&fc!==4&&offset>=16&&offset+count<=64){
    if(fc===3)return Buffer.concat([Buffer.from([3,bytes]),bank(u).subarray((offset-16)*2,(offset-16)*2+bytes)])
    const error=writeBank(line,u,offset,fc===6?adu.subarray(10,12):adu.subarray(13))
    return error?fail(error):adu.subarray(7,12)
  }
  if(!u||offset+count>(bit?64:fc===4?8:3)||bit&&fc!==2&&offset<16)return fail(2)
  if(single||multi){
    if(fc===5&&value!==0xff00&&value!==0)return fail(3)
    let packed=0n
    if(single)packed=BigInt(bit?Number(!!value):value)
    else for(let i=0;i<count;i++){
      const n=bit?(adu[13+(i>>3)]>>(i%8))&1:adu.readUInt16BE(13+2*i)
      packed|=BigInt(n)<<BigInt(i*(bit?1:16))
    }
    const error=writeInput(line,u,bit?offset:16+offset*16,count*(bit?1:16),packed)
    return error?fail(error):adu.subarray(7,12)
  }
  const out=Buffer.alloc(2+bytes)
  out[0]=fc
  out[1]=bytes
  const image=u.link.image
  for(let i=0;i<count;i++){
    const pos=offset+i
    if(bit){
      const on=fc===1?input(u,pos,1):image.I?.[pos]
      if(on)out[2+(i>>3)]|=1<<(i%8)
    }else{
      const word=fc===3?input(u,16+pos*16,16):
        (pos<4?image.I:image.Q)?.slice(pos%4*16,pos%4*16+16).reduce((n,b,j)=>n|(b?1<<j:0),0)??0
      out.writeUInt16BE(word,2+i*2)
    }
  }
  return out
}

export function plcStream(line){
  let rest=Buffer.alloc(0)
  function request(adu){
    const fc=adu[7]
    const fail=code=>Buffer.from([fc|128,code])
    if(adu[6]!==1)return fail(11)
    if(![1,2,3,4,5,6,15,16].includes(fc))return fail(1)
    if(adu.length<12||(![15,16].includes(fc)&&adu.length!==12))return fail(3)
    const address=adu.readUInt16BE(8), value=adu.readUInt16BE(10)
    if(address>=baseAddress)return ioRequest(line,adu,fc,address,value,fail)
    if(fc!==3)return fail(2)
    if(fc===3){
      if(!value||value>125)return fail(3)
      const extended=address>=1000
      const data=extended?stationImage(line):registers(line)
      const offset=extended?address-1000:address
      if(offset+value>data.length)return fail(2)
      const result=Buffer.alloc(2+2*value)
      result[0]=3
      result[1]=2*value
      for(let i=0;i<value;i++)result.writeUInt16BE(data[offset+i]&65535,2+i*2)
      return result
    }
  }
  return (chunk,send)=>{
    rest=Buffer.concat([rest,chunk])
    while(rest.length>=7){
      const length=rest.readUInt16BE(4)
      if(rest.readUInt16BE(2)!==0||length<2||length>254)throw Error('Invalid MBAP header')
      if(rest.length<6+length)return
      const adu=rest.subarray(0,6+length)
      rest=rest.subarray(6+length)
      const pdu=request(adu)
      const response=Buffer.concat([adu.subarray(0,7),pdu])
      response.writeUInt16BE(1+pdu.length,4)
      send(response)
    }
  }
}

export async function startPLC(line,port=1502){
  const server=net.createServer(socket=>{
    const consume=plcStream(line)
    socket.on('error',()=>socket.destroy())
    socket.on('data',chunk=>{
      try{consume(chunk,response=>socket.write(response))}
      catch(error){console.warn(error.message);socket.destroy()}
    })
  })
  await new Promise((resolve,reject)=>server.once('error',reject).listen(port,'127.0.0.1',resolve))
  console.log('Modbus TCP 127.0.0.1:'+server.address().port+' · Unit 1')
  return server
}
