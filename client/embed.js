// Both panels borrow the same surface and React root. Reparent only the
// surface; do not remount its radios, replay the thumb or clone the editors.
function HeroAnchor({chat,routes}) {
  const anchor=useRef(null)
  useLayoutEffect(()=>routes.attachHero(anchor.current,chat),[routes,chat])
  return h('span',{hidden:true,ref:anchor})
}
const nativeTitle='[class*="titleGroup"] > span:first-child, h2'
function sharedHero(frame, routes, focus, input, drafts, outline) {
  const surface=document.createElement('div')
  surface.dataset.dcSurface=''
  const controls=document.createElement('div')
  controls.style.display='contents'
  surface.appendChild(controls)
  let owner, root, geometry, observer, alignMounted
  function attach(anchor,chat) {
    const parent=anchor.closest(chat?'[data-dsh-mode=demo]':'[data-conversation-content]') ?? anchor.parentElement
    observer?.disconnect()
    owner=anchor
    parent.prepend(surface)
    root??=require('react-dom/client').createRoot(controls)
    root.render(h(ModeSwitch,{chat,routes,focus}))
    const card=parent.querySelector('[data-composer-card]')
    const title=parent.querySelector(nativeTitle)
    const unmountDraft=!chat ? drafts.mount(card) : null
    const detach=input.attach(chat,card)
    const unpaint=outline.attach(surface,card,chat)
    // Work stays mounted (inert) under the inline layout. Its layout box
    // remains authoritative even during a compositor transform.
    const nativeHost=chat?parent.closest('[data-conversation-content]'):null
    let observedCard
    function liveCard(){
      const next=nativeHost?.querySelector('[data-conversation-scroll] [data-composer-card]')
      if(next!==observedCard){
        if(observedCard)observer.unobserve(observedCard)
        if(next)observer.observe(next)
        observedCard=next
      }
      return next
    }
    let initialViewport
    function align() {
      if (owner!==anchor) return
      const host=parent.getBoundingClientRect()
      if (!host.width || !host.height) return
      if (!chat) {
        surface.style.removeProperty('--dc-switch-x')
        surface.style.removeProperty('--dc-switch-y')
        if (!card?.offsetWidth) {geometry=undefined;return}
        const box=card.getBoundingClientRect()
        const label=title?.getBoundingClientRect()
        const font=title && getComputedStyle(title)
        const inputStyle=getComputedStyle(card.querySelector('[data-composer-input],textarea')??card)
        const panel=getComputedStyle(card)
        const spec={radius:panel.borderRadius,curve:panel.getPropertyValue('corner-shape')||'round'}
        spec['image-radius']=panel.getPropertyValue('--dsw-radius-xl')||'20px'
        spec['text-left']=inputStyle.paddingLeft
        for (const name of ['text-autospace','text-spacing-trim','font-kerning','font-variant-east-asian','font-family','font-size','font-style','font-weight','line-height','letter-spacing',
            'font-stretch','font-feature-settings','font-variant-ligatures','word-spacing','color'])
          spec[name]=inputStyle.getPropertyValue(name)
        geometry={host,box,width:card.offsetWidth,label,spec,font:font && {fontWeight:font.fontWeight,fontSize:font.fontSize,lineHeight:font.lineHeight,fontFamily:font.fontFamily}}
        return
      }
      const doc=frame.contentDocument?.documentElement
      const viewport=frame.getBoundingClientRect()
      if (!doc || !viewport.width) return
      if (!geometry) {doc.removeAttribute('data-dc-aligned');return}
      const {host:origin,box,label}=geometry
      const native=liveCard()
      const current=native?.offsetWidth?native.getBoundingClientRect():null
      // DOMRect includes the entering scale; offsetWidth does not. Retain
      // subpixels when no transform is present to avoid a one-pixel seam.
      const layoutWidth=native?.offsetWidth||geometry.width
      const rect=current??box
      const width=Math.abs(rect.width-layoutWidth)<=0.5?rect.width:layoutWidth
      // Use the native viewport's centre and gutters. Avoid stale absolute
      // coordinates when the sidebar or the window changes width.
      initialViewport??=host
      const dx=host.left-initialViewport.left+(host.width-initialViewport.width)/2
      const dy=host.top-initialViewport.top+(host.height-initialViewport.height)/2
      const centre=r=>r.left+r.width/2+dx
      surface.style.setProperty('--dc-switch-x',centre(origin)-host.left+'px')
      surface.style.setProperty('--dc-switch-y',(origin.top+6-initialViewport.top)+'px')
      const set=(key,value)=>doc.style.setProperty('--dc-'+key,value+'px')
      set('card-x',(current?current.left+current.width/2:centre(box))-viewport.left)
      set('card-y',box.top+dy-viewport.top)
      set('card-width',Math.max(1,Math.min(width,viewport.width-24)))
      set('title-x',centre(label??box)-viewport.left)
      set('title-y',(label?.top??box.top-88)+dy-viewport.top)
      for (const [prop,value] of Object.entries(geometry.font??{})) doc.style.setProperty('--dc-'+prop,value)
      for (const [prop,value] of Object.entries(geometry.spec)) doc.style.setProperty('--dc-input-'+prop,value)
      doc.setAttribute('data-dc-aligned','')
      outline.paint()
    }
    alignMounted=chat?align:undefined
    observer=new ResizeObserver(align)
    observer.observe(parent)
    if (chat) observer.observe(frame)
    else if (card) observer.observe(card)
    align()
    return ()=>{
      unpaint()
      unmountDraft?.()
      detach()
      if(owner!==anchor) return
      owner=undefined
      alignMounted=undefined
      observer.disconnect()
      surface.remove()
    }
  }
  function dispose(){
    observer?.disconnect()
    surface.remove()
    if (root) queueMicrotask(()=>root.unmount())
  }
  return {attach,dispose,align:()=>alignMounted?.()}
}

