// DSH browser module. Uses the React instance provided by the host.
window.__ModuleLoader__.load({
  id: 'dsh-chat',
  factory: require => {
    const React = require('react')
    const { createElement: h, Fragment, useRef, useState, useLayoutEffect, useSyncExternalStore } = React
    const icons = {
      chat: 'M21 11.5a8.8 8.8 0 0 1-9 8.5 10 10 0 0 1-4-.8L3 21l1.6-4.7A8 8 0 0 1 3 11.5 8.8 8.8 0 0 1 12 3a8.8 8.8 0 0 1 9 8.5Z',
      standard: 'M4 7a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3ZM8 9l3 3-3 3m5 0h3',
    }
    function icon(name, size = 16) {
      return h('svg', { width:size, height:size, viewBox:'0 0 24 24', fill:'none', stroke:'currentColor',
        strokeWidth:1.8, strokeLinecap:'round', strokeLinejoin:'round', 'aria-hidden':true }, h('path',{d:icons[name]}))
    }

    const css = `
[data-dc-surface] {
  position:absolute;inset:0;pointer-events:none;background:var(--dsw-alias-bg-base,#fff);
}
body[data-ds-dark-theme] [data-dc-surface],html[data-ds-dark-theme] [data-dc-surface] {
  background:var(--dsw-alias-bg-base,#16181c);
}
[data-dc-surface] ~ [data-conversation-scroll],[data-dc-stage] {position:relative}
.dc-choice {
  --dc-ink:var(--dsw-alias-label-primary,#21252d);

  --dc-muted:var(--dsw-alias-label-secondary,#646b79);
  --dc-surface:var(--dsw-specific-input-major,#fff);
  --dc-blue:var(--dsw-alias-label-primary-bluish,#3964df);
  --dc-soft:color-mix(in srgb,var(--dc-ink) 6%,var(--dc-surface));
}
.dc-choice,.dc-choice * {box-sizing:border-box}
.dc-choice {
  position:absolute;z-index:5;inset-block-start:var(--dc-switch-y,6px);left:var(--dc-switch-x,50%);transform:translateX(-50%);
  width:max-content;max-width:calc(100% - 20px);display:flex;flex-direction:column;align-items:center;
  -webkit-app-region:no-drag;app-region:no-drag;pointer-events:none;
}
.dc-group {
  --dc-pad:3px;position:relative;display:grid;grid-template-columns:1fr 1fr;align-items:center;
  border-radius:999px;background:var(--dc-soft);padding:var(--dc-pad);
  box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dc-ink) 5%,transparent);
  pointer-events:auto;isolation:isolate;
}
.dc-thumb {
  position:absolute;top:var(--dc-pad);bottom:var(--dc-pad);left:var(--dc-pad);
  width:calc(50% - var(--dc-pad));border-radius:999px;background:var(--dc-surface);
  box-shadow:0 1px 4px #101b321a,0 0 0 .5px #0a1b3610;
  z-index:-1;
}
.dc-group[data-pick=standard] .dc-thumb {transform:translateX(100%)}

.dc-group button {
  display:inline-flex;justify-content:center;align-items:center;gap:6px;appearance:none;
  border:0;background:transparent;color:var(--dc-muted);font:inherit;font-weight:500;
  font-size:13px;line-height:20px;white-space:nowrap;border-radius:999px;cursor:pointer;
  padding:6px 14px;transition:background .15s,color .15s;user-select:none;
}
.dc-group button[aria-checked=true],.dc-group button:hover {color:var(--dc-ink)}
.dc-group button:focus-visible {outline:2px solid var(--dc-blue);outline-offset:2px}
.dc-status {
  font-size:12px;line-height:18px;color:var(--dc-muted);margin-top:7px;max-width:330px;text-align:center;
  background:var(--dc-surface);border-radius:10px;padding:4px 10px;pointer-events:auto;
}
.dc-status[data-error] {color:var(--dsw-alias-label-error,#b64236)}

@media (max-width:460px){.dc-group button{padding:5px 10px}}
@media (prefers-reduced-motion:reduce){.dc-group *{transition:none}}
`
    function useStore(store, select) {
      return useSyncExternalStore(
        React.useCallback(fn => store?.subscribe(fn) ?? (()=>{}), [store]),
        () => store ? select(store.getSnapshot()) : undefined,
      )
    }


    const DEMO_DIAGRAM = /* @demo-diagram */
    const DEMO_DOCUMENT = /* @demo-html */
    // @demo-modules

    // Reuse the conversation shell: only swap the content underneath its header.
    function apply(ctx) {
      const routes = installDemo(ctx)
      registerChatSettings(ctx,routes)
      const inspection=installBranchInspection(ctx)
      ctx.inject?.(['uiConversation'],registerChatSkillStats)
      // The header and body use the same per-session DSH store handle.
      // Subscribe through a session slot; creating a fresh store would miss tab changes.
      const tabs=new Map(),listeners=new Set()
      const viewSource={subscribe:fn=>{listeners.add(fn);return ()=>listeners.delete(fn)},getSnapshot:()=>tabs}
      function ViewSignal({sessionId,useStore:useHeader}){
        const view=useHeader(s=>s.view)
        useLayoutEffect(()=>{
          tabs.set(sessionId,view??'chat')
          listeners.forEach(fn=>fn())
        },[sessionId,view])
        useLayoutEffect(()=>()=>{tabs.delete(sessionId);listeners.forEach(fn=>fn())},[sessionId])
        return null
      }
      if(routes.native)ctx.slots.inject('conversation.session.header.actions',()=>{
        const store=ctx.slots.entriesOfSlot?.('conversation.session.header')?.[0]?.store
        if(store)return ctx.slots.register({name:'conversation.session.header.actions',id:'dsh-chat-view',store},ViewSignal)
      })
      // DSH passes the resident scroll body through its HOC error boundary.
      // Substitute the Views child BEFORE React mounts it. Retain the
      // native composer seat/ref; never force a second view into an unknown tree.
      function resident(node,id,view){
        if(!React.isValidElement(node))return null
        const inner=node.props.children
        if(node.props['data-conversation-scroll']!==undefined){
          if(!Array.isArray(inner)||inner.length!==2||inner[1]?.props?.['data-composer-seat']===undefined)return null
          const transcript=view==='chat'
          return inspection(React.cloneElement(node,{'data-dc-resident':view},
            transcript?null:inner[0],
            h('div',{key:'flow:'+id,'data-dc-flow':'',style:{display:transcript?'block':'none',width:'100%',flex:'1 0 auto',minHeight:0}}),
            // Keep Work's ref on the seat: inspector offsets include the editor and the live dock.
            React.cloneElement(inner[1],null,
              h(routes.Panel,{key:'chat:'+id,id,docked:true,transcript}),inner[1].props.children)),id)
        }
        const replaced=resident(inner,id,view)
        return replaced?React.cloneElement(node,null,replaced):null
      }
      function Frame({hero,children}) {
        const marker=useRef(null)
        const seat=useStore(routes.inline,s=>s)
        const [id,setId]=useState()
        useLayoutEffect(()=>{
          if(!routes.native)return
          const host=marker.current.closest('[data-conversation-content]')
          if(!host)return
          function read(){
            const value=host.dataset.conversationSession
            if(id&&id!==value&&routes.inline.getSnapshot()===marker.current)routes.inline.show(null)
            setId(value)
          }
          read()
          const watch=new MutationObserver(read)
          watch.observe(host,{attributes:true,attributeFilter:['data-conversation-session']})
          return ()=>watch.disconnect()
        },[id])
        const row=useStore(routes.native?(ctx.get?.('sessions')??ctx.sessions)?.list:undefined,s=>s.byId[id])
        useLayoutEffect(()=>{
          if(routes.native&&hero&&id&&row?.blank)return routes.restoreMode(id,marker.current)
        },[hero,id,row?.blank])
        const docked=!!(routes.native&&!hero&&row&&!row.blank&&row.projectionValues?.agentPreset==='dsh-chat')
        const view=useStore(viewSource,views=>views.get(id))??'chat'
        const chat=!!seat&&seat===marker.current&&(!routes.native||hero)
        useLayoutEffect(()=>{
          if(docked&&seat===marker.current)routes.inline.show(null)
        },[docked,seat])
        useLayoutEffect(()=>{
          const el=marker.current
          return ()=>{if(routes.inline.getSnapshot()===el)routes.inline.show(null)}
        },[])
        useLayoutEffect(()=>{
          if(!chat)return
          const host=marker.current.closest('[data-conversation-content]')
          const scroll=host?.querySelector('[data-conversation-scroll]')
          if(!scroll)return
          const old=scroll.inert
          scroll.inert=true
          host.dataset.dcInline=''
          return ()=>{scroll.inert=old;delete host.dataset.dcInline}
        },[chat])
        const active=docked?resident(children,id,view):null
        return h(Fragment,null,h('span',{ref:marker,hidden:true,'data-dc-layout-host':''}),
          chat?h(routes.Panel,{inline:true,id}):hero&&h(HeroAnchor,{chat:false,routes}),active??children,
          active&&h('style',null,'[data-dc-resident] [data-composer-card]{visibility:hidden!important;pointer-events:none!important;overflow:hidden!important;height:0!important;min-height:0!important;padding-block:0!important;border-block-width:0!important;margin-block:0!important}'),
          chat&&h('style',null,'[data-dc-inline] [data-conversation-scroll]{visibility:hidden!important;pointer-events:none!important}'))
      }
      // The host owns the row, activity indicator, gestures and context menu.
      function ChatMark({sessionId}){
        const chat=useStore(ctx.get('sessions').list,s=>{
          const row=s.byId[sessionId]
          return !row?.blank&&row?.projectionValues?.agentPreset==='dsh-chat'
        })
        return chat?h('svg',{'data-dc-chat-icon':'',width:15,height:15,viewBox:'0 0 24 24',
          fill:'none',stroke:'currentColor',strokeWidth:1.7,strokeLinecap:'round',strokeLinejoin:'round',
          'aria-label':'Chat',role:'img',style:{pointerEvents:'none',flex:'none'}},h('path',{d:'M21 11.5a9 8.5 0 0 1-9 8.5 11 11 0 0 1-4-.8L3 21l1.5-4.7A8.5 8.5 0 0 1 3 11.5a9 8.5 0 0 1 18 0ZM8 10h8m-8 4h5'})):null
      }
      if(routes.native)ctx.slots.inject('sidebar.session.row.leading',()=>
        ctx.slots.register({name:'sidebar.session.row.leading',id:'dsh-chat'},ChatMark))
      ctx.slots.inject('conversation.hero.frame', () =>
        ctx.slots.register({name:'conversation.hero.frame',id:'dsh-chat',order:10000},Frame))
    }
    return {name:'dsh-chat',inject:['slots','layout','remote','remote.agentPresets','remote.session','conversation','uiWorkspace','sessions','workspaces'],apply}
  },
})
