// The workspace tree only accepts real DSH sessions. Keep Demo identifiers
// entirely in the Demo store and route them through a root-scoped main panel.
function installChatSidebar(ctx, {store, Panel, select, create, rename, remove, move}) {
  const key = 'dsh-chat'
  const layout = () => ctx.get?.('layout') ?? ctx.layout
  const uiWorkspace = () => ctx.get?.('uiWorkspace') ?? ctx.uiWorkspace
  // DSH binds its native rightbar and reference owner to the currently
  // mounted conversation. A different main panel loses both bindings.
  let inlineHost=null,unbind
  const listeners=new Set()
  const inline={
    getSnapshot:()=>inlineHost,
    subscribe(fn){listeners.add(fn);return ()=>listeners.delete(fn)},
    show(host,signal){
      unbind?.();unbind=undefined
      if(signal&&host){
        const leave=()=>inline.show(null)
        signal.addEventListener('abort',leave,{once:true})
        unbind=()=>signal.removeEventListener('abort',leave)
      }
      if(inlineHost===host)return
      inlineHost=host
      listeners.forEach(fn=>fn())
    }
  }
  function currentHost(){
    if(layout()?.panelInfo.getSnapshot().activePanelId!=null)return
    const corner=document.querySelector('[data-conversation-header-corner],[data-sidebar-right-expand]')
    const root=corner?.closest('[data-phase]')??corner?.parentElement?.parentElement
    return root?.querySelector('[data-conversation-content][data-conversation-session] [data-dc-layout-host]')
  }
  let sequence=0, draft
  const currentBlank = row => row?.blank===true && row.retainedBy?.mainView>0
  // rc.5 shows a blank while it holds mainView. Release only that view,
  // never archive the session or erase its draft. clearMain also selects
  // the native panel, so restore Chat synchronously in the same turn.
  function releaseBlank(reference) {
    if (!reference) return
    const workspace=uiWorkspace()
    if (workspace?.mainReference!==reference || typeof workspace.clearMain!=='function') return
    if (!currentBlank(native?.getSnapshot().byId?.[reference.sessionId])) return
    try { workspace.clearMain() }
    finally { layout().selectPanel(key) }
    return true
  }
  function onSessions({navigationId,activeId,sessions}) {
    if (!draft || draft.navigationId!==navigationId || !activeId) return
    const {reference,workspaceId}=draft
    draft=undefined
    // While inline, the blank is the native header/rightbar owner. The row
    // mask below hides it as soon as a Chat conversation has been committed.
    if (inlineHost||layout().panelInfo.getSnapshot().activePanelId!==key) return
    if (sessions.some(s=>s.id===activeId && s.workspaceId===workspaceId)) releaseBlank(reference)
  }
  function navigate(change, historyId) {
    const host = layout()
    const seat=currentHost()
    // Switching between Chat histories is not a native workspace departure.
    if(seat&&seat===inlineHost){draft=undefined;return change?.()}
    const pending = host.beginNavigation?.()
    draft=undefined
    const reference=uiWorkspace()?.mainReference
    const commit = () => {
      if (pending?.aborted) return
      if(seat?.isConnected&&seat===currentHost()){
        inline.show(seat,pending)
        return
      }
      // Selecting the same Chat twice need not emit a new Demo snapshot.
      if (historyId && store.getSnapshot().sessions.some(s=>s.id===historyId) && releaseBlank(reference)) return
      host.selectPanel(key)
    }
    const result = change?.()
    return result?.then ? result.then(commit) : commit()
  }
  const open = id => navigate(id == null ? undefined : () => select(id), id)
  const workspaces = (ctx.get?.('workspaces') ?? ctx.workspaces)?.list
  const native = (ctx.get?.('sessions') ?? ctx.sessions)?.list
  // On a workspace service reload, restoreSelection can retain a new blank
  // even when no session was selected. Never reset an explicit navigation,
  // touch a previous selection or delete a session. The host aborts the
  // restoration signal on user navigation, including reusing the same id.
  const workspace=uiWorkspace()
  if (native?.subscribe && workspace?.clearMain && !workspace.mainReference &&
      workspace.selection?.getSnapshot && !workspace.selection.getSnapshot().sessionId && ctx.effect) ctx.effect(()=>{
    let done=false
    const finish=()=>{if(!done){done=true;unsub?.();unselect?.()}}
    const inspect=()=>{
      if(done) return
      const signal=workspace.restorationNavigation
      const ref=workspace.mainReference
      if(!ref && !signal?.aborted) return
      finish()
      if(!signal || signal.aborted || !ref || uiWorkspace()?.mainReference!==ref ||
         layout().panelInfo.getSnapshot().activePanelId!=null) return
      const id=ref.sessionId
      const row=native.getSnapshot().byId?.[id]
      if(!currentBlank(row) || row.running || row.retainedBy.mainView!==1) return
      const binding=(ctx.get?.('sessions')??ctx.sessions)?.binding?.(id)
      const input=binding && (ctx.get?.('conversation')??ctx.conversation)?.input?.for?.(binding.ctx)
      const state=input?.state?.getSnapshot()
      if(state?.draft!=='' || state.claim || state.attachmentIds?.length ||
         state.occurrences?.length || state.queue?.length || input.draftSnapshot?.quotes?.length ||
         (state.phase && state.phase!=='plain')) return
      if(workspace.mainReference===ref && !signal.aborted) workspace.clearMain()
    }
    // retain() publishes before replaceMain assigns mainReference.
    const schedule=()=>queueMicrotask(inspect)
    const unsub=native.subscribe(schedule)
    const unselect=workspace.selection?.subscribe?.(schedule)
    schedule()
    return finish
  })
  // In rc.5 this handle returns the existing singleton, not a new view.
  const workspaceView = () => ctx.slots.entriesOfSlot?.('sidebar.workspaces')?.[0]?.store?.create?.()
  const currentWorkspace = () => {
    const items=workspaces?.getSnapshot().items ?? []
    if (inlineHost||layout().panelInfo.getSnapshot().activePanelId===key) {
      const {activeId,sessions,draftWorkspaceId}=store.getSnapshot()
      const owner=activeId?sessions.find(s=>s.id===activeId)?.workspaceId:draftWorkspaceId
      return items.some(w=>w.workspaceId===owner)?owner:null
    }
    const current=Object.values(native?.getSnapshot().byId ?? {}).find(s=>s.retainedBy?.mainView>0)
    const owner=items.find(w=>w.sessionIds.includes(current?.id))
    return owner?.workspaceId ?? (!current && items.length===1 ? items[0].workspaceId : null)
  }
  function reveal(id) {
    if (!id) return
    const view=workspaceView()
    if (view?.actions?.setGroupExpanded) view.actions.setGroupExpanded(id,true)
    else {
      const header=Array.from(document.querySelectorAll('[data-row-key^="workspace:"]'))
        .find(node=>node.dataset.rowKey==='workspace:'+id)
      if (header?.getAttribute('aria-expanded')==='false') header.click()
    }
  }
  // Only ModeSwitch starts a Chat, using the workspace of the native blank.
  const newChat = () => navigate(()=>{
    const id=currentWorkspace()
    reveal(id)
    const navigationId=++sequence
    const reference=uiWorkspace()?.mainReference
    if (reference && currentBlank(native?.getSnapshot().byId?.[reference.sessionId]))
      draft={reference,workspaceId:id,navigationId}
    return create(id,navigationId)
  })
  const close = () => inlineHost?inline.show(null):layout().selectPanel(null)
  function openStandard() {
    if(inlineHost){draft=undefined;return close()}
    // startSession owns the navigation signal and returns to Conversation
    // after the requested blank is ready. Closing afterwards cancels it.
    const workspace = uiWorkspace()
    // Returning to this blank should not replace its editor or uploads.
    if (draft?.reference && workspace?.mainReference===draft.reference &&
        draft.workspaceId===currentWorkspace() &&
        currentBlank(native?.getSnapshot().byId?.[draft.reference.sessionId])) {
      draft=undefined
      return close()
    }
    if (!workspace?.startSession) return close()
    return workspace.startSession(currentWorkspace() ?? undefined, {agentPreset:'standard'})
  }

  const styles = `
.dc-sidebar {flex:none;min-width:0;box-sizing:border-box;
  --dc-side-fg:var(--dsw-alias-label-primary,currentColor);
  --dc-side-soft:color-mix(in srgb,var(--dc-side-fg) 7%,transparent);
  color:var(--dc-side-fg);font-size:13px;line-height:20px;-webkit-app-region:no-drag}
.dc-sidebar button {border:0;background:transparent;color:inherit;font:inherit;text-align:start;
  display:flex;align-items:center;gap:7px;min-width:0;min-height:29px;border-radius:8px;
  padding:4px 8px;cursor:pointer;box-sizing:border-box}
.dc-sidebar button:hover {background:var(--dc-side-soft)}
.dc-sidebar button:focus-visible {outline:2px solid var(--dsw-alias-label-primary-bluish,#597de6);outline-offset:-2px}
.dc-sidebar-row {display:flex;align-items:center;min-width:0;border-radius:8px;min-height:32px;
  margin:2px var(--dsh-sidebar-paint-inset,4px) 0;
  padding-inline-start:var(--dsh-workspace-indent,0px)}
.dc-sidebar-row .dc-open {flex:1;overflow:hidden;min-height:32px;
  padding-inline-start:calc(var(--dsh-sidebar-row-padding,12px) - var(--dsh-sidebar-paint-inset,4px))}
.dc-sidebar-row .dc-open svg {flex:none;color:var(--dsw-alias-label-secondary,#788198)}
.dc-sidebar-row:has([aria-current]) {background:color-mix(in srgb,var(--dc-side-fg) 9%,transparent)}
.dc-sidebar-row:has([aria-current]) svg {color:var(--dsw-alias-label-primary-bluish,#4264d3)}
.dc-sidebar-row .dc-open span {white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dc-sidebar-row.dc-controls {flex-wrap:wrap;gap:2px}
.dc-sidebar-row.dc-controls button {font-size:12px;padding:3px 6px}
.dc-destinations {display:flex;flex-direction:column;align-items:stretch;max-height:205px;overflow:auto}
.dc-destinations button {overflow-wrap:anywhere}
.dc-unassigned {font-weight:500;width:100%}
[role=tree]:has([data-dc-results]) [data-row-key=empty] {display:none}
.dc-sidebar-row .dc-more {padding:4px 7px;opacity:0}
.dc-sidebar-row:hover .dc-more,.dc-sidebar-row:focus-within .dc-more {opacity:1}
@media (hover:none){.dc-sidebar-row .dc-more {opacity:1}}
.dc-sidebar-row input {box-sizing:border-box;min-width:0;width:100%;border:1px solid currentColor;
  border-radius:7px;background:transparent;color:inherit;font:inherit;padding:3px 8px}
.dc-sidebar-row .dc-danger {color:var(--dsw-alias-label-error,#ca5151)}
.dc-sidebar [role=alert] {padding:4px 8px;color:var(--dsw-alias-label-error,#ca5151);overflow-wrap:anywhere}
`
  const glyph = path => h('svg', {width:15,height:15,viewBox:'0 0 24 24',fill:'none',
    stroke:'currentColor',strokeWidth:1.7,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},
    h('path',{d:path}))
  const chatIcon = glyph('M21 11.5a9 8.5 0 0 1-9 8.5 11 11 0 0 1-4-.8L3 21l1.5-4.7A8.5 8.5 0 0 1 3 11.5a9 8.5 0 0 1 18 0ZM8 10h8m-8 4h5')
  const titleOf = item => item.title==='default-workspace'?'默认工作区':item.title?.trim() || item.path?.split(/[\\/]/).filter(Boolean).at(-1) || item.workspaceId

  const time = value => typeof value==='number' ? value : Date.parse(value) || 0
  function Row({row,active,run,items}) {
    const [action,setAction]=useState(null)
    const title=row.title?.trim() || '新对话'
    const button=(label,onClick,className)=>h('button',{type:'button',className,onClick},label)
    const reset=()=>setAction(null)
    if(action==='rename') return h('div',{className:'dc-sidebar-row'},
      h('input',{'aria-label':'重命名 Chat 对话',autoFocus:true,defaultValue:title,maxLength:128,
        onFocus:e=>e.target.select(),onBlur:reset,onKeyDown:e=>{
          if (e.nativeEvent.isComposing) return
          if (e.key==='Escape') {e.stopPropagation();reset()}
          if (e.key==='Enter') {
            e.preventDefault()
            const next=e.currentTarget.value.trim()
            if (next && next!==title) rename(row.id,next)
            reset()
          }
        }}))
    if(action==='move') return h('div',{className:'dc-sidebar-row dc-destinations',
      onKeyDown:e=>{if(e.key==='Escape')reset()}},
      items.filter(w=>w.workspaceId!==row.workspaceId).map(w=>
        h('button',{key:w.workspaceId,type:'button',title:w.path,onClick:()=>{
          reset();move(row.id,w.workspaceId);reveal(w.workspaceId)
        }},titleOf(w))),
      row.workspaceId && button('移至未分组',()=>{reset();move(row.id,null)}),
      button('取消',reset))
    if(action) return h('div',{className:'dc-sidebar-row dc-controls',onKeyDown:e=>{if(e.key==='Escape')reset()},
      onBlur:e=>{if(!e.currentTarget.contains(e.relatedTarget))reset()}},
      action==='menu' && button('重命名',()=>setAction('rename')),
      action==='menu' && move && items.length>0 && button('移动到',()=>setAction('move')),
      action==='menu' ? button('删除',()=>setAction('confirm'),'dc-danger')
        : button('确认删除',()=>{reset();remove(row.id)},'dc-danger'),
      button('取消',reset))
    return h('div',{className:'dc-sidebar-row',role:'treeitem','aria-selected':active,'data-chat-id':row.id},
      h('button',{className:'dc-open',type:'button',title:'Chat · '+title,onClick:run(()=>open(row.id)),
        'aria-current':active?'page':undefined},chatIcon,h('span',{dir:'auto'},title)),
      rename && remove && h('button',{type:'button',className:'dc-more','aria-label':'管理对话：'+title,
        onClick:()=>setAction('menu')},'•••'))
  }
  // One owned anchor per gap between native rows. DSH retains ownership of
  // its DOM, ids, selection, pinning, drag handlers and workspace expansion.
  function Anchor({parent,before,children}) {
    const [host]=useState(()=>{
      const el=document.createElement('div')
      el.dataset.dcMount=''
      el.style.display='contents'
      return el
    })
    useLayoutEffect(()=>{
      if (before && before.parentElement!==parent) return
      if (host.parentElement!==parent || host.nextSibling!==before) parent.insertBefore(host,before)
    })
    useLayoutEffect(()=>()=>host.remove(),[host])
    return require('react-dom').createPortal(children,host)
  }

  function Sidebar({wide}) {
    const marker=useRef(null)
    const [expanded,setExpanded]=useState(true)
    const [error,setError]=useState('')
    const [version,refresh]=useState(0)
    const {sessions,activeId,error:storageError}=useStore(store,s=>s)
    const seat=useStore(inline,s=>s)
    const visible=useStore(layout().panelInfo,s=>s.activePanelId===key)||!!seat
    const registry=useStore(workspaces,s=>s)
    const byId=useStore(native,s=>s.byId)
    const prefs=useStore(workspaceView(),s=>s)
    const items=registry?.items ?? []
    const ids=new Set(items.map(w=>w.workspaceId))

    useLayoutEffect(()=>{
      const root=marker.current?.closest('[data-slot="sidebar"]')
      if(!root || !wide) return
      let handle
      const schedule=()=>{handle??=requestAnimationFrame(()=>{handle=undefined;refresh(v=>v+1)})}
      const observer=new MutationObserver(records=>{
        for(const m of records) {
          if(m.target.closest?.('[data-dc-mount],.dc-sidebar')) continue
          if(m.type==='attributes' || [...m.addedNodes,...m.removedNodes].some(n=>
            n.nodeType===1 && !n.matches('[data-dc-mount],.dc-sidebar'))) {schedule();break}
        }
      })
      observer.observe(root,{childList:true,subtree:true,attributes:true,attributeFilter:['aria-expanded','data-row-key']})
      root.addEventListener('input',schedule)
      schedule()
      return ()=>{observer.disconnect();root.removeEventListener('input',schedule);cancelAnimationFrame(handle)}
    },[wide])
    const run=task=>async e=>{
      e?.stopPropagation()
      setError('')
      try {await task()} catch {setError('无法打开 Chat')}
    }
    const renderRows=rows=>h('div',{className:'dc-sidebar dc-sidebar-rows','data-dc-results':''},
      rows.map(row=>h(Row,{key:row.id,row,active:visible&&activeId===row.id,run,items})))
    const unassigned=rows=>h('div',{className:'dc-sidebar'},
      h('button',{type:'button',className:'dc-unassigned','aria-expanded':expanded,
        onClick:()=>setExpanded(v=>!v)},expanded?'▾':'▸','未分组'),expanded&&renderRows(rows))

    const mounts=[]
    function attach(id,parent,before,children) {
      mounts.push(h(Anchor,{key:id,parent,before},children))
    }
    const root=wide && version ? marker.current?.closest('[data-slot="sidebar"]') : null
    const area=root?.querySelector('[data-sidebar-list-area]') ?? root?.querySelector('[data-slot="sidebar.workspaces"]')
    const tree=area?.querySelector('[role=tree]')
    const rows=[...sessions].sort((a,b)=>time(b.updatedAt)-time(a.updatedAt))
    const loose=rows.filter(r=>!ids.has(r.workspaceId))
    // Grouped and flat DSH trees share the same row keys. Ignore nested
    // workspace subtrees and place each chat before the next older session.
    function merge(section,account,local) {
      if(!local.length) return
      const pinned=new Set(registry?.pinnedSessionIds)
      const archived=new Set(registry?.archivedSessionIds)
      const gaps=new Map()
      const hosts=[]
      let overflow=null
      for(const child of section.children) {
        if(child.hasAttribute('data-dc-mount') || child.getAttribute('role')==='group') continue
        const row=child.hasAttribute('data-row-key')?child:child.querySelector('[data-row-key]')
        const rowKey=row?.dataset.rowKey
        if(rowKey?.startsWith('overflow:')) overflow=child
        if(!rowKey?.startsWith('session:')) continue
        const id=rowKey.slice(8)
        if(pinned.has(id)||byId?.[id]?.blank) continue
        hosts.push({child,id,stamp:time(byId?.[id]?.updatedAt)})
      }
      let cursor=0
      for(const chat of local) {
        while(cursor<hosts.length && !archived.has(hosts[cursor].id) &&
          (prefs?.orderBy==='manual'||hosts[cursor].stamp>=time(chat.updatedAt))) cursor++
        const gap=hosts[cursor]?.child ?? overflow
        if(!gaps.has(gap)) gaps.set(gap,[])
        gaps.get(gap).push(chat)
      }
      let index=0
      for(const [before,batch] of gaps) attach(JSON.stringify(['rows',account,index++]),section,before,renderRows(batch))
    }

    if(tree && prefs?.archivedFilter!=='only') {
      const headers=[...tree.querySelectorAll('[data-row-key^="workspace:"]')]
      const query=root.querySelector('[data-sidebar-workspace-header] input')?.value.trim().toLowerCase()
      if(query) {
        const matching=rows.filter(row=>row.title.toLowerCase().includes(query))
        if(matching.length) attach('search',tree,null,renderRows(matching))
      } else if(!headers.length && (prefs?.groupBy==='flat'||tree.querySelector('[data-row-key^="session:"]'))) {
        merge(tree,'flat',rows)
      } else {
        const groups=new Map()
        for(const row of rows) {
          const owner=ids.has(row.workspaceId)?row.workspaceId:''
          if(!groups.has(owner)) groups.set(owner,[])
          groups.get(owner).push(row)
        }
        for(const header of headers) {
          const id=header.dataset.rowKey.slice(10)
          const section=header.closest('[style*="--dsh-workspace-indent"]') ?? header.parentElement
          if(header.getAttribute('aria-expanded')==='true') merge(section,id,groups.get(id)??[])
        }
        if(loose.length && !headers.some(h=>h.dataset.rowKey==='workspace:'))
          attach('unassigned',tree,null,unassigned(loose))
      }
    }
    // Older hosts may not expose clearMain. Only mask the current blank
    // while a real Chat is visible; never match a session by title.
    const blank=visible && activeId && Object.values(byId??{}).find(currentBlank)
    const mask=blank ? '[data-slot="sidebar"] [data-row-key="'+CSS.escape('session:'+blank.id)+'"]{display:none!important}' : ''
    return h(React.Fragment,null,h('style',{ref:marker},styles+mask),
      wide && !tree && !registry && !!loose.length && unassigned(loose),
      (error||storageError) && h('div',{className:'dc-sidebar'},h('div',{role:'alert'},error||storageError)),
      mounts)
  }
  ctx.slots.inject('main', () => ctx.slots.register({name:'main',key},Panel))
  ctx.slots.inject('sidebar.footer.action', () =>
    ctx.slots.register({name:'sidebar.footer.action',id:key,order:-10},Sidebar))
  return {inline,Panel,open,currentWorkspace,newChat,close,openStandard,onSessions,toggleSidebar:()=>layout().toggleSidebar()}
}