// The native composer and Demo live in different documents. Only an empty
// shell crosses that boundary; neither editor is cloned, moved or scaled.
function composerMotion(frame, panelInfo, input, outline) {
  let running
  const standard='[data-conversation-content]:has(.dc-group[data-pick=standard]) [data-conversation-scroll]'
  const demo='[data-dc-welcome]'
  function view(chat) {
    const root=chat ? frame.contentDocument?.querySelector(demo) : document.querySelector(standard)
    const card=root?.querySelector(chat?'[data-dc-input]':'[data-composer-card]')
    if (!card || !card.getBoundingClientRect().width || (chat && !frame.getBoundingClientRect().width)) return
    const title=root.querySelector(chat?'[data-dc-title]':nativeTitle)
    return {root,card,title}
  }
  function cancel() { running?.abort() }
  async function switchTo(chat, navigate) {
    cancel()
    const source=view(!chat)
    if (!source || !source.card.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) return navigate()
    const controller=running=new AbortController()
    const {signal}=controller
    const animations=[]
    let unsubscribe
    const mask=document.createElement('style')
    function clean() {
      unsubscribe?.()
      unsubscribe=undefined
      window.removeEventListener('resize',cancel)
      input.land()
      mask.remove()
      outline.finish()
      for (const a of animations) a.cancel()
    }
    signal.addEventListener('abort',clean,{once:true})
    const play=(el,frames,duration,easing)=>{
      const a=el.animate(frames,{duration,easing,fill:'both'})
      animations.push(a)
      return a.finished
    }
    // Follow the path to the hero root. This includes the title, workspace
    // selector and narrow-screen controls without depending on hashed classes.
    // Reveal whole graphemes, not pixels. Keep the real text and the
    // reserved title width intact for accessibility and stable centring.
    function typeTitle(el,enter) {
      const node=el.firstChild
      if (node?.nodeType!==3 || !node.length) return
      const text=node.data
      const segments=Intl.Segmenter ? [...new Intl.Segmenter().segment(text)].map(s=>s.segment) : Array.from(text)
      const range=el.ownerDocument.createRange()
      const bounds=el.getBoundingClientRect()
      range.setStart(node,0)
      let index=0
      const frames=[{clipPath:'inset(0 100% 0 0)'}]
      for(const segment of segments) {
        index+=segment.length
        range.setEnd(node,index)
        const right=index===text.length?0:Math.max(0,bounds.right-range.getBoundingClientRect().right)
        frames.push({clipPath:'inset(0 '+right+'px 0 0)'})
      }
      if (!enter) frames.reverse()
      for(const keyframe of frames) keyframe.easing='steps(1,end)'
      return play(el,frames,enter?Math.min(450,Math.max(220,segments.length*30)):165,'linear')
    }
    function fade({root,card,title},enter) {
      const parts=[...card.children]
      for (let node=card;node!==root;node=node.parentElement)
        for (const sibling of node.parentElement.children) if (sibling!==node) parts.push(sibling)
      const shared=Object.values(input.targets(card,card.ownerDocument!==document)).filter(Boolean)
      const editor=card.querySelector('[data-dc-editor],[data-input-scroll]')
      if(editor) shared.push(editor)
      function visibleParts(el) {
        if (shared.includes(el) || el.matches('[data-composer-placeholder],[data-dc-files],[data-dc-ink]')) return []
        if (el===title) return [el]
        return (el.contains(title) || shared.some(node=>el.contains(node)) || getComputedStyle(el).display==='contents')
          ? [...el.children].flatMap(visibleParts) : [el]
      }
      return Promise.all(parts.flatMap(visibleParts).map(el=>{
        if (el===title) return typeTitle(el,enter)
        const visible={opacity:getComputedStyle(el).opacity}, hidden={opacity:0}
        return play(el,enter?[hidden,visible]:[visible,hidden],enter?150:110,enter?'ease-out':'ease-in')
      }))
    }
    try {
      mask.dataset.dcMotion='out'
      document.head.append(mask)
      await fade(source,false)
      if (signal.aborted || view(!chat)?.card!==source.card) return
      const start=outline.lift(source.card)
      input.lift(source.card,!chat)
      // Hide the incoming page before React commits, keeping it measurable.
      mask.dataset.dcMotion='box'
      mask.textContent=standard+',iframe[data-dsh-chat-demo]{opacity:0!important;pointer-events:none!important}'
      await navigate()
      const deadline=performance.now()+800
      // On first unpark the iframe can retain its narrow breakpoint for
      // one frame. Wait for stable bounds so the reveal cannot jump.
      let target,end
      for (;;) {
        await new Promise(requestAnimationFrame)
        if (signal.aborted || performance.now()>deadline) return
        target=view(chat)
        if (!target) { end=undefined; continue }
        const rect=outline.rect(target.card)
        if (end && ['left','top','width','height'].every(k=>end[k]===rect[k])) break
        end=rect
      }
      // A different route or viewport invalidates both measured rectangles.
      unsubscribe=panelInfo?.subscribe?.(()=>{
        if ((panelInfo.getSnapshot().activePanelId==='dsh-chat')!==chat) controller.abort()
      })
      window.addEventListener('resize',cancel)
      const arrival={top:end.top+'px',height:end.height+'px'}
      await Promise.all([play(outline.node,[start,arrival],260,'cubic-bezier(.22,.75,.22,1)'),
        ...input.move(target.card,chat,play)])
      await input.ready(target.card,signal)
      if (signal.aborted || view(chat)?.card!==target.card) return
      mask.dataset.dcMotion='in'
      input.land()
      const done=fade(target,true)
      mask.textContent=''
      outline.finish()
      await done
    } catch (error) {
      if (!signal.aborted && error.name!=='AbortError') throw error
    } finally {
      clean()
      if (running===controller) running=undefined
    }
  }
  return {switchTo,cancel}
}

