import net from 'node:net'

// Six unsigned holding registers per station, in factory line order.
export function registers(state){
  return state.stations.flatMap(({online,car,done,last})=>[
    +online, +!!car, +!!done, last?(last.ok?1:2):0,
    last?Math.round(last.torque*100):0,last?.angle??0
  ])
}

export function plcStream(state,next,trigger){
  let rest=Buffer.alloc(0)
  function request(adu){
    const fc=adu[7]
    const fail=code=>Buffer.from([fc|128,code])
    if(adu[6]!==1)return fail(11)
    if(fc!==3 && fc!==6)return fail(1)
    if(adu.length!==12)return fail(3)
    const address=adu.readUInt16BE(8), value=adu.readUInt16BE(10)
    if(fc===3){
      if(!value||value>125)return fail(3)
      const data=registers(state)
      if(address+value>data.length)return fail(2)
      const result=Buffer.alloc(2+2*value)
      result[0]=3
      result[1]=2*value
      for(let i=0;i<value;i++)result.writeUInt16BE(data[address+i]&65535,2+i*2)
      return result
    }
    if(address!==100)return fail(2)
    if(value<1||value>4)return fail(3)
    if(state.mode!=='simulation')return fail(2)
    if(value<=2){
      if(state.paused||!state.stations[0].online||!next.queue(value===1))return fail(6)
    }else if(trigger(value===3?'HR':'VS')===undefined)return fail(6)
    return adu.subarray(7)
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

export async function startPLC(state,next,trigger){
  const server=net.createServer(socket=>{
    const consume=plcStream(state,next,trigger)
    socket.on('error',()=>socket.destroy())
    socket.on('data',chunk=>{
      try{consume(chunk,response=>socket.write(response))}
      catch(error){console.warn(error.message);socket.destroy()}
    })
  })
  await new Promise((resolve,reject)=>server.once('error',reject).listen(1502,'127.0.0.1',resolve))
  console.log('Modbus TCP 127.0.0.1:1502 · Unit 1')
}
