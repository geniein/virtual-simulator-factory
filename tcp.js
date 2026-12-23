import net from 'node:net'
import {setTimeout as wait} from 'node:timers/promises'
import {catalog,linesFrom,reading} from './devices.js'

export function config(id,env){
  const role=env[id+'_ROLE']||'off'
  const host=env[id+'_HOST']
  const port=Number(env[id+'_PORT'])
  const eol=env[id+'_EOL']||'CR'
  const ending=new Map([['CR','\r'],['LF','\n'],['CRLF','\r\n']]).get(eol)
  const index=Number(env.VS_RESULT_INDEX||0)
  if(!['off','client','server'].includes(role)||!ending||!Number.isInteger(index)||index<0||
    (role!=='off'&&(!host||!Number.isInteger(port)||port<1||port>65535))||
    (role==='off'&&(host||env[id+'_PORT'])))
    throw Error(id+' TCP 설정 확인 (ROLE, HOST, PORT, EOL, VS_RESULT_INDEX)')
  return {role,host,port,eol,ending,index}
}

async function listen(host,port,handle){
  const server=net.createServer(handle)
  await new Promise((resolve,reject)=>server.once('error',reject).listen(port,host,resolve))
  return server.address().port
}

export async function startDevices(state,db,broadcast,env,publish=()=>{}){
  state.devices=[]
  if(db)await db.query(`CREATE TABLE IF NOT EXISTS device_results (
    seq bigserial PRIMARY KEY, device text NOT NULL, source text NOT NULL,
    received_at timestamptz DEFAULT now(), result jsonb NOT NULL)`)
  for(const item of catalog){
    const {id}=item
    const {role,eol,ending,index,...address}=config(id,env)
    if(role==='off')continue
    const endpoint=address.host+':'+address.port
    const d={...item,role,endpoint,eol,history:[],status:'연결 대기'}
    state.devices.push(d)
    const source=role+':'+endpoint
    if(db)d.history=(await db.query('SELECT result FROM device_results WHERE device=$1 AND source=$2 ORDER BY seq DESC LIMIT 10',[id,source])).rows.map(row=>row.result)
    function update(status){
      d.status=status
      broadcast()
    }
    let busy=false
    async function handle(socket){
      if(busy)return socket.destroy()
      busy=true
      const split=linesFrom(ending)
      socket.setKeepAlive(true,10000)
      socket.setTimeout(8000,()=>socket.destroy(new Error('연결 시간 초과')))
      const connected=()=>{
        socket.setTimeout(0)
        update('연결됨')
      }
      if(socket.connecting)socket.once('connect',connected)
      else connected()
      try{
        for await(const chunk of socket){
          for(const raw of split(chunk)){
            const event=reading(id,raw,index)
            if(db)await db.query('INSERT INTO device_results(device,source,result) VALUES ($1,$2,$3)',[id,source,event])
            publish(id==='HR'?'vsf/barcode':'vsf/vision','live',{...event,model:item.model})
            d.history=[event,...d.history.slice(0,9)]
            broadcast()
          }
        }
        update('연결 종료')
      }catch(error){
        console.error(id,error.message)
        update('오류 · '+(error.code||'수신 실패'))
      }finally{
        busy=false
        socket.destroy()
      }
    }
    if(role==='server')await listen(address.host,address.port,handle)
    else void (async()=>{
      while(true){
        await handle(net.connect(address))
        await wait(3000)
      }
    })()
  }
}