// One local Demo document per DSH window. Reparent without navigating so
// drafts survive layout changes. DSH owns persisted conversations.
function installDemo(ctx,standalone) {
  const sinks=new Set()
  const active=new Map()
  let snapshot={sessions:[],activeId:null}
  const store={
    subscribe(fn){sinks.add(fn);return ()=>sinks.delete(fn)},
    getSnapshot:()=>snapshot,
  }
  const parking=document.createElement('div')
  parking.hidden=true
  const frame=document.createElement('iframe')
  const native=!standalone
  if(native)frame.dataset.dcNative=''
  frame.title='DeepSeek Chat'
  frame.dataset.dshChatDemo=''
  frame.style.cssText='border:0;width:100%;height:100%;display:block;min-height:0;flex:1'
  frame.setAttribute('allow',"clipboard-write; microphone 'self'")
  frame.referrerPolicy='no-referrer'
  frame.setAttribute('sandbox','allow-scripts allow-same-origin allow-downloads allow-popups allow-popups-to-escape-sandbox')
  let channel, next, disposed=false, routes, rpc, connecting
  const onReady=new Set()
  function post(message) {
    if(disposed)return
    if(!channel&&message.type==='native')next=message
    else channel?.postMessage(message)
  }
  function navigate(message) {
    if (!channel) next=message
    else post(message)
  }
  function theme(){
    const dark=document.body.hasAttribute('data-ds-dark-theme') ||
      document.documentElement.hasAttribute('data-ds-dark-theme')
    // Chromium paints an opaque canvas across mismatched frame schemes.
    frame.style.colorScheme=dark?'dark':'light'
    post({type:'theme',dark})
  }
  const observer=new MutationObserver(theme)
  let mounting
  async function gateway(){
    if(rpc)return rpc
    try{return rpc=await (mounting??=mountDemoRPC(ctx))}
    finally{mounting=undefined}
  }
  async function refresh(){
    if (!channel || disposed || connecting) return
    connecting=true
    try {
      await gateway()
      post({...await rpc.catalog(),type:'catalog'})
    } catch {
      post({type:'catalog',error:'未能连接 DSH 模型服务，请重新打开 Chat。',models:[],current:null})
    } finally {connecting=false}
  }
  async function reply(id,request){
    if(!Number.isSafeInteger(id)||active.has(id)) return
    const abort=new AbortController()
    active.set(id,abort)
    const send=event=>post({type:'event',id,event})
    try {
      if(!rpc) throw Error('模型服务尚未就绪')
      for await(const event of rpc.reply(request,abort.signal)) {
        if(abort.signal.aborted) return
        if(event.type==='decode'){
          const detail={name:event.name,data:event.data}
          frame.contentWindow?.dispatchEvent(new CustomEvent('dc-agent-decode',{detail}))
          let text=''
          try{text=await detail.task??''}catch{}
          if(!abort.signal.aborted)await rpc.decoded(event.ticket,text)
          continue
        }
        send(event)
        if(event.type==='finish'||event.type==='error') return
      }
      if(!abort.signal.aborted) throw Error('流式回复意外结束')
    } catch {
      if(!abort.signal.aborted) send({type:'error',message:'模型请求未完成，请检查连接后重试。'})
    } finally {active.delete(id)}
  }
  function onCommand({data:m}) {
    if(!m||disposed) return
    if(native&&m.type!=='sidebar'&&m.type!=='standard')return
    if(m.type==='sessions' && Array.isArray(m.sessions)) {
      shared.dock()
      if (!snapshot.activeId && m.activeId && !snapshot.sessions.some(s=>s.id===m.activeId) &&
          m.sessions.some(s=>s.id===m.activeId && s.workspaceId===snapshot.draftWorkspaceId))
        drafts.submitted(snapshot.draftWorkspaceId)
      snapshot={sessions:m.sessions,activeId:m.activeId,draftWorkspaceId:m.draftWorkspaceId}
      routes.onSessions(m)
      sinks.forEach(fn=>fn())
    } else if(m.type==='deleteFailed'||m.type==='moveFailed') {
      snapshot={...snapshot,error:m.type==='moveFailed'?'移动失败，请重试':'删除失败，请重试'}
      sinks.forEach(fn=>fn())
    } else if(!native&&m.type==='reply') void reply(m.id,m.request)
    else if(m.type==='abort') active.get(m.id)?.abort()
    else if(m.type==='standard') void routes.openStandard()
    else if(m.type==='sidebar') routes.toggleSidebar()
  }
  function ready(event) {
    if(disposed||event.origin!==location.origin||event.source!==frame.contentWindow||event.data?.type!=='dsh-chat:ready') return
    frame.contentDocument?.documentElement.setAttribute('data-dc-embedded','')
    channel?.close()
    const pair=new MessageChannel()
    channel=pair.port1
    channel.onmessage=onCommand
    frame.contentWindow.postMessage({type:'dsh-chat:connect'},event.origin,[pair.port2])
    theme()
    if(next) {post(next);next=undefined}
    for(const fn of onReady)fn()
    onReady.clear()
    void refresh()
  }
  function Panel({inline=false,id,docked=false,transcript=false}={}) {
    const ref=useRef(null)
    const empty=useStore(store,s=>!s.activeId)
    useLayoutEffect(()=>{
      const target=ref.current
      if (!target) return
      // moveBefore is state preserving in the bundled Chromium. Older
      // renderers use a positioned frame to avoid a document reload.
      let resize
      if (target.moveBefore && target.isConnected && frame.isConnected) {
        target.moveBefore(frame,null)
      } else if(docked){
        // Engines without moveBefore reload the document, never float it over Work.
        channel?.close()
        channel=undefined
        target.appendChild(frame)
      } else {
        const place=()=>{
          const r=target.getBoundingClientRect()
          Object.assign(parking.style,{position:'fixed',top:r.top+'px',left:r.left+'px',
            width:r.width+'px',height:r.height+'px',zIndex:'1'})
        }
        parking.hidden=false
        resize=new ResizeObserver(place)
        resize.observe(target)
        place()
      }
      // Child layout effects ran while the iframe was still parked.
      if(!docked)hero.align()
      theme()
      void refresh()
      return ()=>{
        frame.contentWindow?.dispatchEvent(new Event('dc-park'))
        resize?.disconnect()
        if(frame.parentElement===target && frame.isConnected && parking.isConnected){
          if(parking.moveBefore)parking.moveBefore(frame,null)
          else parking.appendChild(frame)
        }
        parking.hidden=true
      }
    },[])
    useLayoutEffect(()=>{
      if(native&&id)return routes.bind(id,docked,ref.current)
    },[id,docked])
    if(docked)return h('div',{'data-dsh-mode':'demo','data-dc-dock':'','data-transcript':String(transcript),
      style:{display:'flex',flexDirection:'column',flex:'none',height:'var(--dc-editor-height,110px)',boxSizing:'content-box',paddingTop:36,
        minHeight:0,width:'100%',position:'relative'}},
      h('div',{ref,'data-dc-stage':'',style:{position:'absolute',inset:'auto 0 0',display:'flex',flexDirection:'column',minHeight:0}}))
    return h('div',{'data-dsh-mode':'demo',style:{height:'100%',width:'100%',position:inline?'absolute':'relative',...(inline?{inset:0,zIndex:1}:{}),display:'flex',flexDirection:'column',flex:1,minHeight:0}},
      !docked && empty && h(HeroAnchor,{chat:true,routes}),
      h('div',{ref,'data-dc-stage':'',style:{flex:1,minHeight:0,display:'flex',flexDirection:'column'}}))
  }
  const refs=attachmentBridge(ctx,frame,()=>routes.currentWorkspace(),()=>rpc,()=>snapshot,id=>routes.open(id))
  const drafts=workspaceDrafts(ctx,frame,()=>routes.currentWorkspace(),refs)
  const shared=sharedInput(frame)
  const outline=composerOutline(frame)
  const motion=composerMotion(frame,(ctx.get?.('layout') ?? ctx.layout)?.panelInfo,shared,outline)
  routes=native?nativeChat(ctx,frame,post,refs,drafts,()=>rpc):standalone(ctx,{
    store,Panel,select:id=>navigate({type:'select',id}),create:(workspaceId,navigationId)=>navigate({type:'new',workspaceId,navigationId}),
    move:(id,workspaceId)=>post({type:'move',id,workspaceId}),
    rename:(id,title)=>post({type:'rename',id,title}),
    remove:id=>post({type:'delete',id}),
  })
  if(native)routes.Panel=Panel
  const hero=sharedHero(frame,routes,()=>post({type:'focus'}),shared,drafts,outline)
  routes.settings=async q=>(await gateway()).settings(q)
  routes.attachHero=hero.attach
  // The hero preference belongs to this installation, not to the session's
  // preset. Selecting a history entry or sending the draft never changes it.
  const modeKey='dsh-chat:new-mode:v1'
  let preference='work',choice=0
  if(native)try{if(localStorage.getItem(modeKey)==='chat')preference='chat'}catch{}
  routes.rememberMode=chat=>{
    if(!native)return
    ++choice
    preference=chat?'chat':'work'
    try{localStorage.setItem(modeKey,preference)}catch{}
  }
  routes.restoreMode=(id,marker)=>{
    if(preference!=='chat'||!marker)return
    const generation=choice
    let cancelled=false
    const current=()=>!cancelled&&!disposed&&choice===generation&&!routes.inline.getSnapshot()&&
      marker.isConnected&&marker.closest('[data-conversation-session]')?.dataset.conversationSession===id&&
      (ctx.get?.('uiWorkspace')??ctx.uiWorkspace)?.mainReference?.sessionId===id
    const restore=()=>{
      if(current())void routes.switchMode(true,current).catch(()=>{}) // Leave unsupported Work drafts intact.
    }
    if(channel)restore()
    else onReady.add(restore)
    return ()=>{cancelled=true;onReady.delete(restore)}
  }
  routes.switchMode=async (chat,restore)=>{
    const workspace=routes.currentWorkspace()
    refs.mentions.stop()
    const saved=chat?await refs.prepare():[]
    if(workspace!==routes.currentWorkspace()||(restore&&!restore()))return
    if(!chat){
      const detail={}
      const panel=frame.contentDocument?.querySelector('[data-dc-input]')
      frame.contentWindow?.dispatchEvent(new CustomEvent('dc-flush-images',{detail}))
      if(detail.ready){
        await detail.ready
        if(!panel?.isConnected || !frame.getClientRects().length) return
      }
    }
    const navigate=()=>{
      drafts.before(chat,saved)
      const result=chat?routes.newChat():routes.openStandard()
      if(!restore)routes.rememberMode(chat)
      return result
    }
    return restore?navigate():motion.switchTo(chat,navigate)
  }
  ctx.effect(()=>{
    const releaseRefs=refs.start()
    window.addEventListener('message',ready)
    observer.observe(document.body,{attributes:true,attributeFilter:['data-ds-dark-theme']})
    observer.observe(document.documentElement,{attributes:true,attributeFilter:['data-ds-dark-theme']})
    // Only the packaged, CSP-pinned diagram runtime can be installed.
    // The event accepts no code, URL or other input from the document.
    const loadDiagram=()=>{
      const doc=frame.contentDocument
      if(!doc||frame.contentWindow?.mermaid||!doc.documentElement.hasAttribute('data-dc-embedded'))return
      const script=doc.createElement('script')
      script.textContent=DEMO_DIAGRAM
      doc.head.append(script)
      script.remove()
    }
    frame.addEventListener?.('dc-load-diagram',loadDiagram)
    frame.srcdoc=DEMO_DOCUMENT
    parking.appendChild(frame)
    document.body.appendChild(parking)
    return ()=>{
      disposed=true
      routes.inline.show(null)
      routes.dispose?.()
      releaseRefs()
      motion.cancel()
      hero.dispose()
      window.removeEventListener('message',ready)
      observer.disconnect()
      for(const task of active.values()) task.abort()
      channel?.close()
      frame.removeEventListener?.('dc-load-diagram',loadDiagram)
      frame.remove()
      parking.remove()
    }
  })
  return routes
}

