import {writeFileSync} from 'node:fs'
import {widths,parse,frame} from '../protocol.js'

const tab={type:'tab',id:'b5f0000000000000',label:'VSF · TCP 직접 통신',disabled:false,info:'npm run demo:tcp'}
const nodes=[tab]
function add(id,type,name,x,y,wires,props){
  nodes.push({id,z:tab.id,type,name,x,y,wires,...props})
}
function peer(msg,context,node){
  const session=msg._session || msg.status?._session
  const op=kind==='TR-01'
  const send=payload=>({_session:context.get('socket'),payload:Buffer.from(payload,'ascii')})
  if(msg.status){
    context.set('partial','')
    context.set('ready',false)
    context.set('socket',null)
    if(msg.status.fill!=='green')return
    if(!session?.id){node.error('TCP session missing');return}
    context.set('socket',session)
    if(op)return [send(frame('0001')),null]
    return
  }
  if(!msg._session){
    if(!context.get('socket'))return
    if(op)return context.get('ready')?[send(frame('9999')),null]:null
    return [send(kind==='HR'?'SCAN\r':'TRG\r'),null]
  }
  if(!session.id)return
  context.set('socket',session)
  let rest=(context.get('partial')||'')+Buffer.from(msg.payload).toString('latin1')
  const replies=[],results=[]
  try{
    while(rest.length){
      if(!op){
        const end=rest.indexOf('\r')
        if(end<0)break
        const raw=Buffer.from(rest.slice(0,end),'latin1').toString('utf8')
        rest=rest.slice(end+1)
        results.push({topic:kind==='HR'?'vsf/barcode':'vsf/vision',
          payload:{raw,value:kind==='HR'?raw:raw.split(',')[0]}})
        continue
      }
      if(rest.length<4)break
      const n=Number(rest.slice(0,4))
      if(!Number.isInteger(n)||n<20)throw Error('MID length')
      if(rest.length<=n)break
      if(rest[n]!=='\0')throw Error('MID terminator')
      const raw=rest.slice(0,n)
      rest=rest.slice(n+1)
      const mid=raw.slice(4,8)
      if(mid==='0002')replies.push(send(frame('0060')))
      else if(mid==='0005'&&raw.slice(20,24)==='0060')context.set('ready',true)
      else if(mid==='0061'){
        results.push({topic:'vsf/open-protocol',payload:{...parse(raw,kind),raw}})
        if(raw[11]!=='1')replies.push(send(frame('0062')))
      }else if(mid!=='9999')throw Error(raw)
    }
    if(rest.length>10000)throw Error('TCP buffer overflow')
    context.set('partial',rest)
  }catch(e){context.set('partial','');node.error(e.message)}
  return [replies,results]
}
for(const [i,kind] of ['TR-01','HR','VS'].entries()){
  const port=[4545,9101,9102][i], y=120+i*210
  const [input,status,inject,fn,out,debug]=Array.from({length:6},(_,j)=>'b5f00000000000'+i+j)
  add(input,'tcp in',kind+' TCP '+port,160,y,[[fn]],{server:'client',host:'127.0.0.1',port:String(port),datamode:'stream',datatype:'buffer',newline:'',topic:'',base64:false,trim:false,tls:''})
  add(status,'status',kind+' 연결 상태',160,y-55,[[fn]],{scope:[input]})
  add(inject,'inject',['Keep Alive · 8초','바코드 스캔','비전 검사'][i],160,y+55,[[fn]],{props:[{p:'payload'}],payload:'',payloadType:'date',repeat:i?'':'8',once:false,crontab:''})
  const func='const kind='+JSON.stringify(kind)+';\n'+(i?'':('const widths='+JSON.stringify(widths)+',pad=(n,w)=>String(n).padStart(w,"0");\n'+frame+'\n'+parse+'\n'))+'return ('+peer+')(msg,context,node)'
  add(fn,'function',['Open Protocol Rev 1','HR · CR 구분','VS · CR 구분'][i],465,y,[[out],[debug]],{func,outputs:2,libs:[],initialize:'',finalize:''})
  add(out,'tcp out',kind+' TCP 응답',755,y-28,[],{beserver:'reply',host:'',port:'',base64:false,end:false,tls:''})
  add(debug,'debug',['MID 0061','바코드','비전 판정'][i],755,y+28,[],{active:true,tosidebar:true,complete:'payload',targetType:'msg'})
}
writeFileSync(new URL('tcp-basic.json',import.meta.url),JSON.stringify(nodes,null,2)+'\n')
