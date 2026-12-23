import {values as dataValues} from './data.js'
// One consistent WATCH reply, including private FB BOOLs and ET/CV.
export async function monitor(line,id){
  const u=line.units.get(id),link=u?.link
  const image=await link?.watch?.()
  if(!image?.blocks||line.units.get(id)?.link!==link)throw Error('PLC 연결과 Rust 빌드를 확인하세요.')
  const {tags,networks}=link.symbols
  const values={},names={},blocks=[]
  for(const [name,slot] of Object.entries(tags))names[slot]=name
  for(const bank of ['I','Q'])image[bank].forEach((bit,i)=>values[bank+i]=!!bit)
  image.memory.forEach((word,i)=>{
    for(let j=0;j<64;j++)values[i?'L'+((i-1)*64+j):'M'+j]=!!(BigInt(word)&(1n<<BigInt(j)))
  })
  for(const row of networks){
    const [type,index,preset]=row.at(-1).split(':')
    if(index==null)continue
    const [q,v]=image.blocks[index].split(':')
    const slot='B'+index
    values[slot]=q==='1'
    blocks.push({name:names[slot]?.replace(/\.Q$/,'')||slot,type,value:+v,preset:+preset,q:values[slot]})
  }
  return {data:dataValues(image.bank??Buffer.alloc(96)),names,values,blocks,networks,scans:image.scans,missed:image.missed,fault:image.fault}
}
