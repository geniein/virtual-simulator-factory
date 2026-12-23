// Run the same wire vectors against stdio and TCP. TCP also checks new sessions.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import net from 'node:net'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import {decoder,frame,parse} from '../protocol.js'
import {linesFrom} from '../devices.js'

const tcp=process.argv.includes('--tcp')
const noAck=frame('0060').replace('0060001 ','00600011')
for(const kind of ['barcode','vision','tightening']){
  const child=spawn('plc/target/release/vsf-'+kind,tcp?['0','--managed']:['--pipe'])
  const op=kind==='tightening'
  const sockets=[]
  let error,diagnostic=''
  child.stderr.on('data',chunk=>{diagnostic=chunk.toString().slice(0,300)})
  child.on('error',e=>{error=e})
  child.stdin.on('error',e=>{error=e})
  async function wait(check){
    for(let i=0;i<300;i++){
      if(error)throw error
      if(check())return
      if(child.exitCode!=null)throw Error(kind+' exited '+child.exitCode+' '+diagnostic)
      await delay(10)
    }
    throw Error(kind+' timeout')
  }
  try{
    let ready=''
    if(tcp){
      child.stdout.on('data',chunk=>{ready+=chunk})
      await wait(()=>/^READY \d+\n/.test(ready))
    }
    async function open(){
      const stream=tcp?net.connect(Number(ready.split(' ')[1]),'127.0.0.1'):child.stdout
      if(tcp){
        sockets.push(stream)
        stream.on('error',e=>{error=e})
        await once(stream,'connect')
      }
      const split=op?decoder():linesFrom('\r')
      const rows=[]
      stream.on('data',chunk=>rows.push(...split(chunk)))
      return {send:bytes=>(tcp?stream:child.stdin).write(bytes),
        read:async()=>{await wait(()=>rows.length);return rows.shift()},
        close:()=>stream.destroy()}
    }
    const a=await open()
    if(op){
      const ack=frame('0062')
      a.send(frame('0001').slice(0,3))
      await delay(30)
      a.send(frame('0001').slice(3)+frame('0060')+frame('0060')+frame('0063')+frame('0063'))
      assert.equal((await a.read()).slice(4,8),'0002')
      const expect=async(mid,data)=>assert.equal(await a.read(),frame(mid,data).slice(0,-1))
      await expect('0005','0060')
      await expect('0004','006009')
      await expect('0005','0063')
      await expect('0004','006310')
      a.send(frame('0060').replace('0060001','0060002')+frame('8888')+noAck)
      await expect('0004','006097')
      await expect('0004','888899')
      await expect('0005','0060')
      const control=tcp?await open():a
      if(tcp){
        control.send(frame('0001'))
        assert.equal((await control.read()).slice(4,8),'0002')
      }
      async function command(mid,data='',error=''){
        control.send(frame(mid,data))
        assert.equal(await control.read(),frame(error?'0004':'0005',mid+error).slice(0,-1))
      }
      await command('0042')
      a.send(frame('9000','BLOCKED'))
      await expect('0004','900004')
      await command('0018','999','02')
      await command('0018','2','01')
      await command('0050','X'.repeat(26),'01')
      await command('0018','002')
      await command('0050','VIN-TEST'.padEnd(25))
      await command('0043')
      a.send(frame('9000','WRONG')+frame('9000','VIN-TEST|2500|1|1')+frame('9000'))
      await expect('0004','900008')
      await expect('0004','900003')
      const result=parse(await a.read(),kind)
      assert.deepEqual([result.vin,result.pset,result.target],['VIN-TEST','002',30])
      await command('0018','000')
      if(tcp)control.close()
      a.send(frame('9000','VIN1|NG=0')+frame('9000','VIN2|NG=0'))
      for(const vin of ['VIN1','VIN2'])assert.equal(parse(await a.read(),kind).vin,vin)
      a.send(frame('0063')+frame('0060')+frame('9000','bad vin')+frame('9000','VIN3|NG=0'))
      await expect('0005','0063')
      await expect('0005','0060')
      await expect('0004','900001')
      assert.equal(parse(await a.read(),kind).vin,'VIN3')
      a.send(frame('9000','VIN4')+ack+frame('9999'))
      await expect('0004','900001')
      await expect('9999','')
      if(tcp){
        a.close()
        const b=await open()
        b.send(frame('0060')+frame('0001')+frame('0060')+frame('9000','RECONNECTED'))
        assert.equal((await b.read()).slice(20),'006001')
        assert.equal((await b.read()).slice(4,8),'0002')
        assert.equal((await b.read()).slice(4,8),'0005')
        assert.equal(parse(await b.read(),kind).vin,'RECONNECTED')
        b.send(ack)
      }
    }else{
      const cmd=kind==='barcode'?'SCAN':'TRG'
      a.send('BAD\r\n'+cmd+' bad vin\r'+cmd.slice(0,1))
      assert.equal(await a.read(),'ER,BAD,01')
      assert.equal(await a.read(),'ER,'+cmd+',02')
      a.send(cmd.slice(1)+' VIN1|NG=0\r')
      const check=(s,vin)=>kind==='barcode'?assert.equal(s,vin):assert.equal(s.split(',')[1],vin)
      check(await a.read(),'VIN1')
      if(tcp){
        a.close()
        const b=await open()
        b.send(cmd+' VIN2\r')
        check(await b.read(),'VIN2')
      }
    }
    console.log('PASS',kind,tcp?'TCP + reconnect':'pipe')
  }finally{
    for(const s of sockets)s.destroy()
    child.kill()
  }
}
