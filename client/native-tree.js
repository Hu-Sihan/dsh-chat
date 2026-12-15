// DSH owns the conversation.view tab and navigation.
function branchView(sessions,choose){
  const links=referenceKit()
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
    async function jump(id){
      setBusy(true);setError('')
      try{await choose(sessionId,id,false);openView('chat','')}
      catch(e){setError(e.message)}
      finally{setBusy(false)}
    }
    // Leaf spans give every subtree its own lane, including unanswered prompts.
    const widths=new Map(),positions=new Map(),nodes=[],inactive=[],active=[]
    const lane=246,card=220,tall=80,gap=48
    for(const [id,n] of Array.from(graph.nodes).reverse()){
      widths.set(n.parentId,(widths.get(n.parentId)??0)+(widths.get(id)??1))
    }
    const width=(widths.get(null)??1)*lane
    let height=36
    positions.set(null,{x:width/2,y:0,left:0,bottom:height})
    const arrow=React.useId().replace(/[^a-zA-Z0-9_-]/g,'')
    function layout(parent){
      const p=positions.get(parent),siblings=graph.children.get(parent)??[]
      let left=p.left
      for(const [index,id] of siblings.entries()){
        const span=(widths.get(id)??1)*lane
        const x=left+span/2,y=p.bottom+gap
        positions.set(id,{left,x,y,bottom:y+tall})
        height=Math.max(height,y+tall)
        left+=span
        const on=selected.has(id)
        const edge=on?'active':'idle'
        ;(on?active:inactive).push(h('path',{key:id,'data-dc-edge':id,
          d:'M'+p.x+' '+p.bottom+'V'+(y-gap/2)+'H'+x+'V'+(y-3),
          stroke:'var(--dc-'+edge+')',strokeWidth:on?2:1.5,strokeDasharray:on?'none':'5 5',
          markerEnd:'url(#'+arrow+edge+')'}))
        const m=byId.get(id),current=id===graph.tip,user=graph.nodes.get(id).role==='user'
        const text=!m?'':user?m.content:m.blocks.filter(b=>b.type==='text').map(b=>b.text).join('')
        const label=user&&text.includes('attach://')?links.project(links.sentParts(text).body).value||'附件':text
        nodes.push(h('button',{key:id,type:'button','data-dc-node':id,'data-on-path':on?'yes':'no',
          style:{left:x-card/2,top:y,width:card,height:tall},title:label,'aria-current':current?'step':undefined,
          disabled:running||busy,onClick:()=>jump(id),onFocus:e=>{
            if(e.target.matches(':focus-visible')&&!drag.current)reveal(id)
          }},
          h('b',null,user?glyph('M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21a8 8 0 0 1 16 0'):icon('chat',14),user?'你':'Chat'),
          siblings.length>1?h('small',null,'分支 '+(index+1)+'/'+siblings.length):null,
          current?h('em',null,'当前位置'):null,h('span',null,label||'…')))
      }
    }
    layout(null)
    for(const id of graph.nodes.keys())layout(id)

    // Pan the entire scene, never the host scrollport or individual nodes.
    const root=useRef(null),scene=useRef(null),percent=useRef(null)
    const camera=useRef({x:0,y:0,z:1}),drag=useRef(null),moved=useRef(false)
    function move(x,y,z){
      camera.current={x,y,z}
      scene.current.style.transform='translate('+x+'px,'+y+'px) scale('+z+')'
      root.current.style.backgroundPosition=x+'px '+y+'px'
      root.current.style.backgroundSize=(24*z)+'px '+(24*z)+'px'
      percent.current.textContent=Math.round(z*100)+'%'
    }
    function zoom(z,x=root.current.clientWidth/2,y=root.current.clientHeight/2){
      const c=camera.current
      z=Math.max(.1,Math.min(2,z))
      move(x-(x-c.x)*z/c.z,y-(y-c.y)*z/c.z,z)
    }
    function reveal(id,center=false){
      const p=positions.get(id),{x,y,z}=camera.current
      const w=root.current.clientWidth,h=root.current.clientHeight-56
      const cx=p.x*z+x,cy=(p.y+tall/2)*z+y
      if(center||cx<card*z/2||cx>w-card*z/2||cy<tall*z/2||cy>h-tall*z/2)
        move(x+w/2-cx,y+h/2-cy,z)
    }
    function fit(initial=false){
      const w=root.current.clientWidth,h=root.current.clientHeight-56
      if(!w||h<=0)return
      const scale=Math.min(1,(w-32)/width,(h-40)/height)
      const z=Math.max(initial ? .72 : .01,scale)
      move((w-width*z)/2,(h-height*z)/2,z)
      if(initial&&scale<z&&graph.tip)reveal(graph.tip)
    }
    useLayoutEffect(()=>{
      const el=root.current
      const resize=new ResizeObserver(()=>fit(true))
      resize.observe(el)
      fit(true)
      const wheel=e=>{
        e.preventDefault()
        const rect=el.getBoundingClientRect()
        zoom(camera.current.z*Math.exp(-Math.sign(e.deltaY)*.12),e.clientX-rect.left,e.clientY-rect.top)
      }
      el.addEventListener('wheel',wheel,{passive:false})
      return ()=>{resize.disconnect();el.removeEventListener('wheel',wheel)}
    },[sessionId,width,height,graph.tip])
    function down(e){
      if(!e.isPrimary||e.button!==0||e.target.closest('[data-dc-tools]'))return
      const target=e.target.closest('[data-dc-node]')??root.current
      target.setPointerCapture(e.pointerId)
      moved.current=false
      drag.current={id:e.pointerId,x:e.clientX,y:e.clientY,view:camera.current}
    }
    function pan(e){
      const d=drag.current
      if(!d||d.id!==e.pointerId)return
      const dx=e.clientX-d.x,dy=e.clientY-d.y
      if(!moved.current&&Math.hypot(dx,dy)<4)return
      moved.current=true
      root.current.setAttribute('data-panning','')
      move(d.view.x+dx,d.view.y+dy,d.view.z)
    }
    function stop(e){
      if(drag.current?.id!==e.pointerId)return
      drag.current=null
      root.current.removeAttribute('data-panning')
    }
    function glyph(d){
      return h('svg',{width:16,height:16,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',
        strokeWidth:1.8,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},h('path',{d}))
    }
    function tool(label,action,child,ref){
      return h('button',{type:'button',title:label,'aria-label':label,onClick:action,ref},child)
    }
    return h('section',{'data-dc-tree':'',ref:root,'aria-label':'分支拓扑',onPointerDown:down,onPointerMove:pan,
      onPointerUp:stop,onPointerCancel:stop,onLostPointerCapture:stop,onClickCapture:e=>{
        if(moved.current&&e.detail&&e.target.closest('[data-dc-node]'))e.stopPropagation()
      }},
      h('style',null,treeStyle),
      h('div',{'data-dc-scene':'',ref:scene,style:{width,height}},
        h('svg',{width,height,'aria-hidden':true,fill:'none'},
          h('defs',null,['idle','active'].map(key=>h('marker',{key,id:arrow+key,
            markerWidth:10,markerHeight:10,refX:8,refY:5,orient:'auto',markerUnits:'userSpaceOnUse'},
            h('path',{d:'M0 0L9 5L0 10Z',fill:'var(--dc-'+key+')'})))),inactive,active),
        h('div',{'data-dc-root':''},glyph('M12 4v7M5 16v-5h14v5M3 16h4v4H3zM17 16h4v4h-4zM10 2h4v4h-4z'),'会话起点'),
        nodes),
      hasMore&&h('button',{'data-dc-tools':'',onClick:loadTree},'加载更早的分支'),
      error&&h('p',{role:'alert'},error),
      h('div',{'data-dc-tools':'',role:'group','aria-label':'画布视图'},
        tool('缩小',()=>zoom(camera.current.z/1.2),glyph('M5 12h14')),
        tool('恢复原始比例',()=>zoom(1),null,percent),
        tool('放大',()=>zoom(camera.current.z*1.2),glyph('M5 12h14M12 5v14')),
        h('i',{'aria-hidden':true}),
        tool('显示完整分支树',()=>fit(),glyph('M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5')),
        tool('定位当前节点',()=>reveal(graph.tip,true),glyph('M12 2v3m0 14v3M2 12h3m14 0h3M19 12a7 7 0 1 1-14 0 7 7 0 1 1 14 0M14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0'))))
  }
}
const treeStyle=`
[data-conversation-scroll]:has([data-dc-tree]){position:relative;overflow:clip!important;scrollbar-gutter:auto!important;margin-right:0}
[data-conversation-scroll]:has([data-dc-tree])>[data-composer-seat]{display:none!important}
[data-dc-tree]{
  --dc-active:#376cef;--dc-idle:#9ca5b6;--dc-dot:#80869632;
  --dc-surface:var(--dsw-alias-bg-base,#fafbfc);--dc-face:var(--dsw-specific-input-major,#fff);
  --dc-border:color-mix(in srgb,currentColor 16%,transparent);
  position:absolute;inset:0;overflow:clip;isolation:isolate;cursor:grab;user-select:none;touch-action:none;
  background-color:var(--dc-surface);background-image:radial-gradient(circle,var(--dc-dot) 1px,transparent 1.2px);
  font:inherit;color:inherit
}
[data-ds-dark-theme] [data-dc-tree]{--dc-active:#82aaff;--dc-idle:#646b79;--dc-dot:#a1a9bd27;--dc-surface:var(--dsw-alias-bg-base,#161618);--dc-face:var(--dsw-specific-input-major,#242427)}
[data-dc-tree] *{box-sizing:border-box}
[data-dc-scene]{position:absolute;left:0;top:0;transform-origin:0 0}
[data-dc-scene]>svg{position:absolute;inset:0;pointer-events:none;overflow:visible}
[data-dc-root],[data-dc-node],[data-dc-tools]{
  position:absolute;border:1px solid var(--dc-border);border-radius:14px;color:inherit;
  box-shadow:0 2px 6px #0000000a,0 5px 12px #00000006;background:var(--dc-face);font:inherit
}
[data-dc-root]{left:50%;transform:translateX(-50%);top:0;height:36px;padding:0 16px;border-radius:20px;display:flex;align-items:center;gap:8px;font-weight:600;font-size:13px;color:var(--dc-active);border-color:var(--dc-active)}
[data-dc-node]{
  display:grid;grid-template-columns:auto 1fr auto;grid-template-rows:17px 38px;gap:5px 9px;padding:9px 13px;
  text-align:left;cursor:pointer;appearance:none
}
[data-dc-node] b,[data-dc-node] small,[data-dc-node] em{display:flex;align-items:center;gap:5px;line-height:17px;white-space:nowrap;font-size:12px}
[data-dc-node] b{font-weight:600}
[data-dc-node] small{opacity:.65;font-size:11px}
[data-dc-node] em{grid-column:3;font-style:normal;color:var(--dc-active);font-size:11px;font-weight:600}
[data-dc-node] em:before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}
[data-dc-node] span{grid-column:1/-1;grid-row:2;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere;font-size:13px;line-height:19px;white-space:normal}
[data-dc-node][data-on-path=yes]{border-color:var(--dc-active);background:color-mix(in srgb,var(--dc-active) 10%,var(--dc-face))}
[data-dc-node][data-on-path=yes] b{color:var(--dc-active)}
[data-dc-node][aria-current]{box-shadow:0 0 0 3px color-mix(in srgb,var(--dc-active) 21%,transparent);background:color-mix(in srgb,var(--dc-active) 16%,var(--dc-face))}
[data-dc-node]:hover,[data-dc-tree] button:focus-visible{outline:2px solid var(--dc-active);outline-offset:2px}
[data-dc-node]:disabled{cursor:wait}
[data-dc-tree][data-panning],[data-dc-tree][data-panning] *{cursor:grabbing!important}
[data-dc-tools]{display:flex;align-items:center;gap:2px;bottom:16px;right:16px;padding:4px;border-radius:12px;cursor:default;box-shadow:0 3px 15px #0001}
[data-dc-tools] button,button[data-dc-tools]{display:grid;place-items:center;cursor:pointer;min-width:30px;height:30px;border-radius:8px;font:500 12px/1 system-ui;font-variant-numeric:tabular-nums;color:inherit}
[data-dc-tools] button{background:transparent;border:0}
[data-dc-tools] button:hover{background:var(--dc-border)}
[data-dc-tools] button:nth-child(2){width:50px}
[data-dc-tools] i{height:15px;width:1px;margin:0 3px;background:var(--dc-border)}
button[data-dc-tools],[data-dc-tree] [role=alert]{position:absolute;top:12px;bottom:auto;right:auto;left:12px;padding:5px 10px}
[data-dc-tree] [role=alert]{background:var(--dc-face);color:var(--dsw-alias-label-error,#e25959);top:40px}
`
