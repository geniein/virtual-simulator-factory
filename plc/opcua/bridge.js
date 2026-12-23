import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import {existsSync} from 'node:fs'
import {createConnection} from 'node:net'
import {setTimeout as delay} from 'node:timers/promises'
import {bank,fields,writeBank} from '../data.js'
import {ioMap,writeInput} from '../io.js'

const binary=fileURLToPath(new URL('./target/release/vsf-opcua',import.meta.url))
export const installed=()=>existsSync(binary)
function mask(bits=[]){
  return bits.reduce((n,b,i)=>b?n|(1n<<BigInt(i)):n,0n).toString()
}
export function dispatch(line,{op,id,pos,width,data}){
  if(op==='snapshot')return {
    running:!!line.running,emergency:!!line.emergency,
    stations:[...line.units].map(([id,u])=>{
      const {image}=u.link
      return {id,name:u.name,online:!!image.online,enabled:!!u.enabled,vin:u.car||'',
        interlock:line.blocked(u)||'',fault:image.fault||'',ready:!!u.signOffReady,
        transfer:!!image.Q?.[u.output],address:JSON.stringify(ioMap(line,u)),
        inputs:String(u.link.external??u.manual??0n),i:mask(image.I),q:mask(image.Q),data:[...bank(u)]}
    })
  }
  const u=line.units.get(id)
  if(!u||!Array.isArray(data)||data.some(b=>!Number.isInteger(b)||b<0||b>255))return 2
  const bytes=Buffer.from(data)
  if(op==='input'&&Number.isInteger(pos)&&pos>=16&&pos+width<=64&&
    ((width===1&&bytes.length===1)||(width===16&&pos%16===0&&bytes.length===2)))
    return writeInput(line,u,pos,width,BigInt(bytes.readUIntBE(0,bytes.length)))
  if(op==='data'&&width===bytes.length&&fields.some(f=>(f.offset-16)*2===pos&&f.words*2===width))
    return writeBank(line,u,16+pos/2,bytes)
  return 2
}
function listening(port){
  return new Promise(resolve=>{
    const socket=createConnection({host:'127.0.0.1',port})
    socket.once('connect',()=>{socket.destroy();resolve(true)})
    socket.once('error',()=>resolve(false))
  })
}
export async function startRustOpcua(line,port,wire){
  const internal=wire?14840:port
  if(await listening(internal))throw Error('OPC UA 포트 사용 중 '+internal)
  const child=spawn(binary,['--line',String(internal),String(port)],{stdio:['pipe','pipe','inherit']})
  let gateway,stopped=false,failed
  const close=()=>{
    if(stopped)return
    stopped=true
    gateway?.close()
    child.stdin.end()
    child.kill()
  }
  child.on('error',e=>{failed=e})
  child.stdin.on('error',e=>{failed=e})
  child.once('exit',code=>{
    process.off('exit',close)
    if(!stopped){
      failed=Error('Rust OPC UA 종료 '+code)
      console.error(failed.message)
      gateway?.close()
    }
  })
  process.once('exit',close)
  createInterface({input:child.stdout}).on('line',row=>{
    if(stopped||!row.startsWith('VSF '))return
    try{child.stdin.write(JSON.stringify(dispatch(line,JSON.parse(row.slice(4))))+'\n')}
    catch(e){failed=e;close()}
  })
  try{
    for(let n=0;n<200;n++){
      if(failed)throw failed
      if(await listening(internal)){
        if(wire)gateway=await wire.listen('opcua',port,internal)
        console.log('Rust OPC UA opc.tcp://127.0.0.1:'+port+'/vsf')
        return close
      }
      await delay(50)
    }
    throw Error('OPC UA 준비 시간 초과')
  }catch(e){close();throw e}
}
