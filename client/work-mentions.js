// Use the registered Work menu and its trigger engine, but never track or
// pick on Work's live controller: its insertion events target Lexical.
function workMentions(ctx,frame,current,workspaces,sessions,kit,book,attachments){
  let close
  function start(request){
    close?.()
    const {workspace}=request
    const home=workspaces().find(item=>item.workspaceId===workspace)
    if(!home||workspace!==current())return
    const service=sessions()
    const main=(ctx.get?.('uiWorkspace')??ctx.uiWorkspace)?.mainReference?.sessionId
    const ids=home.sessionIds
    const entry=ctx.slots.entriesOfSlot?.('conversation.input.overlay')?.find(e=>e.options?.id==='slash-menu')
    if(!entry?.component)return
    const listed=service.list.getSnapshot().byId
    // History can be opened without a mounted Work editor. In that case
    // retain an existing regular session, never create or select a blank.
    const bound=[main,...ids].find(k=>k&&ids.includes(k)&&listed[k]?.origin!=='subagent'&&service.binding?.(k))
    const id=bound??ids.find(k=>listed[k]&&!listed[k].blank&&listed[k].origin!=='subagent')
    if(!id)return
    const lease=!bound&&service.retain?.(id,{source:'referenceCandidates'})
    if(lease)lease.ready.catch(()=>{if(close===request.dismiss)request.dismiss()})
    let menu
    try{
      const binding=service.binding?.(id)
      if(binding)menu=mount(request,service,id,binding,entry,lease)
      return menu
    }finally{if(!menu&&lease)lease.release()}
  }
  function mount(request,service,id,binding,entry,lease){
    const {workspace,editor}=request
    const live=(ctx.get?.('inputTriggers')??ctx.inputTriggers)?.sessionOf?.(binding.ctx)
    // rc.5 has no public enumeration API. Keep the version-specific read
    // here; older hosts continue to use the local suggestion provider.
    const roster=live?.deps?.roster
    if(!live?.menu||!roster?.sources||!live.constructor?.prototype?.track||
       !roster.sources('@').some(item=>item.name==='reference'))return
    const locale=ctx.get?.('locale')??ctx.locale
    const t=locale?.bind?.(entry.locale??'slash.menu')??(key=>key)
    const anchor=document.createElement('div')
    anchor.dataset.dcWorkMentions=''
    anchor.style.cssText='position:fixed;z-index:10000;height:0;pointer-events:auto'
    let draft,disposed=false,version=0
    const valid=()=>!disposed&&current()===workspace&&service.binding(id)===binding&&
      editor.isConnected&&frame.getClientRects().length&&editor.value===draft?.text&&
      editor.selectionStart===draft?.end&&editor.selectionEnd===draft?.end
    // Only references and plain text cross this adapter. Commands and
    // slash adjudication always remain with Work.
    const actx={bail(_,event,payload){
      if(!valid()||payload.span.draftRev!==version)return false
      const {start,end}=payload.span
      if(event==='slash/input-insert-reference'){
        const row=payload.reference
        const md=kit.convert(row)
        book(workspace).set(md,row)
        draft.apply({md,name:row.label,...attachments.metadata(row)},start,end)
        return true
      }
      if(event==='slash/input-insert-text'){
        draft.apply({text:payload.text,more:!!payload.continue},start,end)
        return true
      }
      return false
    }}
    const controller=new live.constructor({sessionId:id,actx,roster:{
      // The Work controller already warms sources and owns their lexicons.
      all:()=>[],
      sources:trigger=>trigger!=='@'?[]:roster.sources('@').map(src=>
        src.name!==attachments.name?src:{...src,candidates:(session,req)=>attachments.list(session,req,draft.files)})
    }})
    const root=require('react-dom/client').createRoot(anchor)
    function position(){
      const box=editor.closest('[data-dc-editor]')?.parentElement
      if(!box||!frame.getClientRects().length)return request.dismiss()
      const host=frame.getBoundingClientRect(),r=box.getBoundingClientRect()
      Object.assign(anchor.style,{top:host.top+r.top+'px',left:host.left+r.left+'px',width:r.width+'px'})
    }
    function dispose(){
      if(disposed)return
      disposed=true
      if(close===request.dismiss)close=undefined
      unsubscribe()
      controller.dispose()
      if(lease)lease.release()
      resize.disconnect()
      window.removeEventListener('resize',position)
      window.removeEventListener('scroll',position,true)
      editor.ownerDocument.removeEventListener('scroll',position,true)
      anchor.remove()
      queueMicrotask(()=>root.unmount())
    }
    const resize=new ResizeObserver(position)
    const unsubscribe=controller.menu.subscribe(()=>{
      const state=controller.menu.getSnapshot()
      request.visible(state.open)
      anchor.hidden=!state.open
      if(state.open)position()
    })
    close=request.dismiss
    anchor.hidden=true
    document.body.appendChild(anchor)
    resize.observe(frame)
    resize.observe(editor.closest('[data-dc-editor]')?.parentElement??editor)
    window.addEventListener('resize',position)
    window.addEventListener('scroll',position,true)
    editor.ownerDocument.addEventListener('scroll',position,true)
    root.render(h(entry.component,{
      menu:controller.menu,headers:controller.headers,t,
      onPick:(...args)=>valid()&&controller.pick(...args),
      onCrumb:(...args)=>valid()&&controller.pickCrumb(...args),
      onHover:(...args)=>valid()&&controller.hover(...args),
      onDismiss:request.dismiss
    }))
    return {
      dispose,
      update(next){
        draft=next
        if(!valid())return false
        controller.track(next.text,next.end,{tier:'plain'},++version)
        return true
      },
      key(key){
        if(!valid())return false
        const state=controller.menu.getSnapshot()
        if(!state.open)return false
        if(key==='enter'&&!state.highlight&&state.groups.some(g=>g.status==='pending'))return true
        return controller.arbitrate(key,false)!=='pass'
      }
    }
  }
  return {start,stop:()=>close?.()}
}
