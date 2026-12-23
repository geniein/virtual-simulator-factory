export function length(kind,b){
  if(kind==='mc'){
    if(b.length<9)return 0
    if(![0x50,0xd0].includes(b[0])||b[1])throw Error('MC 3E')
    return 9+b.readUInt16LE(7)
  }
  if(kind==='s7'){
    if(b.length<4)return 0
    if(b[0]!==3||b[1]||b.readUInt16BE(2)<7)throw Error('TPKT')
    return b.readUInt16BE(2)
  }
  return b.length<24?0:24+b.readUInt16LE(2)
}

// Only manage Rust endpoints here. The optional monitor forwards opaque frames.
export async function listenVendor(line,id,config,link){
  const {kind,host,port,base}=config
  const wire=line.wire
  const command=['OPEN',kind,wire?'127.0.0.1':host,wire?0:port,base===''?'-':base].join(' ')
  const [handle,bound]=(await link.rpc(command)).split(' ')
  let gateway,closed=false
  const listener={link,async close(){
    if(closed)return
    closed=true
    gateway?.close()
    if(link.image.online)await link.rpc('CLOSE '+handle).catch(()=>link.socket?.destroy())
  }}
  try{
    if(wire)gateway=await wire.listen(kind,port,Number(bound),host)
    return listener
  }catch(e){await listener.close();throw e}
}
