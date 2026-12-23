import {fields} from './data.js'
// Shared external input image. I0..15 remain reserved for the line and devices.
export const baseAddress=10000
export const stride=64
export function input(u,offset,width){
  return Number(BigInt.asUintN(width,(u.link?.external??u.manual??0n)>>BigInt(offset)))
}
export function writeInput(line,u,offset,width,value){
  if(offset<16||width<1||offset+width>64)return 2
  if(line.busy||line.emergency||line.closed||!u.link.image.online||u.link.image.fault||line.blocked?.(u))return 6
  const mask=(1n<<BigInt(width))-1n
  if(value<0n||value>mask)return 3
  const shift=BigInt(offset)
  if(u.link.setExternal&&!u.link.setExternal(mask<<shift,value<<shift))return 6
  u.manual=((u.manual??0n)&~(mask<<shift))|(value<<shift)
  return 0
}
export function ioMap(line,u){
  return {fields,base:baseAddress+stride*[...line.units.keys()].indexOf(u.id),symbols:u.link.symbols?.tags||{}}
}