// One shared switch; the native header stays outside the swapped content.
function ModeSwitch({chat,routes,focus}) {
  const [error,setError]=useState('')
  const thumb=useRef(null)
  const previous=useRef(chat)
  useLayoutEffect(()=>{
    if (previous.current===chat) return
    previous.current=chat
    const slider=thumb.current
    if (!slider?.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    // Translate by one grid cell. Stretch only the pill, never its track or labels.
    const opts={duration:270,easing:'cubic-bezier(.35,0,.18,1)'}
    const anims=[slider.animate([
      {transform:chat?'translateX(100%)':'translateX(0%)'},
      {transform:'translateX(50%) scaleX(1.13) scaleY(.96)',offset:.5},
      {transform:chat?'translateX(0%)':'translateX(100%)'}
    ],opts)]
    for (const button of slider.parentElement.querySelectorAll('button')) {
      const active=button.getAttribute('aria-checked')==='true'
      const colors=['var(--dc-muted)','var(--dc-ink)']
      if(!active) colors.reverse()
      anims.push(button.animate({color:colors},{...opts,duration:210}))
      const glyph=button.querySelector('svg')
      if(active && glyph) anims.push(glyph.animate({transform:['scale(1)','scale(.9)','scale(1)']},opts))
    }
    return ()=>anims.forEach(a=>a.cancel())
  },[chat])
  async function choose(next) {
    setError('')
    try {
      if (next===chat) { routes.rememberMode(chat); if(chat) focus(); return }
      await routes.switchMode(next)
    } catch(e) { setError(e?.message||(next?'无法打开 Chat':'无法切回标准模式')) }
  }
  function option(next,name,label) {
    return h('button',{type:'button',role:'radio','aria-checked':chat===next,
      tabIndex:chat===next?0:-1,onClick:()=>choose(next),
      onKeyDown:event=>{
        if(!['Home','End','ArrowLeft','ArrowRight'].includes(event.key)) return
        event.preventDefault()
        void choose(event.key==='Home'||(event.key!=='End'&&!next))
      }},icon(name),label)
  }
  return h('div',{className:'dc-choice'},
    h('style',null,css),
    h('div',{className:'dc-group',role:'radiogroup','aria-label':'对话模式','data-pick':chat?'chat':'standard'},
      h('span',{ref:thumb,className:'dc-thumb','aria-hidden':true}),
      option(true,'chat','Chat'),option(false,'standard','Work')),
    error&&h('div',{role:'alert',className:'dc-status'},error))
}
