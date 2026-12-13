// DSH browser module. Uses the React instance provided by the host.
window.__ModuleLoader__.load({
  id: 'dsh-chat',
  factory: require => {
    const React = require('react')
    const { createElement: h, Fragment, useRef, useState, useLayoutEffect, useEffect, useSyncExternalStore } = React
    const CHAT = 'dsh-chat'
    const STANDARD = 'standard'
    const projection = session => session?.projectionValues?.agentPreset
    const icons = {
      chat: 'M21 11.5a8.8 8.8 0 0 1-9 8.5 10 10 0 0 1-4-.8L3 21l1.6-4.7A8 8 0 0 1 3 11.5 8.8 8.8 0 0 1 12 3a8.8 8.8 0 0 1 9 8.5Z',
      standard: 'M4 7a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3ZM8 9l3 3-3 3m5 0h3',
      skills: 'M10 3c0 5 2 8 7 9-5 1-7 4-7 9-1-5-3-8-8-9 5-1 7-4 8-9ZM19 2v6m-3-3h6m-3 11v4m-2-2h4',
      thought: 'M8 17c0-3-4-4-4-8a7.5 7.5 0 1 1 15 0c0 4-4 5-4 8H8Zm1 4h5M9 9l2.5 2.5L14 9m-2.5 2.5V17',
      down: 'm6 9 6 6 6-6',
    }
    function icon(name, size = 16) {
      return h('svg', { width:size, height:size, viewBox:'0 0 24 24', fill:'none', stroke:'currentColor',
        strokeWidth:1.8, strokeLinecap:'round', strokeLinejoin:'round', 'aria-hidden':true }, h('path',{d:icons[name]}))
    }

    const css = `
[data-dsh-mode] {
  --dc-ink:var(--dsw-alias-label-primary,#21252d);
  --dc-edge:var(--dsw-alias-border-l2,#dde1e9);
  --dc-muted:var(--dsw-alias-label-secondary,#646b79);
  --dc-surface:var(--dsw-specific-input-major,#fff);
  --dc-blue:var(--dsw-alias-label-primary-bluish,#3964df);
  --dc-soft:color-mix(in srgb,var(--dc-ink) 6%,var(--dc-surface));
}
.dc-choice,.dc-choice *,.dc-tools,.dc-tools * {box-sizing:border-box}
.dc-choice {
  position:absolute;z-index:5;inset-block-start:6px;left:50%;transform:translateX(-50%);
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
  transition:transform 230ms cubic-bezier(.2,.8,.25,1),opacity .12s;z-index:-1;
}
.dc-group[data-pick=standard] .dc-thumb {transform:translateX(100%)}
.dc-group[data-pick=other] .dc-thumb {opacity:0}
.dc-group button,.dc-pill {
  display:inline-flex;justify-content:center;align-items:center;gap:6px;appearance:none;
  border:0;background:transparent;color:var(--dc-muted);font:inherit;font-weight:500;
  font-size:13px;line-height:20px;white-space:nowrap;border-radius:999px;cursor:pointer;
  padding:6px 14px;transition:background .15s,color .15s;user-select:none;
}
.dc-group button[aria-checked=true],.dc-group button:hover {color:var(--dc-ink)}
.dc-group button:focus-visible,.dc-pill:focus-visible,.dc-pill:focus-within {outline:2px solid var(--dc-blue);outline-offset:2px}
.dc-status {
  font-size:12px;line-height:18px;color:var(--dc-muted);margin-top:7px;max-width:330px;text-align:center;
  background:var(--dc-surface);border-radius:10px;padding:4px 10px;pointer-events:auto;
}
.dc-status[data-error] {color:var(--dsw-alias-label-error,#b64236)}
[data-dsh-mode=chat] [data-composer-seat] {--dsh-composer-card-max-width:760px}
[data-dsh-mode=chat] [data-composer-card] {
  border-radius:24px;corner-shape:round;gap:19px;padding-top:15px;
  box-shadow:0 0 0 1px var(--dc-edge),0 5px 12px #14225206,0 20px 50px #244c9209;
  font-size:max(16px,var(--dsh-content-font-size,14px));line-height:24px;
}
[data-dsh-mode=chat] [data-composer-card]:focus-within {
  box-shadow:0 0 0 1px color-mix(in srgb,var(--dc-blue) 38%,var(--dc-edge)),0 8px 30px #244c9210;
}
[data-dsh-mode=chat] [data-input-scroll] {min-height:40px;margin-inline:5px}
[data-dsh-mode=chat] [data-composer-card] > div:has(> div > input[type=file]) {
  padding:2px 12px 11px;gap:8px;
}
[data-dsh-mode=chat] [data-composer-card] div:has(> input[type=file]):has(.dc-tools) > :not(.dc-tools):not(:has(.dc-tools)),
[data-dsh-mode=chat] [data-composer-dock],
[data-dsh-mode=chat] [data-trigger-menu],
[data-dc-pending] [data-trigger-menu],
[data-dsh-mode=chat]:has([data-composer-input][contenteditable=true]) [data-dc-workspace]:not(:has([aria-expanded=true])) {display:none!important}
[data-dsh-mode=chat] [data-composer-card] button[aria-busy]:not([aria-haspopup]) {
  width:34px;height:34px;min-width:34px;border-radius:50%;padding:0;corner-shape:round;
}
[data-dsh-mode=chat] [data-composer-card] button[aria-busy]:not([aria-haspopup]):not(:disabled) {background:#4169e1;color:#fff}
[data-dsh-mode=chat] [data-composer-card] button[aria-busy]:not([aria-haspopup]):not(:disabled):hover {background:#3158d7}
[data-dsh-mode=chat] [data-composer-card] button[aria-busy]:not([aria-haspopup]):disabled {background:color-mix(in srgb,#5076eb 33%,var(--dc-surface));color:#fff}
[data-dsh-mode=chat] [data-composer-card] [data-composer-placeholder] {font-size:0}
[data-dsh-mode=chat] [data-composer-card]:has([data-composer-input][contenteditable=true]) [data-composer-placeholder]::before {
  content:'输入消息';font-size:16px;
}
[data-dsh-mode=chat] [data-composer-card]:not(:has([data-composer-input][contenteditable=true])) [data-composer-placeholder] {font-size:inherit}
[data-dsh-mode=chat] [data-dc-head] {margin-bottom:16px}
.dc-tools {display:none;align-items:center;gap:8px}
[data-dsh-mode=chat] .dc-tools {display:flex}
.dc-pill {
  position:relative;min-height:31px;padding:4px 10px;border:1px solid var(--dc-edge);
  color:var(--dc-ink);gap:5px;font-size:13px;line-height:20px;font-weight:400;
}
.dc-pill:hover {background:var(--dc-soft)}
.dc-pill[data-chosen] {border-color:color-mix(in srgb,#5486ff 45%,transparent);color:var(--dc-blue);background:color-mix(in srgb,#5486ff 10%,var(--dc-surface))}
.dc-pill:has(select:disabled) {opacity:.5;cursor:default}
.dc-pill select {position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:inherit}
[data-dsh-mode][data-dc-pending] [data-composer-card] {cursor:progress}
[data-dsh-mode][data-dc-pending] [data-composer-card] :is(button,select) {pointer-events:none}
@container (max-width:510px) {
  .dc-pill {padding:6px;min-width:30px}
  .dc-pill span,.dc-pill svg:last-of-type:not(:first-child){display:none}
  .dc-tools {gap:5px}
}
@media (max-width:560px) {
  .dc-choice {inset-block-start:2px}
  .dc-group button {padding:5px 11px;font-size:12px}
}
@media (prefers-reduced-motion:reduce) {
  .dc-thumb,.dc-pill,.dc-group button {transition:none}
}
`

    function useStore(store, select) {
      return useSyncExternalStore(
        React.useCallback(fn => store?.subscribe(fn) ?? (()=>{}), [store]),
        () => store ? select(store.getSnapshot()) : undefined,
      )
    }

    function inputFor(ctx, id) {
      const binding = id && ctx.sessions.binding(id)
      return binding && ctx.conversation.input.for(binding.ctx)
    }
    function restricted(input) {
      const state = input?.state.getSnapshot()
      if (!state) return '请等待输入框就绪'
      if (state.attachmentIds?.length || state.occurrences?.length || input.draftSnapshot?.quotes?.length) return '请先移除附件或工作区引用，草稿已保留'
      if (state.claim || /^\s*\//.test(state.draft)) return '请先清除工作命令，草稿已保留'
      if (state.phase && state.phase !== 'plain') return '请等待当前操作完成'
    }

    // The new layout is committed on the same DOM nodes. Animate relative
    // distances, never rewrite the contenteditable or clone its document.
    const sendOrigins = new WeakMap()
    function morph(root, mode, animate, active, firstSend) {
      const card = root.querySelector('[data-composer-card]')
      const send = card?.querySelector('button[aria-busy]:not([aria-haspopup])')
      const origin = sendOrigins.get(card)
      sendOrigins.delete(card)
      const before = firstSend && origin && performance.now()-origin.at < 2000
        ? origin.rect : card?.getBoundingClientRect()
      const oldRadius = card && getComputedStyle(card).borderRadius
      const previous = root.dataset.dshMode
      for (const a of active) a.cancel()
      active.clear()
      root.dataset.dshMode = mode
      if (!animate || !before?.width || !before.height || !previous || !card.animate ||
          matchMedia('(prefers-reduced-motion: reduce)').matches) return
      const after = card.getBoundingClientRect()
      if (!after.width || !after.height) return
      const play = (el, frames, duration=245) => {
        if (!el?.animate) return
        const animation = el.animate(frames,{duration,easing:'cubic-bezier(.2,.78,.22,1)'})
        active.add(animation)
        animation.onfinish = () => active.delete(animation)
      }
      const sx = before.width / after.width, sy = before.height / after.height
      const x = before.left - after.left, y = before.top - after.top
      play(card,[
        {transformOrigin:'0 0', transform:'translate('+x+'px,'+y+'px) scale('+sx+','+sy+')',borderRadius:oldRadius},
        {transformOrigin:'0 0',transform:'none',borderRadius:getComputedStyle(card).borderRadius}
      ])
      for (const child of card.children) {
        if (child.hasAttribute('data-composer-overlay')) continue
        play(child,[{transformOrigin:'0 0',transform:'scale('+(1/sx)+','+(1/sy)+')'},{transformOrigin:'0 0',transform:'none'}])
      }
      play(send?.querySelector('svg'), [{transform:'rotate('+(mode==='chat'?-30:30)+'deg) scale(.72)'},{transform:'none'}])
      play(card.querySelector(mode==='chat'?'.dc-tools':'button[aria-haspopup=listbox]'),
        [{opacity:0,transform:'translateX(-10px) scale(.88)'},{opacity:1,transform:'none'}],190)
    }
    function waitForProjection(ctx, id, target, signal) {
      const list = ctx.sessions.list
      return new Promise((resolve, reject) => {
        const finish = err => {
          stop()
          clearTimeout(timer)
          signal.removeEventListener('abort', abort)
          err ? reject(err) : resolve()
        }
        const abort = () => finish(Error('已离开当前会话'))
        function read() {
          const current = list.getSnapshot().byId[id]
          if (!current?.blank) finish(Error('会话已开始'))
          else if (projection(current) === target) finish()
        }
        const stop = list.subscribe(read)
        const timer = setTimeout(() => finish(Error('未收到模式确认，请检查连接')), 8000)
        signal.addEventListener('abort', abort, {once:true})
        if (signal.aborted) abort()
        else read()
      })
    }

    // Serialize selections. A second click may change the final destination
    // while the first RPC is still awaiting a server projection.
    function controller(ctx, root, id, show) {
      const abort = new AbortController()
      const get = () => ctx.sessions.list.getSnapshot().byId[id]
      const alive = () => !abort.signal.aborted && root.dataset.conversationSession === id
      let composing = false, busy = false, queued, frame, endTime = -Infinity
      const input = () => inputFor(ctx, id)
      const message = text => {
        if (alive()) show({error:text})
      }
      const locked = () => busy || queued !== undefined
      const choose = async target => {
        if (!alive() || !get()?.blank) return
        queued = target
        if (busy || composing) return
        // Lexical can clear this attribute after compositionend's editor update.
        if (root.querySelector('[data-composer-composing]')) {
          cancelAnimationFrame(frame)
          frame = requestAnimationFrame(() => { if (queued) void choose(queued) })
          return
        }
        const problem = restricted(input())
        if (problem) { queued = undefined; message(problem); return }
        busy = true
        root.setAttribute('data-dc-pending','')
        try {
          while (queued && alive() && get()?.blank) {
            const next = queued
            queued = undefined
            if (projection(get()) === next) continue
            show({busy:true, target:next})
            const result = await ctx.remote.agentPresets.select(id, next)
            if (!alive()) return
            if (!result.ok || result.value !== next) throw Error(result.error?.details?.reason || result.error?.message || '模式切换未获确认')
            await waitForProjection(ctx, id, next, abort.signal)
          }
          if (alive()) show({})
        } catch (e) {
          if (alive()) message(e?.message || '模式切换失败')
        } finally {
          queued = undefined
          busy = false
          if (!abort.signal.aborted) root.removeAttribute('data-dc-pending')
        }
      }
      const listener = e => {
        if (!alive() || !e.target.closest?.('[data-composer-card]')) return
        if (e.type === 'compositionstart') { composing = true; return }
        if (e.type === 'compositionend') {
          composing = false
          endTime = performance.now()
          cancelAnimationFrame(frame)
          frame = requestAnimationFrame(() => { if (queued) void choose(queued) })
          return
        }
        const isChat = projection(get()) === CHAT
        if (!locked() && !isChat) return
        const block = () => { e.preventDefault(); e.stopImmediatePropagation() }
        const notify = reason => {
          block()
          input()?.notify('error', reason)
        }
        if (e.type === 'paste' || e.type === 'drop') {
          const data = e.clipboardData ?? e.dataTransfer
          if (e.type === 'drop' || data?.files?.length) notify('Chat 仅接受文字，请粘贴纯文本')
          return
        }
        if (e.type === 'keydown') {
          if (!e.target.closest('[data-composer-input]')) return
          if (e.isComposing || composing || e.keyCode === 229 || performance.now()-endTime < 12) {
            if (e.key === 'Enter') e.stopImmediatePropagation()
            return
          }
          // An invisible trigger menu must never handle Enter or Tab.
          if (e.key === 'Enter' || e.key === 'Tab') input()?.arbitrate?.('escape',false)
          if (e.key === ' ' && /^\s*\//.test(input()?.state.getSnapshot().draft)) e.stopImmediatePropagation()
          if (e.key !== 'Enter' || e.shiftKey) return
        } else if (!e.target.closest('button[aria-busy]:not([aria-haspopup])')) return
        if (locked()) { block(); return }
        const state = input()?.state.getSnapshot()
        const running = ctx.sessions.binding(id)?.session?.getSnapshot().running
        if (running && !state?.draft?.trim() && e.type === 'click') return
        if (running) return notify('请等待本轮回复结束，或先停止生成')
        const reason = restricted(input())
        if (reason) return notify(reason)
        if (state.draft.startsWith('#chat:') && !/^#chat:(explain|translate|off)[ \t]*\r?\n\s*\S/.test(state.draft)) {
          return notify('请在技能选择行下方输入问题')
        }
        if (get()?.blank && state.draft.trim()) {
          const card = e.target.closest('[data-composer-card]')
          sendOrigins.set(card,{at:performance.now(),rect:card.getBoundingClientRect()})
        }
      }
      // DSH's attachment intake listens on document, even outside the card.
      const preventFileDrag = e => {
        if (!alive() || (!locked() && projection(get()) !== CHAT)) return
        const types = e.dataTransfer?.types
        if (!types?.includes('Files') && !types?.includes('application/x-dsh-file')) return
        const panel = e.target.closest?.('[data-conversation-content]')
        if (panel ? panel !== root : !root.getClientRects().length ||
            root.closest('[inert],[aria-hidden=true]') || !root.querySelector('[data-composer-input][contenteditable=true]')) return
        e.preventDefault()
        e.stopImmediatePropagation()
        if (e.type === 'drop') input()?.notify('error','Chat 仅接受文字，请粘贴纯文本')
      }
      for (const type of ['dragenter','dragover','drop']) {
        root.ownerDocument.addEventListener(type,preventFileDrag,{capture:true,signal:abort.signal})
      }
      const events = ['compositionstart','compositionend','keydown','click','paste','drop']
      for (const type of events) root.addEventListener(type,listener,true)
      return {
        choose,
        dispose() {
          abort.abort()
          cancelAnimationFrame(frame)
          for (const type of events) root.removeEventListener(type,listener,true)
          root.removeAttribute('data-dc-pending')
        }
      }
    }

    // @chat-modules

    function apply(ctx) {
      const branches = createBranches(ctx)
      const ChatView = createChatView(ctx,branches)
      const animations = new WeakMap()
      const headers = new WeakMap()
      // Per binding, so switching back to Work never sends a Chat control line.
      const changeDraftMode = (id, chat) => {
        const input = inputFor(ctx,id)
        const state = input?.state.getSnapshot()
        if (!state || restricted(input)) return
        const prefix = /^#chat:(?:explain|translate|off)[ \t]*\r?\n/.exec(state.draft)?.[0]
        if (!chat && prefix) {
          headers.set(input, prefix)
          input.setDraft(state.draft.slice(prefix.length))
        } else if (chat && !prefix && headers.has(input)) {
          input.setDraft(headers.get(input)+state.draft)
          headers.delete(input)
        }
      }
      function Frame({ hero, children }) {
        const marker = useRef(null)
        const control = useRef(null)
        const prior = useRef({})
        const [id,setId] = useState(undefined)
        const [status,show] = useState({})
        const [staged,stage] = useState(undefined)
        const session = useStore(ctx.sessions.list, s => s.byId[id])
        const preset = projection(session)
        const isChat = preset === CHAT
        const mode = isChat ? 'chat' : !preset || preset === STANDARD ? 'standard' : 'other'
        const selected = id ? mode : staged === CHAT ? 'chat' : 'standard'

        useLayoutEffect(() => {
          const root = marker.current.closest('[data-conversation-content]')
          if (!root) return
          const update = () => setId(root.dataset.conversationSession || undefined)
          update()
          const watcher = new MutationObserver(update)
          watcher.observe(root, {attributes:true,attributeFilter:['data-conversation-session']})
          return () => {
            watcher.disconnect()
            for (const a of animations.get(root) ?? []) a.cancel()
            root.removeAttribute('data-dsh-mode')
          }
        }, [])
        useLayoutEffect(() => {
          const root = marker.current.closest('[data-conversation-content]')
          if (!root) return
          show({})
          if (!id) return
          const instance = controller(ctx, root, id, show)
          control.current = instance
          return () => { instance.dispose(); control.current = null }
        }, [id])
        useLayoutEffect(() => {
          if (!id || !session || !staged) return
          stage(undefined)
          if (session.blank && hero) void control.current?.choose(staged)
        },[id,session,staged,hero])
        useLayoutEffect(() => {
          const root = marker.current.closest('[data-conversation-content]')
          if (!root || root.dataset.conversationSession !== id) return
          let active = animations.get(root)
          if (!active) { active = new Set(); animations.set(root,active) }
          const same = id && prior.current.id === id
          if (same && prior.current.mode !== mode && hero) changeDraftMode(id, isChat)
          const animate = same && (prior.current.mode !== mode || (isChat && prior.current.hero && !hero))
          morph(root, mode, animate, active, prior.current.hero && !hero)
          prior.current = {id, mode, hero}
        }, [mode,hero,id])
        const pick = target => {
          if (!id) stage(target)
          else if (session?.blank) void control.current?.choose(target)
        }
        function option(value,label,name) {
          const checked = selected === name
          return h('button',{
            key:value,type:'button',role:'radio','data-dc-target':value,'aria-checked':checked,
            tabIndex:checked || (selected==='other' && value===STANDARD) ? 0 : -1,
            onMouseDown:e => e.preventDefault(),onClick:()=>pick(value),
            onKeyDown:e => {
              if (!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return
              e.preventDefault()
              const target = e.key === 'Home' ? CHAT : e.key === 'End' ? STANDARD : value === CHAT ? STANDARD : CHAT
              e.currentTarget.parentElement.querySelector('[data-dc-target="'+target+'"]').focus()
              pick(target)
            }
          },icon(name),label)
        }
        const note = status.error || (status.busy ? '正在切换模式…' : !id && staged ? '选择工作区后应用此模式' : '')
        return h(Fragment,null,
          h('style',{ref:marker},css + threadCSS + markdownCSS),
          hero && (!session || session.blank) && h('div',{className:'dc-choice'},
            h('div',{className:'dc-group',role:'radiogroup','aria-label':'对话模式','aria-busy':!!status.busy,'data-pick':selected},
              h('span',{className:'dc-thumb','aria-hidden':true}),
              option(CHAT,'Chat','chat'),option(STANDARD,'DSH 标准','standard')),
            note && h('div',{role:'status',className:'dc-status','data-error':status.error?'':undefined},note)),
          !hero && isChat && id && session && !session.blank
            ? withChatView(children, h(ChatView,{key:id,sessionId:id})) : children)
      }

      function WorkspaceMarker() {
        const ref = useRef(null)
        useLayoutEffect(() => {
          let row = ref.current.parentElement
          while (row && !row.querySelector('button') && !row.hasAttribute('data-composer-seat')) {
            row = row.parentElement
          }
          if (!row || row.hasAttribute('data-composer-seat') || row.querySelector('[data-composer-card]')) return
          const head = row.previousElementSibling
          row.setAttribute('data-dc-workspace','')
          head?.setAttribute('data-dc-head','')
          return () => { row.removeAttribute('data-dc-workspace'); head?.removeAttribute('data-dc-head') }
        },[])
        return h('span',{ref,hidden:true})
      }
      function pill(name,label,value,options,select,disabled=false) {
        return h('label',{className:'dc-pill',title:label,'data-chosen':value?'':undefined},
          icon(name,15),h('span',null,label),icon('down',12),
          h('select',{'aria-label':name==='skills'?'内置技能':'思考强度',value,disabled,
            onChange:e=>select(e.target.value)},
            options.map(([v,title])=>h('option',{key:v,value:v},title))))
      }
      function Tools({sessionId,actions}) {
        const input = inputFor(ctx,sessionId)
        const state = useStore(input?.state,s=>s)
        const preset = useStore(ctx.sessions.list,s=>projection(s.byId[sessionId]))
        const enabled = preset === CHAT
        const active = useStore(ctx.sessions.list,s=>s.byId[sessionId]?.blank === false)
        // When replacing the native view, retain the same draft writer and
        // shared conversation store as DefaultConversationViews.
        useEffect(()=>{
          if (!enabled || !active || !actions?.setDraft || !input?.bindDraftPersistence) return
          const unbind = input.bindDraftPersistence(actions.setDraft)
          input.persistCurrentDraft()
          return unbind
        },[enabled,active,actions,input])
        const directory = enabled ? ctx.get?.('modelDirectories')?.directoryFor(sessionId) : null
        const model = useStore(directory?.store,s=>s)
        useEffect(() => {
          if (directory && directory.store.getSnapshot().status === 'idle') void directory.load().catch(()=>{})
        }, [directory])
        if (!enabled || !input || !state) return null
        const skill = /^#chat:(explain|translate|off)\s*\n/.exec(state.draft)?.[1] ?? ''
        const options = [['','沿用当前技能'],['explain','讲解'],['translate','翻译'],['off','关闭技能']]
        const chooseSkill = id => {
          const reason = restricted(input)
          if (reason) { input.notify('error',reason); return }
          const text = input.state.getSnapshot().draft.replace(/^#chat:(?:explain|translate|off)[ \t]*\r?\n/,'')
          input.setDraft((id ? '#chat:'+id+'\n' : '') + text)
          headers.delete(input)
          input.focus()
        }
        const current = model?.current
        const reasoning = current && model.groups?.find(g=>g.id===current.provider)
          ?.models.find(m=>m.id===current.model)?.reasoning
        const effort = current?.reasoningEffort ?? reasoning?.defaultEffort ?? ''
        const chooseEffort = async value => {
          try {
            const result = await directory.select({provider:current.provider,model:current.model,
              ...(value ? {reasoningEffort:value} : {})})
            if (!result.ok) throw Error(result.error?.message)
          } catch (e) { input.notify('error',e.message || '无法切换思考强度') }
        }
        const levels = reasoning?.efforts.map(x=>[x.id,typeof x.name==='string'?x.name:x.id]) ?? []
        if (levels.length && !reasoning.defaultEffort) levels.unshift(['','模型默认'])
        return h('div',{className:'dc-tools'},
          levels.length>1 && pill('thought','深度思考',effort,levels,chooseEffort,!!model.pending),
          pill('skills',skill ? options.find(([v])=>v===skill)[1] : '技能',skill,options,chooseSkill,state.phase!=='plain'))
      }
      const mount = (name, component) => ctx.slots.inject(name,
        () => {
          const options = {name,id:'dsh-chat'}
          if (component === Frame) options.order = 10000
          if (component === Tools) {
            const store = ctx.slots.entriesOfSlot?.('conversation.session')?.[0]?.store
            if (store && typeof store !== 'function') options.store = store
          }
          return ctx.slots.register(options,component)
        })
      mount('conversation.hero.frame',Frame)
      mount('conversation.hero.options',WorkspaceMarker)
      mount('conversation.input.left',Tools)
    }
    return {
      name:'dsh-chat',
      inject:['slots','sessions','conversation','remote','remote.agentPresets'],
      apply,
    }
  },
})
