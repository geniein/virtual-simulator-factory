import {spawn,execFile} from 'node:child_process'
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Duplex} from 'node:stream'
import {promisify} from 'node:util'
import {once} from 'node:events'
import net from 'node:net'
import {PlcLink} from './link.js'

export async function boot({format,source},pipe=false){
  const dir=await mkdtemp(join(tmpdir(),'vsf-'))
  const file=join(dir,'program.'+format),ir=join(dir,'cpu.ir')
  let cpu,socket
  const close=()=>{socket?.destroy();cpu?.kill()}
  try{
    await writeFile(file,source)
    await promisify(execFile)('python3',['plc/compile.py',file,'-o',ir,'--symbols',ir+'.json'],{timeout:4000,maxBuffer:65536})
    cpu=spawn('plc/target/release/vsf-plc',[ir,pipe?'--pipe':'0'])
    const link=new PlcLink()
    link.symbols=JSON.parse(await readFile(ir+'.json','utf8'))
    const signal=AbortSignal.timeout(4000)
    const failed=new Promise((_,reject)=>{
      cpu.once('error',()=>reject(Error('Rust PLC 빌드 필요 · npm run build:plc')))
      cpu.once('exit',()=>reject(Error('PLC 기동 실패')))
      signal.addEventListener('abort',()=>reject(Error('PLC 응답 시간 초과')),{once:true})
    })
    cpu.stdin.on('error',()=>{})
    if(pipe)socket=Duplex.from({readable:cpu.stdout,writable:cpu.stdin})
    else{
      const port=await Promise.race([failed,new Promise(resolve=>{
        let buf=''
        cpu.stderr.on('data',chunk=>{
          buf+=chunk
          const found=buf.match(/127\.0\.0\.1:(\d+)\s/)
          if(found)resolve(Number(found[1]))
        })
      })])
      socket=net.connect({host:'127.0.0.1',port})
      socket.setTimeout(2000,()=>socket.destroy())
    }
    socket.on('error',()=>socket.destroy())
    socket.once('close',()=>cpu.kill())
    const ready=once(link,'image')
    link.attach(socket)
    await Promise.race([failed,ready])
    if(!link.image.online)throw Error('PLC 연결 실패')
    return {link,close,pid:cpu.pid,port:socket.remotePort,car:null,enabled:true,manual:0n}
  }catch(e){
    close()
    throw Error((e.stderr||e.message).trim().slice(0,240))
  }finally{await rm(dir,{recursive:true,force:true})}
}
