// Holding registers B+16..B+63. All multi-byte fields use network byte order.
export const fields=[
  ['Word','UInt16',8,1,3],['DWord','UInt32',4,2,0],['Float','Float',4,2,0],['String','String',2,12,0]
].flatMap(([prefix,type,count,words,start],group)=>Array.from({length:count},(_,i)=>({
  name:prefix+(start+i),type,words,offset:[16,24,32,40][group]+i*words
})))
const empty=Buffer.alloc(96)
export const bank=u=>u.link.dataBank??empty
export function readField(buf,{type,offset}){
  const pos=(offset-16)*2
  if(type==='UInt16')return buf.readUInt16BE(pos)
  if(type==='UInt32')return buf.readUInt32BE(pos)
  if(type==='Float')return buf.readFloatBE(pos)
  const raw=buf.subarray(pos,pos+24)
  const end=raw.indexOf(0)
  return raw.toString('utf8',0,end<0?24:end)
}
export const values=buf=>Object.fromEntries(fields.map(f=>[f.name,readField(buf,f)]))
export function writeField(line,u,f,v){
  const b=Buffer.alloc(f.words*2)
  if(f.type==='String'){
    if(typeof v!=='string'||v.includes('\0')||Buffer.byteLength(v)>24||Buffer.from(v).toString()!==v)return 3
    b.write(v)
  }else if(f.type==='Float'){
    if(!Number.isFinite(v))return 3
    b.writeFloatBE(v)
  }else{
    if(!Number.isInteger(v)||v<0||v>=2**(8*b.length))return 3
    b.writeUIntBE(v,0,b.length)
  }
  return writeBank(line,u,f.offset,b)
}
export function writeBank(line,u,offset,b){
  const end=offset+b.length/2
  if(!fields.some(f=>f.offset===offset)||!fields.some(f=>f.offset+f.words===end))return 2
  const next=Buffer.from(bank(u))
  b.copy(next,(offset-16)*2)
  for(const f of fields){
    if(f.offset<offset||f.offset>=end)continue
    const value=readField(next,f)
    if(f.type==='Float'&&!Number.isFinite(value))return 3
    if(f.type==='String'){
      const bytes=Buffer.alloc(24)
      bytes.write(value)
      const pos=(f.offset-16)*2
      if(!bytes.equals(next.subarray(pos,pos+24)))return 3
    }
  }
  const link=u.link
  if(line.busy||line.emergency||line.closed||!link.image.online||link.image.fault||line.blocked?.(u))return 6
  if(link.sendBank&&!link.sendBank(b,(offset-16)*2))return 6
  link.dataBank=next
  return 0
}
