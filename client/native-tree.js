// DSH owns the conversation.view tab and navigation.
function branchView(sessions,choose){
  return function Branches({branchSessionId:sessionId,openView,loadTree}){
    const binding=sessions.binding(sessionId)
    const source=binding?.eventSource
    const revision=useStore(source,s=>s.revision)
    const hasMore=useStore(binding?.session,s=>s.hasMore)
    React.useEffect(()=>{if(hasMore)void loadTree()},[sessionId,hasMore])
    const running=useStore(binding?.session,s=>s.running)
    const [busy,setBusy]=useState(false),[error,setError]=useState('')
    const graph=React.useMemo(()=>{
      const window=source?.getSnapshot()
      return branchGraph(window?.entries??[],nativeMessages()(window))
    },[source,revision])
    const selected=new Set(graph.path)
    const byId=new Map(graph.messages.map(m=>[m.id,m]))
    const root=useRef(null)
    useLayoutEffect(()=>{
      root.current?.querySelector('[aria-current=step]')?.scrollIntoView({block:'nearest'})
    },[sessionId])
    async function jump(id){
      setBusy(true);setError('')
      try{await choose(sessionId,id,false);openView('chat','')}
      catch(e){setError(e.message)}
      finally{setBusy(false)}
    }
    // Compact unary chains. Split at forks, joining each child to its parent.
    const rows=[],edges=[],stack=(graph.children.get(null)??[]).map(id=>[id,0,-1,0]).reverse()
    while(stack.length){
      const [id,depth,parentRow,parentDepth]=stack.pop()
      const kids=graph.children.get(id)??[],row=rows.length
      for(let i=kids.length-1;i>=0;i--)stack.push([kids[i],depth+(kids.length>1?1:0),row,depth])
      const m=byId.get(id)
      if(!m)continue
      const text=m.role==='user'?m.content:m.blocks.filter(b=>b.type==='text').map(b=>b.text).join('')
      const current=id===graph.tip,active=selected.has(id)
      const x=12+depth*22,y=row*56+28
      edges.push(h('path',{key:id,d:'M'+(12+parentDepth*22)+' '+(parentRow<0?0:parentRow*56+28)+' V'+y+' H'+x,
        fill:'none',stroke:active?'var(--blue)':'#9299a566',strokeWidth:active?2:1}))
      rows.push(h('li',{key:id,style:{paddingLeft:x+14},'data-on-path':active?'yes':'no'},
        h('button',{'data-dc-node':id,'aria-current':current?'step':undefined,title:text,
          disabled:running||busy,onClick:()=>jump(id)},
          h('b',null,m.role==='user'?'你':'Chat'),h('span',null,text||'…'),
          current?h('small',null,'当前位置'):kids.length>1?h('small',null,kids.length+' 条分支'):null)))
    }
    return h('section',{'data-dc-tree':'',ref:root,'aria-label':'分支拓扑'},
      h('style',null,treeStyle),h('h3',null,'分支'),
      h('p',null,'蓝色标记当前路径。选择中间消息后，从该处继续，原有分支仍保留。'),
      hasMore&&h('button',{onClick:loadTree},'加载更早的分支'),
      error&&h('p',{role:'alert'},error),
      h('ol',null,h('svg',{width:'100%',height:rows.length*56,'aria-hidden':true,style:{position:'absolute',inset:0,pointerEvents:'none'}},edges),rows))
  }
}
const treeStyle=`
[data-dc-tree]{--blue:var(--dsw-alias-label-primary-bluish,#5280ff);width:min(var(--dsh-chat-content-width,760px),calc(100% - 32px));margin:20px auto 40px;color:inherit;font:inherit}
[data-dc-tree] p{font-size:13px;opacity:.78}
[data-dc-tree] ol{position:relative;padding:0;list-style:none;overflow:auto}
[data-dc-tree] li{position:relative;height:56px;display:flex;align-items:center}
[data-dc-tree] li:before{content:"";position:absolute;margin-left:-18px;border-radius:50%;width:8px;height:8px;background:#989da8}
[data-dc-tree] li[data-on-path=yes]:before{background:var(--blue)}
[data-dc-node]{font:inherit;width:100%;min-width:180px;background:#8881;color:inherit;border:1px solid #8883;border-radius:12px;display:flex;align-items:center;gap:12px;padding:0 12px;height:44px;text-align:left;cursor:pointer}
[data-dc-node]:hover,[data-dc-node][aria-current]{border-color:var(--blue);background:color-mix(in srgb,var(--blue) 9%,transparent)}
[data-dc-node]:disabled{opacity:.7;cursor:wait}
[data-dc-node] b,[data-dc-node] small{white-space:nowrap;font-size:12px}
[data-on-path=yes] b,[data-dc-node] small{color:var(--blue)}
[data-dc-node] b{width:36px}
[data-dc-node] span{flex:1;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
`
