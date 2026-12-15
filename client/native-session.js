// DSH owns the Session, timeline, sidebar row and all row actions. The
// embedded UI owns a draft and a read-only transcript. Never replay a transcript into Session.prompt.
function nativeChat(ctx,frame,post,refs,drafts,rpc){
  const sessions=ctx.get?.('sessions')??ctx.sessions
  const ui=ctx.get?.('uiWorkspace')??ctx.uiWorkspace
  const state=id=>sessions.list.getSnapshot().byId[id]
  const home=id=>(ctx.get?.('workspaces')??ctx.workspaces).list.getSnapshot().items.find(w=>w.sessionIds.includes(id))?.workspaceId
  const listeners=new Set()
  let owner,attached,working,origin
  const inline={getSnapshot:()=>owner,subscribe(fn){listeners.add(fn);return ()=>listeners.delete(fn)},
    show(next){if(owner===next)return;owner=next;listeners.forEach(fn=>fn())}}
  const current=()=>attached?.id??ui.mainReference?.sessionId
  const currentWorkspace=()=>home(current())??null
  const open=id=>(ctx.get?.('workspaceNavigation')??ctx.workspaceNavigation)?.openSession?.(id)
  function newChat(){
    const id=ui.mainReference?.sessionId
    const host=[...document.querySelectorAll('[data-conversation-session]')].find(n=>
      n.dataset.conversationSession===id&&n.getClientRects().length&&n.querySelector('[data-dc-layout-host]'))
    if(!host||!state(id)?.blank||!home(id))throw Error('请先选择工作区并新建对话')
    inline.show(host.querySelector('[data-dc-layout-host]'))
  }
  function openStandard(){
    if(working)throw Error('正在发送')
    inline.show(null)
  }
  const preset=id=>state(id)?.projectionValues?.agentPreset
  async function select(id,value){
    const result=await ctx.remote.agentPresets.select(id,value)
    if(!result?.ok||result.value!==value)throw Error('未能切换会话预设')
  }
  async function decodeFiles(sessionId,workspace,grant){
    while(frame.isConnected){
      const item=await rpc().pool({op:'wait',sessionId,workspace,grant})
      if(!item)return
      if(item.type==='pending')continue
      if(item.type!=='decode')return
      const detail={name:item.name,data:item.data}
      frame.contentWindow.dispatchEvent(new CustomEvent('dc-agent-decode',{detail}))
      let text=''
      try{text=await detail.task??''}catch{}
      await rpc().decoded(item.ticket,text)
    }
  }
  let selecting=false
  const currentGraph=binding=>branchGraph(binding.eventSource.getSnapshot().entries)
  async function choose(id,target,follow){
    const binding=sessions.binding(id)
    if(attached?.id!==id||!binding||working||selecting||binding.session.getSnapshot().running)
      throw Error('会话已切换或正在回复')
    const graph=currentGraph(binding)
    if(!graph.nodes.has(target))throw Error('消息已变更')
    selecting=true
    try{
      await rpc().branch({op:'select',sessionId:id,target:follow?graph.leaf(target):target,expected:graph.tip})
      if(attached?.id!==id)throw Error('会话已切换')
    }finally{selecting=false}
  }
  const Tree=branchView(sessions,choose)
  async function send(m){
    const {id,workspace,text,model,locations}=m
    const binding=sessions.binding(id)
    const session=binding?.session
    const valid=()=>attached?.id===id&&sessions.binding(id)===binding&&home(id)===workspace&&state(id)
    if(!session||!valid()||!text.trim()||working||selecting||session.getSnapshot().running)throw Error('会话已切换或正在回复')
    const first=!!state(id).blank, previous=preset(id)??'standard'
    if(!first&&previous!=='dsh-chat')throw Error('这不是 Chat 会话')
    const abort=new AbortController()
    working=abort
    let changed=false,accepted=false,grant,editToken
    try{
      if(first&&previous!=='dsh-chat'){
        await select(id,'dsh-chat')
        changed=true
      }
      if(!valid()||first!==!!state(id).blank)throw Error('当前会话已变更')
      const selected=await ctx.remote.session.selectModel({sessionId:id,...model})
      if(!selected?.ok)throw Error('无法使用所选模型')
      const webSearch=m.webSearch===true
      if(locations.length||webSearch){
        grant=await rpc().pool(locations.length
          ? {op:'grant',sessionId:id,workspace,text,locations,webSearch}
          : {op:'search',sessionId:id,workspace,text})
        if(typeof grant!=='string'||!grant)throw Error(locations.length?'未能确认本次附件':'智能搜索接口未加载，请从托盘完全退出 DSH NEXT 后重新打开。')
        if(locations.length)void decodeFiles(id,workspace,grant).catch(()=>{})
      }
      if(!valid()||abort.signal.aborted||first!==!!state(id).blank)throw Error('本次发送已取消')
      if(m.edit){
        editToken=await rpc().branch({op:'edit',sessionId:id,target:m.edit,expected:currentGraph(binding).tip,text})
        if(!valid()||abort.signal.aborted)throw Error('会话已变更')
      }
      const conversation=ctx.get?.('conversation')??ctx.conversation
      const card=frame.contentDocument.querySelector('[data-dc-input]')
      if(first){
        const from=card.getBoundingClientRect(),outer=frame.getBoundingClientRect()
        origin={id,box:{left:from.left+outer.left,top:from.top+outer.top}}
      }
      const result=await conversation.sendSession(session,text,[],'queue',abort.signal,()=>{accepted=true})
      if(result?.kind==='success')accepted=true
      if(!accepted)throw Error('DSH 未接收这条消息')
    }catch(error){
      if(!accepted){
        origin=undefined
        if(editToken)await rpc().branch({op:'cancel',sessionId:id,target:m.edit,token:editToken}).catch(()=>{})
        if(grant)await rpc().pool({op:'revoke',sessionId:id,workspace,grant}).catch(()=>{})
        if(changed&&state(id)?.blank&&sessions.binding(id)===binding&&preset(id)==='dsh-chat')await select(id,previous)
        throw error
      }
    }finally{working=undefined}
    // An accepted native receipt is final, even if a disposed Work
    // editor can no longer clear its old projection.
    if(first){
      try{drafts.submitted(workspace,id)}catch{}
      refs.clearPaths(id)
    }
    return true
  }
  function handle(e){
    const m=e.detail
    if(m.op==='send')m.task=send(m)
    if(m.op==='version')m.task=choose(m.id,m.target,true)
    if(m.op==='turn'&&attached?.id===m.id&&attached.docked)m.task=attached.loadTurn(m.seq)
    if(m.op==='older'&&attached?.id===m.id)m.task=sessions.binding(m.id)?.session.loadOlder()
    if(m.op==='stop'&&attached?.id===m.id)m.task=sessions.binding(m.id)?.session.cancel()
  }
  function bind(id,docked,stage){
    const binding=sessions.binding(id)
    const session=binding?.session
    if(!session)return
    const feed=docked?binding.eventSource:null
    const project=nativeMessages()
    let tick
    const schedule=()=>{if(!tick)tick=requestAnimationFrame(sync)}
    const entry=attached={id,docked,loadTurn}
    const outline=()=>state(id)?.projectionValues?.turnOutline
    // Use only the older prefix. The loaded part of Work's outline can
    // contain inactive branches; only the visible Chat path may index it.
    function earlier(window,info){
      if(!window||!info.hasMore)return []
      const rows=outline(),head=window.entries[0]?.event?.seq
      if(!Array.isArray(rows)||!Number.isSafeInteger(head))return []
      const prefix=[]
      for(const row of rows){
        if(!Number.isSafeInteger(row?.seq)||row.seq<0||row.seq>=head)continue
        if(prefix.length&&row.seq<=prefix.at(-1).seq)continue
        prefix.push({seq:row.seq,prompt:typeof row.prompt==='string'?row.prompt.slice(0,150):'',
          response:typeof row.response==='string'?row.response.slice(0,280):''})
      }
      // A window may begin after turn/start but before its user message.
      const boundary=window.entries.find(({event})=>event.type==='turn/start'||event.type==='user/message')
      if(boundary?.event.type==='user/message')prefix.pop()
      return prefix
    }
    async function loadTurn(seq){
      if(!earlier(feed.getSnapshot(),session.getSnapshot()).some(row=>row.seq===seq))return
      while(attached===entry){
        const before=feed.getSnapshot(),first=before.entries[0]?.event?.seq
        if(first<=seq){
          const index=before.entries.findIndex(({event})=>event.seq===seq&&event.type==='turn/start')
          if(index<0)return
          for(let i=index+1;i<before.entries.length;i++){
            const {event}=before.entries[i]
            if(event.type==='turn/start')break
            if(event.type==='user/message'&&event.data.source?.kind==='user')return 'u:'+event.data.id
          }
          return
        }
        const info=session.getSnapshot()
        if(!info.hasMore||info.loadingOlder||paging)return
        await session.loadOlder()
        if(!(feed.getSnapshot().entries[0]?.event?.seq<first))return
      }
    }
    let paging=false
    async function older(){
      if(paging||attached!==entry)return
      paging=true
      try{
        while(attached===entry&&session.getSnapshot().hasMore){
          const before=feed.getSnapshot().revision
          await session.loadOlder()
          if(before===feed.getSnapshot().revision)break
        }
      }catch{}finally{paging=false}
    }
    const removeTab=feed?ctx.slots.register({name:'conversation.view',id:'dsh-chat-branches',
      order:45,label:()=>'分支',inject:sessionId=>({branchSessionId:sessionId,loadTree:older})},Tree):null
    const sync=()=>{
      tick=0
      if(attached!==entry)return
      const info=session.getSnapshot()
      const window=feed?.getSnapshot()
      const graph=window?branchGraph(window.entries,project(window)):undefined
      if(graph?.missing&&info.hasMore&&!info.loadingOlder)void older()
      post({type:'native',id,workspace:home(id),docked,running:!!info.running,
        earlierTurns:earlier(window,info),
        rootMessageId:graph?.missing&&info.hasMore?null:graph?.rootMessageId,messages:graph?.messages,hasMore:info.hasMore,loadingOlder:info.loadingOlder,
        selection:state(id)?.projectionValues?.modelSelection?.next})
    }
    const stopDrop=chatFileDrop(frame,()=>attached===entry&&ui.mainReference?.sessionId===id)
    const stop=session.subscribe(schedule)
    const stopFeed=feed?.subscribe(schedule)
    sync()
    const start=origin?.id===id&&docked?origin.box:null
    if(docked)origin=undefined
    const unpaint=docked?dockNative(frame,stage,start):null
    return ()=>{
      stop()
      stopDrop()
      stopFeed?.()
      removeTab?.()
      cancelAnimationFrame(tick)
      refs.mentions.stop()
      unpaint?.()
      if(attached===entry)attached=undefined
    }
  }
  frame.addEventListener?.('dc-native',handle)
  return {native:true,inline,currentWorkspace,newChat,openStandard,open,bind,
    onSessions(){},toggleSidebar:()=>ctx.get('layout').toggleSidebar(),
    dispose(){working?.abort();frame.removeEventListener?.('dc-native',handle)}}
}

