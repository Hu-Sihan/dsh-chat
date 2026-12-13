// Test-only client surface. Uses real React + host CSS, simulated RPCs and a
// contenteditable with the same slots and data attributes as InputBar.tsx.
(() => {
  const modules = window.__fixtureReact
  const React = modules.react
  const h = React.createElement
  const {ConversationRoot:C, HeroShell:H, InputBar:I}=window.__fixtureClasses
  const slotTypes = new Map()
  const cleanup = []
  const store = value => {
    const subs = new Set()
    return {
      getSnapshot:()=>value,
      subscribe: fn => {subs.add(fn); return ()=>subs.delete(fn)},
      set(v){value=v; for (const fn of subs) fn()},
    }
  }
  const list = store({byId:{}})
  const conversationStore={}
  const drafts={}
  const bindings = new Map()
  let currentId='session-1', delayMs=0, failure, projectionMs=0
  const selectCalls=[], notifications=[], submissions=[]
  const stopCalls=[], createCalls=[], forkCalls=[], promptCalls=[]
  let requests=0, branches=0
  const accepted=()=>({ok:true,value:{accepted:true}})

  // rc.5 publishes transient chunks between integer log positions, then
  // replaces them with one durable assistant message on settlement.
  function feedFor(id) {
    const source=store({revision:0,entries:[],hasMore:false,change:{kind:'replace',entries:[]}})
    let seq=0, turn=0, attempt, older=[]
    function publish(entries,change) {
      source.set({revision:source.getSnapshot().revision+1,entries,hasMore:older.length>0,change})
    }
    function append(type,data,order=++seq) {
      const transient=type==='assistant/live-chunk'
      const event={type,data,seq:order,time:Date.now()}
      if(type.endsWith('/message'))event.surfaceOp='append'
      const entry={type:transient?'transient':'event',event}
      publish([...source.getSnapshot().entries,entry],{kind:'append',entries:[entry]})
    }
    function start(text, requestId='request-'+(++requests)) {
      if(attempt)throw Error('Turn already running')
      const rpc={kind:'user',rpcId:requestId}
      const user={id:'u'+(++turn),role:'user',source:rpc,content:[{type:'text',text}]}
      const inbox={target:'next-turn',start:0}
      attempt={attemptId:'a'+turn,answer:'',reasoning:'',count:0}
      append('agent/inbox/spliced',{...inbox,inserted:[user],removedCount:0})
      append('turn/start',{turn})
      append('agent/inbox/spliced',{...inbox,inserted:[],removedCount:1})
      append('user/message',{...user,content:[{type:'text',text:text.replace(/^#chat:\w+\r?\n/,'')}]})
      append('step/start',{turn,step:1})
      update(id,{blank:false,running:true})
    }
    function chunk(text,kind='text'){
      const thinking=kind==='reasoning'
      attempt[thinking?'reasoning':'answer']+=text
      const chunk={type:kind+'-delta',index:thinking||!attempt.reasoning?0:1,text}
      append('assistant/live-chunk',{turn,step:1,attemptId:attempt.attemptId,chunk},seq+1-1/(++attempt.count+1))
    }
    function finish({reason='done',answer=attempt.answer,reasoning=attempt.reasoning,error='请求失败'}={}) {
      const {attemptId}=attempt
      const content=[]
      if(reasoning)content.push({type:'reasoning',text:reasoning})
      if(answer)content.push({type:'text',text:answer})
      const data={turn,step:1,stream:[]}
      if(content.length)data.message={id:attemptId,role:'assistant',content}
      if(reason==='stopped'&&content.length)data.interrupted=true
      const event={type:content.length?'assistant/message':'assistant/attempt',seq:++seq,time:Date.now(),data}
      if(content.length)event.surfaceOp='append'
      const entry={type:'event',event}
      const durable=source.getSnapshot().entries.filter(e=>e.type==='event')
      publish([...durable,entry],{kind:'settle-assistant',attemptId,entry})
      append('step/end',{turn,step:1})
      const ends={done:{kind:'completed'},stopped:{kind:'aborted',reason:{kind:'user'}},
        error:{kind:'error',error:{code:'UNKNOWN',message:error}}}
      append('turn/end',{turn,reason:ends[reason]})
      attempt=undefined
      update(id,{running:false})
    }
    function replace(entries) {
      older=[]
      turn=entries.filter(e=>e.event.type==='turn/start').length
      seq=entries.at(-1)?.event.seq??0
      attempt=undefined
      publish(entries,{kind:'replace',entries})
    }
    function pageFrom(firstTurn) {
      const all=source.getSnapshot().entries
      const offset=all.findIndex(({event})=>event.type==='turn/end'&&event.data.turn===firstTurn-1)+1
      older=all.slice(0,offset)
      const entries=all.slice(offset)
      publish(entries,{kind:'replace',entries})
      update(id,{hasMore:older.length>0})
    }
    async function loadOlder(){
      const entries=older
      older=[]
      publish([...entries,...source.getSnapshot().entries],{kind:'prepend',entries})
      update(id,{hasMore:false})
    }
    return {source,start,chunk,finish,replace,pageFrom,loadOlder}
  }
  const update = (id,patch={}) => {
    const old=list.getSnapshot().byId[id]
    const summary = {id, blank:true, cwd:'F:/fixture', ...old, ...patch,
       projectionValues:{...old?.projectionValues,...patch.projectionValues,
         agentPreset:patch.preset??patch.projectionValues?.agentPreset??old?.projectionValues?.agentPreset??'standard'}}
    delete summary.preset
    if(!bindings.has(id)){
      const state=store({draft:'', draftRev:0, phase:'plain', attachmentIds:[], occurrences:[],queue:[]})
      let writer
      const input={
        state, get snapshot(){return state.getSnapshot()},
        get draftSnapshot(){return {text:this.snapshot.draft,references:[],quotes:this.snapshot.quotes}},
        bindDraftPersistence(fn){writer=fn;return ()=>{if(writer===fn)writer=undefined}},
        persistCurrentDraft(){writer?.(this.draftSnapshot)},
        setDraft(text){
          state.set({...this.snapshot, draft:text, draftRev:this.snapshot.draftRev+1, occurrences:[]})
          this.persistCurrentDraft()
        },
        notify(level,text){ notifications.push({level,text}) },
        focus(){document.querySelector('[data-composer-input]')?.focus()},
        submit(){send(id)},
        captureInsertion(){return {start:this.snapshot.draft.length,end:this.snapshot.draft.length,rev:this.snapshot.draftRev}},
        insertText(text,span){this.setDraft(this.snapshot.draft.slice(0,span.start)+text+this.snapshot.draft.slice(span.end));return true}
      }
      input.actions=input
      const feed=feedFor(id)
      const session=Object.assign(store({sessionId:id,openState:'open',running:false,removed:false,
        hasMore:false,loadingOlder:false,pendingSubmissions:[],subagent:null,promptError:null}),{
        sessionId:id,loadOlder:feed.loadOlder,
        beginSubmission(){return {requestId:'request-'+(++requests),abandon(){}}},
        async prompt(content,mode,signal,requestId){
          promptCalls.push({id,content,mode,requestId})
          feed.start(content[0].text,requestId)
          return accepted()
        },
        async cancel(){stopCalls.push(id);feed.finish({reason:'stopped'});return accepted()},
      })
      const actions={setDraft:draft=>{drafts[id]=draft}}
      bindings.set(id,{sessionId:id,ctx:{sessionId:id},session,input,eventSource:feed.source,feed,actions})
    }
    const {session}=bindings.get(id)
    session.set({...session.getSnapshot(),...summary})
    list.set({byId:{...list.getSnapshot().byId,[id]:summary}})
  }
  function send(id){
    const input=bindings.get(id).input
    if(!input.snapshot.draft.trim())return
    submissions.push({id,text:input.snapshot.draft,preset:list.getSnapshot().byId[id].projectionValues.agentPreset})
    const text=input.snapshot.draft
    input.setDraft('')
    bindings.get(id).feed.start(text)
  }
  update(currentId)
  const modelCalls=[], modelById=new Map()
  function directoryFor(id){
    if(!modelById.has(id)){
      const state=store({status:'ready',current:{provider:'deepseek',model:'mock'},groups:[
        {id:'deepseek',models:[{id:'mock',reasoning:{defaultEffort:'high',efforts:[{id:'high',name:'高'},{id:'max',name:'最高'}]}}]}
      ]})
      modelById.set(id,{store:state,async load(){}, async select(value){
        modelCalls.push({...value})
        state.set({...state.getSnapshot(),current:value})
        return {ok:true,value}
      }})
    }
    return modelById.get(id)
  }
  const ctx={
    modelDirectories:{directoryFor},
    slots:{
      entriesOfSlot:name=>name==='conversation.session'?[{store:conversationStore}]:[],
      inject(_slot,fn){const dispose=fn(); if(typeof dispose==='function')cleanup.push(dispose);return dispose},
      register(entry,component){
        slotTypes.set(entry.name,{component,entry})
        return ()=>slotTypes.delete(entry.name)
      }
    },
    sessions:{
      list, binding:id=>bindings.get(id), retainInfo:id=>store({retainedBy:{mainView:id===currentId?1:0}}),
      async using(id,options,run){return run({binding:bindings.get(id)})},
      async create(opts){
        const id='branch-'+(++branches)
        createCalls.push({...opts,id})
        update(id,{preset:opts.agentPreset,cwd:opts.cwd})
        return id
      },
      async fork({sessionId,atSeq}){
        const id='branch-'+(++branches)
        forkCalls.push({id,sessionId,atSeq})
        const origin=list.getSnapshot().byId[sessionId]
        const prefix=bindings.get(sessionId).eventSource.getSnapshot().entries.filter(e=>e.event.seq<=atSeq)
        update(id,{blank:false,preset:origin.projectionValues.agentPreset,cwd:origin.cwd})
        bindings.get(id).feed.replace(prefix)
        return id
      },
    },
    uiWorkspace:{openSession(id){currentId=id;update(id)}},
    conversation:{input:{
      for:scope=>bindings.get(scope.sessionId).input,
      get:id=>bindings.get(id).input,
      shell:id=>bindings.get(id).input,
    }},
    remote:{agentPresets:{
      async select(id,target){
        selectCalls.push({id,target})
        const reason=failure
        failure=undefined
        if(delayMs)await new Promise(resolve=>setTimeout(resolve,delayMs))
        if(reason||!list.getSnapshot().byId[id]?.blank){
          const msg=reason||'session locked'
          return {ok:false,error:{message:msg,details:{reason:msg}}}
        }
        if(projectionMs)setTimeout(()=>update(id,{preset:target}),projectionMs)
        else update(id,{preset:target})
        return {ok:true,value:target}
      }
    }},
    effect(fn){const dispose=fn();if(typeof dispose==='function')cleanup.push(dispose);return dispose},
    inject(_names,fn){return fn(ctx)},
    get(name){return ctx[name]},
    on(){return ()=>{}}
  }
  window.__ModuleLoader__={load(def){
    const mod=def.factory(id=>{
      if(!modules[id]) throw Error('Missing fixture dependency '+id)
      return modules[id]
    })
    mod.apply(ctx)
  }}

  const anchor = (name,child) => h('div',{'data-slot':name,style:{display:'contents'}},child)
  // The rc.5 scoped slot renderer places a React class boundary between
  // the hero HOC and its scroll body. No extra DOM element is introduced.
  class HocContentBoundary extends React.Component {
    render(){return this.props.children}
  }
  function slot(name,props,children){
    const item = slotTypes.get(name)
    if(!item)return anchor(name,children??null)
    const inject=item.entry.inject?.(props.sessionId)??{}
    const actions=item.entry.store===conversationStore?bindings.get(props.sessionId).actions:undefined
    return anchor(name,h(item.component,{...props,...inject,actions},children))
  }
  const div=(className,...children)=>h('div',{className},...children)
  const chip=label=>h('button',{type:'button',className:'fixtureChip'},label)
  function App(){
    const id=currentId
    const summary=React.useSyncExternalStore(list.subscribe,list.getSnapshot).byId[id]
    const input=bindings.get(id).input
    const snapshot=React.useSyncExternalStore(input.state.subscribe,input.state.getSnapshot)
    const hero=summary.blank
    const phase=hero?'hero':'active'
    const editor=React.useRef(null)
    const seatRef=React.useRef(null)
    React.useLayoutEffect(()=>{
      const seat=seatRef.current
      const scroll=seat.parentElement
      const observer=new ResizeObserver(()=>{
        scroll.style.setProperty('--dsh-composer-height',seat.offsetHeight+'px')
        scroll.style.setProperty('--dsh-conversation-viewport-height',scroll.clientHeight+'px')
      })
      observer.observe(seat)
      observer.observe(scroll)
      return ()=>observer.disconnect()
    },[])
    React.useLayoutEffect(()=>{
      if(editor.current.textContent!==snapshot.draft)editor.current.textContent=snapshot.draft
    },[id,snapshot.draft])
    const sessionProps={sessionId:id,session:summary,inputActions:input,useInput:select=>select(snapshot),
      useSession:select=>select(summary),useSessions:select=>select(list.getSnapshot())}
    const head=div(H.root,div(H.stack,div(H.headline,h('span',{className:H.fishHitbox},h('svg',{viewBox:'0 0 34 26',width:34,height:26,'aria-hidden':'true'},
      h('path',{d:'M1 7C9 3 12 4 19 10C24 13 27 9 31 3L32 14C25 28 5 25 1 7Z',fill:'#466af5'}))),
      h('span',{className:H.titleGroup},h('span',{},'探索未至之境'),h('span',{className:H.previewBadge},'预览版'))),div(H.body)))
    const workspace=div(C.heroWorkspaceRow,chip('▱  dsh-chat  ⌄'),anchor('conversation.hero.workspace',null),
      anchor('conversation.hero.agentPreset',chip((summary.projectionValues.agentPreset==='dsh-chat'?'Chat':'标准')+'  ⌄')),
      div(C.heroOptions,slot('conversation.hero.options',sessionProps)))
    const placeholder='描述你想要构建的内容, / 调用指令, @ 文件或对话'
    const area=h('div',{className:I.scroll,'data-input-scroll':''},div(I.grow,h('div',{
      ref:editor,className:I.input,role:'textbox',contentEditable:true,suppressContentEditableWarning:true,
      'aria-multiline':'true','data-composer-input':'','data-placeholder':placeholder,'aria-label':placeholder,'data-phase':snapshot.phase,
      onInput:e=>input.setDraft(e.currentTarget.textContent),
      onKeyDown:e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();send(id)}},
      onCompositionStart:e=>e.currentTarget.setAttribute('data-composer-composing',''),
      onCompositionEnd:e=>e.currentTarget.removeAttribute('data-composer-composing'),
    }), !snapshot.draft&&h('div',{className:I.placeholder,'data-composer-placeholder':'','aria-hidden':'true'},placeholder)))
    const left=div(I.tools,h('button',{className:I.add,'aria-label':'命令','aria-haspopup':'listbox'},'＋'),
      h('input',{type:'file',multiple:true,hidden:true}),div(I.modes,anchor('conversation.input.permission',chip('仅可查看')),
        anchor('conversation.input.plan',chip('计划'))),slot('conversation.input.left',sessionProps))
    const sending=snapshot.phase==='sending'
    const stop=()=>bindings.get(id).session.cancel()
    const primaryStops=summary.running&&!sending&&!snapshot.draft.trim()
    const stopIcon=h('svg',{width:16,height:16,viewBox:'0 0 16 16'},h('rect',{x:3,y:3,width:10,height:10,rx:3,fill:'currentColor'}))
    const right=div(I.trailing,div(I.standardControls,slot('conversation.input.right',sessionProps),anchor('conversation.input.model',h('button',{className:'fixtureChip','aria-haspopup':'menu','aria-busy':false},'DeepSeek  ⌄'))),div(I.activity,anchor('conversation.input.activity',null)),
      !!summary.running&&!primaryStops&&h('button',{type:'button',className:I.primary,'aria-label':'停止生成',onClick:stop},stopIcon),
      h('button',{type:'button',className:I.primary,'data-sending':sending?'':undefined,'aria-busy':sending,'aria-label':primaryStops?'停止生成':'发送',
        disabled:!primaryStops&&(sending||!snapshot.draft.trim()),onMouseDown:e=>e.preventDefault(),onClick:primaryStops?stop:()=>send(id)},
        primaryStops?stopIcon:h('svg',{width:16,height:16,viewBox:'0 0 16 16'},h('path',{d:'M8 15V2M2 8L8 2L14 8',stroke:'currentColor',strokeWidth:2,fill:'none'}))))
    const bar=div(I.root+(hero?' '+I.hero:''),h('div',{tabIndex:-1,className:I.card,'data-composer-card':''},
      h('div',{className:I.overlayAnchor,'data-composer-overlay':''},slot('conversation.input.overlay',sessionProps)),anchor('conversation.input.attachments',null),
      area,div(I.row,left,right)),h('div',{className:I.dock,'data-composer-dock':''}))
    const seat=h('div',{ref:seatRef,className:C.composerSeat,'data-composer-seat':'','data-conversation-region':'composer'},
      anchor('conversation.composer',div(C.composerStack+(hero?' '+C.composerHero:''),hero&&head,hero&&workspace,anchor('conversation.composer.bar',bar))))
    const scroll=h('div',{className:C.scrollBody,'data-conversation-scroll':''},!hero&&div('fixtureRoom','对话中'),seat)
    return h('div',{className:C.root,'data-phase':phase},
      h('header',{className:C.header+(hero?' '+C.headerBlank:''),'data-window-drag':''},div(C.headerLeading),div(C.titleRow,hero?null:summary.displayTitle)),
      h('div',{className:C.body,'data-content-phase':phase,'data-conversation-content':'','data-conversation-session':id,
        'data-conversation-region':'chat',style:{'--dsh-conversation-column-width':'100vw'}},
        slot('conversation.hero.frame',{hero},h(HocContentBoundary,null,scroll))))
  }
  let root
  window.fixture={ctx,selectCalls,modelCalls,notifications,submissions,stopCalls,createCalls,forkCalls,promptCalls,drafts,
    mount(){root=modules['react-dom/client'].createRoot(document.getElementById('root'));root.render(h(App))},
    unmount(){root.unmount();for(const fn of cleanup.reverse())fn()},
    setSession(id,patch={}){currentId=id;update(id,patch)},
    start(question){bindings.get(currentId).feed.start(question)},
    chunk(text,kind){bindings.get(currentId).feed.chunk(text,kind)},
    finish(opts){bindings.get(currentId).feed.finish(opts)},
    history(turns,firstTurn=1){
      const feed=bindings.get(currentId).feed
      feed.replace([])
      for(const {question,...result} of turns){feed.start(question);feed.finish(result)}
      feed.pageFrom(firstTurn)
    },
    setPreset(preset){update(currentId,{preset})},
    setInput(patch){const input=bindings.get(currentId).input;input.state.set({...input.snapshot,...patch})},
    delay(ms){delayMs=ms},
    projectionDelay(ms){projectionMs=ms},
    failNext(reason='切换失败'){failure=reason},
    state(){const s=list.getSnapshot().byId[currentId];return {...s,preset:s.projectionValues.agentPreset,...bindings.get(currentId).input.snapshot}},
  }
})()
