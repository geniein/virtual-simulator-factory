import {validateFlow} from './flow-model.js'

export const W=190,H=104
export const key=e=>e.from+':'+e.to
export const blank=()=>({ids:[],wires:[]})
export const pick=id=>({ids:[id],wires:[]})
export function toggle(selection,kind,id,multi){
  if(!multi)return {...blank(),[kind]:[id]}
  const prev=selection[kind]
  return {...selection,[kind]:prev.includes(id)?prev.filter(x=>x!==id):[...prev,id]}
}
export function startHistory(graph){
  return {past:[],now:graph,future:[]}
}
export function history(h,action){
  if(action==='undo')return h.past.length?{past:h.past.slice(0,-1),now:h.past.at(-1),future:[h.now,...h.future]}:h
  if(action==='redo')return h.future.length?{past:[...h.past,h.now],now:h.future[0],future:h.future.slice(1)}:h
  if(action===h.now)return h
  return {past:[...h.past.slice(-79),h.now],now:action,future:[]}
}
export function remove(graph,{ids,wires}){
  return {nodes:graph.nodes.filter(n=>!ids.includes(n.id)),
    edges:graph.edges.filter(e=>!ids.includes(e.from)&&!ids.includes(e.to)&&!wires.includes(key(e)))}
}
export function connect(graph,from,to,replace){
  const edges=graph.edges.filter(e=>key(e)!==replace)
  if(from===to)throw Error('다른 설비를 선택하세요.')
  if(![from,to].every(id=>graph.nodes.some(n=>n.id===id)))throw Error('연결할 설비가 없습니다.')
  if(edges.some(e=>e.from===from&&e.to===to))throw Error('이미 연결된 설비입니다.')
  if(edges.length>=450)throw Error('연결선은 최대 450개입니다.')
  return {...graph,edges:[...edges,{...graph.edges.find(e=>key(e)===replace),from,to}]}
}
export function cutout(graph,ids){
  return {nodes:graph.nodes.filter(n=>ids.includes(n.id)),
    edges:graph.edges.filter(e=>ids.includes(e.from)&&ids.includes(e.to))}
}
// LAN HTTP deployments may lack randomUUID outside a secure context.
function newId(){
  return crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('')
}
export function insert(graph,part,point,wire){
  if(!part.nodes.length)throw Error('붙여넣을 설비가 없습니다.')
  const origin=bounds(part.nodes)
  const map=new Map(part.nodes.map(n=>[n.id,newId()]))
  const ports=new Set(graph.nodes.flatMap(n=>[n.vendor?.port,...(n.devices||[]).map(d=>d.port)]))
  const nodes=part.nodes.map(n=>({
    ...n,...(n.vendor&&ports.has(n.vendor.port)?{vendor:undefined}:{}),...(n.permitFrom?{permitFrom:map.get(n.permitFrom)??n.permitFrom}:{}),id:map.get(n.id),x:n.x-origin.x+point.x,y:n.y-origin.y+point.y,
    ...(n.devices?{devices:n.devices.map(d=>ports.has(d.port)?{...d,port:0}:d)}:{})
  }))
  const edges=part.edges.map(e=>({...e,from:map.get(e.from),to:map.get(e.to)}))
  let out={nodes:[...graph.nodes,...nodes],edges:[...graph.edges,...edges]}
  if(wire && nodes.length===1){
    out=connect(out,wire.from,nodes[0].id,key(wire))
    out=connect(out,nodes[0].id,wire.to)
  }
  return {graph:validateFlow(out),selection:{ids:nodes.map(n=>n.id),wires:[]}}
}
export function bounds(nodes){
  const x=Math.min(...nodes.map(n=>n.x)),y=Math.min(...nodes.map(n=>n.y))
  return {x,y,w:Math.max(...nodes.map(n=>n.x))+W-x,h:Math.max(...nodes.map(n=>n.y))+H-y}
}
export function area(nodes,a,b){
  const left=Math.min(a.x,b.x),top=Math.min(a.y,b.y),right=Math.max(a.x,b.x),bottom=Math.max(a.y,b.y)
  return nodes.filter(n=>n.x<right&&n.x+W>left&&n.y<bottom&&n.y+H>top).map(n=>n.id)
}
export function shift(graph,ids,dx,dy){
  if(!dx&&!dy)return graph
  return {...graph,nodes:graph.nodes.map(n=>ids.includes(n.id)?{...n,x:n.x+dx,y:n.y+dy}:n)}
}
export function arrange(graph,ids,axis){
  const list=graph.nodes.filter(n=>ids.includes(n.id)).sort((a,b)=>a[axis]-b[axis])
  const {x,y}=bounds(list)
  const order=new Map(list.map((n,i)=>[n.id,i]))
  return {...graph,nodes:graph.nodes.map(n=>order.has(n.id)?
    {...n,x:x+(axis==='x'?order.get(n.id)*(W+60):0),y:y+(axis==='y'?order.get(n.id)*(H+46):0)}:n)}
}
export function path(a,b){
  const d=Math.max(40,Math.abs(b.x-a.x)*.45)
  if(b.x>=a.x)return 'M'+a.x+' '+a.y+' C'+(a.x+d)+' '+a.y+' '+(b.x-d)+' '+b.y+' '+b.x+' '+b.y
  const mid=Math.abs(a.y-b.y)<H+30?Math.max(a.y,b.y)+H/2+28:(a.y+b.y)/2
  return 'M'+a.x+' '+a.y+' C'+(a.x+65)+' '+a.y+' '+(a.x+65)+' '+mid+' '+a.x+' '+mid+
    ' L'+b.x+' '+mid+' C'+(b.x-65)+' '+mid+' '+(b.x-65)+' '+b.y+' '+b.x+' '+b.y
}
