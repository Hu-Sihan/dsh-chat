// Shared, deterministic reader for both the Host and the web client.
// Only cursor changes are extra events; all text still belongs to DSH.
export function branchGraph(entries,display=[]){
  const nodes=new Map(),preferred=new Map(),children=new Map()
  let tip=null,branched=false,missing=false
  function add(id,role,messageId){
    if(nodes.has(id))return
    nodes.set(id,{id,role,parentId:tip,messageId})
    if(!children.has(tip))children.set(tip,[])
    children.get(tip).push(id)
    preferred.set(tip,id)
    tip=id
  }
  function select(id){
    if(id!==null&&!nodes.has(id)){missing=true;return}
    tip=id
    branched=true
    for(let n=nodes.get(id);n;n=nodes.get(n.parentId))preferred.set(n.parentId,n.id)
  }
  for(const item of entries){
    const e=item.event??item,d=e.data
    if(e.type==='plugin:dsh-chat/path'&&e.ignorable===true&&d?.v===1)select(d.tip)
    if(e.surfaceOp!=='append')continue
    if(e.type==='user/message'&&d.source?.kind==='user')add('u:'+d.id,'user',d.id)
    if(e.type==='assistant/message'&&!d.message.content?.some(b=>b.type==='tool-call'))
      add('a:'+d.turn+':1','assistant',d.message.id)
  }
  // Live chunks have no committed message id yet.
  for(const m of display)if(!nodes.has(m.id)&&m.status==='streaming')add(m.id,m.role)
  const path=[]
  for(let n=nodes.get(tip);n;n=nodes.get(n.parentId))path.push(n.id)
  path.reverse()
  const next=new Map(path.map((id,i)=>[id,path[i+1]]))
  const messages=[]
  for(const m of display){
    const n=nodes.get(m.id)
    if(n)messages.push({...m,parentId:n.parentId,selectedChildId:next.get(m.id)})
    else if(m.status==='error'&&m===display.at(-1)&&tip===Array.from(nodes.keys()).at(-1)){
      const prev=messages.find(x=>x.id===tip)
      if(prev){prev.selectedChildId=m.id;messages.push({...m,parentId:tip})}
    }
  }
  function leaf(id){
    while(preferred.has(id))id=preferred.get(id)
    return id
  }
  return {nodes,children,tip,path,leaf,branched,missing,messages,rootMessageId:path[0]??null}
}
