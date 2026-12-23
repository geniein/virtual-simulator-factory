import {readFileSync,writeFileSync} from 'node:fs'
const basic=JSON.parse(readFileSync(new URL('tcp-basic.json',import.meta.url)))
const tab={id:'c5f0000000000000',type:'tab',label:'VSF · Open Protocol + TCP',disabled:false,
  info:'node-red-contrib-open-protocol 1.0.3 | npm run demo:tcp'}
const config={id:'c5f0000000000001',type:'op config',z:tab.id,name:'VSF 배포 라인',
  controllerIP:'127.0.0.1',controllerPort:'4545',keepAlive:8000,timeout:3000,retries:2,
  rawData:true,generic:false,linkLayer:'false',disablemidparsing:''}
const tool={id:'c5f0000000000002',type:'op node',z:tab.id,config:config.id,
  name:'배포 라인 · lastTightening',midGroup:'61',revision:'1',autoSubscribe:true,
  forwardErrors:true,customMid:'',customRevision:'',outputs:2,x:230,y:120,
  wires:[['c5f0000000000003'],['c5f0000000000004']]}
const debug=tool.wires.map(([id],i)=>({id,type:'debug',z:tab.id,
  name:i?'MID 0061 · 체결 결과':'구독 응답 / 오류',active:true,tosidebar:true,
  complete:'true',targetType:'full',x:650,y:85+i*70,wires:[]}))
// Use distinct node IDs so the original TCP-only example can coexist.
const text=basic.filter(n=>n.z && n.id.at(-2)!=='0')
const devices=JSON.parse(JSON.stringify(text).replaceAll('b5f00000000000','c5f00000000000'))
writeFileSync(new URL('tcp.json',import.meta.url),JSON.stringify([tab,config,tool,...debug,...devices],null,2)+'\n')
