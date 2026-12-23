import {fields,bank,readField,writeField} from './plc/data.js'
import ua from 'node-opcua'
import {input,writeInput,ioMap} from './plc/io.js'

const {OPCUAServer,SecurityPolicy,MessageSecurityMode,Variant,DataType,VariantArrayType,AccessLevelFlag}=ua
export const namespaceURI='urn:vsf:assembly'

export function bindStations(space,line){
  const ns=space.registerNamespace(namespaceURI)
  const root=ns.addFolder(space.rootFolder.objects,{browseName:'VSF',nodeId:'s=VSF'})
  function tag(parent,prefix,name,type,get,array=false,set){
    const access=AccessLevelFlag.CurrentRead|(set?AccessLevelFlag.CurrentWrite:0)
    const dataType=DataType[type]
    ns.addVariable({componentOf:parent,browseName:name,nodeId:'s='+prefix+'.'+name,
      dataType:type,accessLevel:access,userAccessLevel:access,
      minimumSamplingInterval:100,valueRank:array?1:-1,...(array?{arrayDimensions:[64]}:{}),
      value:{...(set?{set:v=>{
        if(v.dataType!==dataType||v.arrayType!==VariantArrayType.Scalar)return ua.StatusCodes.BadTypeMismatch
        const code=set(v.value)
        return code===3?ua.StatusCodes.BadOutOfRange:code?ua.StatusCodes.BadInvalidState:ua.StatusCodes.Good
      }}:{}),get:()=>new Variant({dataType,value:get(),arrayType:array?VariantArrayType.Array:VariantArrayType.Scalar})}})
  }
  tag(root,'VSF','Running','Boolean',()=>!!line.running)
  tag(root,'VSF','Emergency','Boolean',()=>!!line.emergency)
  tag(root,'VSF','StationIds','String',()=>JSON.stringify([...line.units.keys()]))
  const folders=new Map()
  let previous
  function sync(){
    if(previous===line.units)return
    previous=line.units
    for(const [id,folder] of folders)if(!line.units.has(id)){
      ns.deleteNode(folder)
      folders.delete(id)
    }
    for(const [id,u] of line.units){
      const prefix='VSF.PLC.'+encodeURIComponent(id)
      if(folders.has(id)){
        folders.get(id).setDisplayName(u.name)
        continue
      }
      const folder=ns.addFolder(root,{browseName:id,displayName:u.name,nodeId:'s='+prefix})
      folders.set(id,folder)
      const unit=()=>line.units.get(id)
      const image=()=>unit().link.image
      const add=(...args)=>tag(folder,prefix,...args)
      add('AddressMap','String',()=>JSON.stringify(ioMap(line,unit())))
      for(let i=16;i<64;i++){
        add('Input'+i,'Boolean',()=>!!input(unit(),i,1),false,v=>writeInput(line,unit(),i,1,BigInt(v)))
      }
      for(let i=0;i<3;i++){
        add('Word'+i,'UInt16',()=>input(unit(),16+i*16,16),false,v=>writeInput(line,unit(),16+i*16,16,BigInt(v)))
      }
      for(const f of fields)add(f.name,f.type,()=>readField(bank(unit()),f),false,v=>writeField(line,unit(),f,v))
      add('Name','String',()=>unit().name)
      add('Online','Boolean',()=>!!image().online)
      add('VIN','String',()=>unit().car||'')
      add('Enabled','Boolean',()=>!!unit().enabled)
      add('Interlock','String',()=>line.blocked(unit())||'')
      add('Fault','String',()=>image().fault||'')
      add('SignOffReady','Boolean',()=>!!unit().signOffReady)
      add('Transfer','Boolean',()=>!!image().Q?.[unit().output])
      for(const k of ['I','Q'])add(k,'Boolean',()=>Array.from({length:64},(_,i)=>!!image()[k]?.[i]),true)
    }
  }
  sync()
  line.on('state',sync)
  return ()=>line.off('state',sync)
}

export async function startOpcua(line,port=4840,wire){
  const server=new OPCUAServer({host:'127.0.0.1',hostname:'127.0.0.1',port:wire?14840:port,resourcePath:'/vsf',
    ...(wire?{advertisedEndpoints:['opc.tcp://127.0.0.1:'+port+'/vsf']}:{}),
    securityPolicies:[SecurityPolicy.None],securityModes:[MessageSecurityMode.None],allowAnonymous:true})
  await server.initialize()
  const detach=bindStations(server.engine.addressSpace,line)
  try{await server.start()}catch(e){detach();throw e}
  let gateway
  try{if(wire)gateway=await wire.listen('opcua',port,14840)}
  catch(e){detach();await server.shutdown(0);throw e}
  console.log('opc.tcp://127.0.0.1:'+port+'/vsf')
  return async()=>{gateway?.close();detach();await server.shutdown(0)}
}