// Size the editor inside Work's sticky/overlay seat. The transcript is
// a separate in-flow child of Work's scrollport, not a second scroller.
function dockNative(frame,stage,start){
  const panel=stage.parentElement
  const scroll=panel.closest('[data-conversation-scroll]')
  let editor,card,doc,animation,tick,disposed=false
  const resize=new ResizeObserver(schedule)
  const changes=new MutationObserver(schedule)
  // Popup positioning uses the available viewport, not the editor's own height.
  // Clip hit testing to the editor at rest so messages remain selectable.
  const popups=new MutationObserver(clip)
  function clip(){
    stage.style.clipPath=doc.querySelector('[role=listbox],[role=dialog],[role=tooltip]')?
      'none':'inset(max(0px, 100% - var(--dc-editor-height,110px)) 0 0)'
  }
  function schedule(){if(!disposed&&!tick)tick=requestAnimationFrame(layout)}
  function layout(){
    tick=0
    const next=frame.contentDocument?.querySelector('[data-dc-input]')
    if(!next)return
    if(next!==editor){
      if(editor)resize.unobserve(editor)
      editor=next
      doc=frame.contentDocument
      popups.disconnect()
      popups.observe(doc.body,{childList:true,subtree:true})
      clip()
      resize.observe(editor)
    }
    const target=scroll.querySelector('[data-composer-seat] [data-composer-card]')
    if(card!==target){
      if(card)resize.unobserve(card)
      card=target
      if(card)resize.observe(card)
    }
    const html=doc.documentElement
    html.toggleAttribute('data-dc-docked',true)
    html.toggleAttribute('data-dc-transcript',panel.dataset.transcript==='true')
    const footer=scroll.querySelector('[data-composer-dock]')
    const available=scroll.clientHeight-(footer?.offsetHeight||0)
    stage.style.height=Math.max(0,available)+'px'
    const frameBox=frame.getBoundingClientRect()
    const width=card?.getBoundingClientRect().width||Math.max(0,frameBox.width-32)
    html.style.setProperty('--dc-dock-width',width+'px')
    scroll.style.setProperty('--dc-dock-width',width+'px')
    const height=editor.offsetHeight
    if(height)panel.style.setProperty('--dc-editor-height',height+'px')
    if(start&&height&&frameBox.width){
      const to=editor.getBoundingClientRect()
      if(!matchMedia('(prefers-reduced-motion: reduce)').matches){
        const end=frame.getBoundingClientRect()
        animation=panel.animate([{transform:'translate('+(start.left-end.left-to.left)+'px,'+(start.top-end.top-to.top)+'px)'},
          {transform:'translate(0,0)'}],{duration:320,easing:'cubic-bezier(.22,.74,.18,1)'})
      }
      start=null
    }
  }
  changes.observe(scroll,{childList:true,subtree:true,attributes:true,attributeFilter:['data-transcript']})
  resize.observe(frame)
  resize.observe(scroll)
  resize.observe(panel.parentElement)
  frame.addEventListener('load',schedule)
  layout()
  return ()=>{
    disposed=true
    cancelAnimationFrame(tick)
    frame.removeEventListener('load',schedule)
    animation?.cancel()
    changes.disconnect()
    popups.disconnect()
    resize.disconnect()
    scroll.style.removeProperty('--dc-dock-width')
    doc?.documentElement.removeAttribute('data-dc-transcript')
    doc?.documentElement.removeAttribute('data-dc-docked')
  }
}
