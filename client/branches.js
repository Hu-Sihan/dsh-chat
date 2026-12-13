// DSH owns the transcripts. This local index contains only durable session
// identities, divergence turn numbers and the most recently visited leaves.
function createBranches(ctx) {
  const key = 'dsh-chat.branches.v1'
  const sessions = ctx.sessions
  const listeners = new Set()
  const pending = new Set()
  let parents = new Map()
  let recent = []
  let revision = 0
  let storage
  try { storage = window.localStorage } catch {}
  const publish = () => {
    revision++
    for (const fn of listeners) fn()
  }
  const idOK = id => typeof id === 'string' && id.length > 0
  const validTurn = n => Number.isSafeInteger(n) && n > 0
  function restore(raw) {
    const edges = new Map()
    let value
    try { value = JSON.parse(raw) } catch { return }
    if (!Array.isArray(value?.edges) || !Array.isArray(value?.recent)) return
    for (const {parent,child,turn} of value.edges.filter(Boolean)) {
      if (!idOK(parent) || !idOK(child) || !validTurn(turn) || edges.has(child)) continue
      let id = parent
      while (edges.has(id)) id = edges.get(id).parent
      if (id !== child) edges.set(child,{parent,child,turn})
    }
    parents = edges
    recent = value.recent.filter(idOK)
  }
  function reload() {
    try { restore(storage?.getItem(key)) } catch { storage = undefined }
  }
  reload()
  const changed = event => {
    if (event.key !== key && event.key !== null) return
    if (event.newValue === null) { parents.clear(); recent = [] }
    else restore(event.newValue)
    publish()
  }
  if (storage && ctx.effect) ctx.effect(() => {
    window.addEventListener('storage',changed)
    return () => window.removeEventListener('storage',changed)
  })
  function remember(id,edge) {
    reload()
    if (edge) parents.set(id,edge)
    recent = [id,...recent.filter(x=>x!==id)]
    try {
      storage?.setItem(key, JSON.stringify({edges:[...parents.values()],recent}))
    } catch { storage = undefined }
    publish()
  }

  // Every deeper fork shares all earlier versions with its parent. Keep the
  // newest visited descendant of each alternative so switching back restores
  // its follow-up conversation, including nested edits.
  function prefix(id, depth) {
    while (parents.has(id) && parents.get(id).turn >= depth) id = parents.get(id).parent
    return id
  }
  const summary = id => sessions.list.getSnapshot().byId[id]
  const chat = id => summary(id)?.projectionValues?.agentPreset === 'dsh-chat'
  function versions(sessionId,turn) {
    const n = turn?.turn
    const single = {ids:[sessionId],index:0}
    if (!validTurn(n)) return single
    const base = prefix(sessionId,n)
    const variants = [base]
    for (const edge of parents.values()) {
      if (edge.turn === n && prefix(edge.parent,n) === base) variants.push(edge.child)
    }
    if (variants.length === 1) return single
    const best = new Map()
    for (const id of [sessionId,...recent,...variants]) {
      if (!chat(id)) continue
      const variant = prefix(id,n+1)
      if (!best.has(variant)) best.set(variant,id)
    }
    const ids = variants.map(v=>best.get(v)).filter(Boolean)
    const index = ids.indexOf(sessionId)
    return index < 0 ? single : {ids,index}
  }

  const service = name => ctx.get ? ctx.get(name) : ctx[name]
  const navigation = () => {
    const ui = service('uiWorkspace')
    if (!ui?.openSession) throw Error('当前界面无法切换会话')
    return ui
  }
  async function confirmChat(id) {
    if (!chat(id)) await sessions.refreshProjections?.(id)
    if (!chat(id)) throw Error('无法确认 Chat 预设，已停止操作')
  }
  async function switchTo(id,targetId) {
    if (id === targetId) return
    if (pending.has(id)) throw Error('正在创建新版本')
    if (!chat(id) || !idOK(targetId) || prefix(id,1) !== prefix(targetId,1))
      throw Error('该版本不属于当前对话')
    await confirmChat(targetId)
    navigation().openSession(targetId)
    remember(targetId)
  }
  const assertIdle = session => {
    const s = session.getSnapshot()
    if (s.openState !== 'open' || s.removed || s.running || s.awaitingFirstTurn || s.pendingSubmissions?.length)
      throw Error('请等待会话就绪和本轮回复结束')
  }
  // The initial history page can begin at turn/start, just after the inbox
  // carrying a skill line. Recover by durable message id, never by position.
  async function completeTurn(binding,turn) {
    if (turn.inboxSeq != null || !turn.userId || !binding.session.getSnapshot().hasMore) return turn
    await binding.session.loadOlder()
    const entries = binding.eventSource.getSnapshot().entries
    for (const {event} of entries) {
      if (event.type !== 'agent/inbox/spliced') continue
      const original = event.data.inserted.find(message=>message.id===turn.userId && message.source?.kind==='user')
      if (!original) continue
      const raw = original.content.filter(b=>b.type==='text').map(b=>b.text).join('')
      return {...turn,raw,inboxSeq:event.seq}
    }
    throw Error('未能恢复原始提问，请加载更早记录后重试')
  }
  async function boundary(binding,turn) {
    if (!validTurn(turn.turn) || !Number.isSafeInteger(turn.seq) || turn.seq < 0)
      throw Error('找不到本轮的会话记录')
    if (turn.turn === 1) return undefined
    // A user inbox insertion occurs BEFORE turn/start. Cutting at seq - 1
    // would replay the old prompt alongside the replacement. Only fork at
    // the actual previous turn/end, even when history starts mid-window.
    let cut = turn.beforeSeq
    if (cut == null && binding.session.loadThrough) {
      await binding.session.loadThrough(Math.max(0,(turn.inboxSeq ?? turn.seq)-1))
      const entries = binding.eventSource.getSnapshot().entries
      cut = entries.findLast(({event:e})=>e.type==='turn/end' && e.seq<turn.seq && e.data.turn===turn.turn-1)?.event.seq
    }
    if (!Number.isSafeInteger(cut) || cut < 0 || cut >= turn.seq || cut >= turn.inboxSeq)
      throw Error('请加载上一轮完整记录后重试')
    return cut
  }
  function replacement(turn,edited) {
    const raw = turn.raw ?? turn.text
    if (typeof raw !== 'string' || !raw.trim()) throw Error('原提问不可用')
    const header = raw.match(/^#chat:(?:translate|explain|off)[ \t]*\r?\n/)?.[0] ?? ''
    const body = edited === undefined ? raw.slice(header.length) : edited
    if (typeof body !== 'string' || !body.trim()) throw Error('请输入问题')
    if (/^\s*\//.test(body)) throw Error('Chat 不支持工作命令')
    return header + body
  }
  async function fork(id,turn,edited) {
    if (pending.has(id)) throw Error('正在创建新版本')
    const ui = navigation()
    const source = sessions.binding(id)
    if (!source || !chat(id)) throw Error('请在 Chat 会话中操作')
    const wasMain = () => sessions.retainInfo?.(id).getSnapshot().retainedBy?.mainView
    const main = wasMain()
    const active = () => chat(id) && sessions.binding(id) === source && (!main || wasMain())
    assertIdle(source.session)
    pending.add(id)
    try {
      turn = await completeTurn(source,turn)
      const text = replacement(turn,edited)
      const atSeq = await boundary(source,turn)
      const workspaceId = service('workspaces')?.list.getSnapshot().items.find(w=>w.sessionIds.includes(id))?.workspaceId
      const models = service('modelDirectories')
      const selection = models?.directoryFor(id)?.store.getSnapshot().current
      const location = workspaceId ? {workspaceId} : {cwd:summary(id)?.cwd}
      if (!active()) throw Error('已离开当前会话')
      const child = atSeq === undefined
        ? await sessions.create({...location,agentPreset:'dsh-chat'})
        : await sessions.fork({sessionId:id,atSeq})
      if (!idOK(child) || child === id || parents.has(child)) throw Error('未获得独立的 Chat 会话')
      await sessions.using(child,{source:'controllerOperation'},async ({binding})=>{
        const session = binding.session
        await confirmChat(child)
        assertIdle(session)
        if (atSeq === undefined && !session.getSnapshot().blank) throw Error('新会话已包含其他消息')
        if (selection) {
          const directory = models.directoryFor(child)
          const old = directory.store.getSnapshot().current
          if (old?.provider !== selection.provider || old?.model !== selection.model ||
              old?.reasoningEffort !== selection.reasoningEffort) {
            const chosen = await directory.select(selection)
            if (!chosen.ok) throw Error(chosen.error?.message || '无法沿用当前模型')
          }
        }
        if (!active() || !chat(child)) throw Error('会话已变化，已取消发送')
        assertIdle(source.session)
        assertIdle(session)
        const echo = session.beginSubmission({mode:'queue',text,attachments:[]})
        try {
          const result = await session.prompt([{type:'text',text}],'queue',undefined,echo.requestId)
          if (!result.ok || !result.value?.accepted) throw Error(result.error?.message || '提交失败')
        } catch (error) {
          echo.abandon()
          throw error
        }
        remember(child,{parent:id,child,turn:turn.turn})
        if (active()) ui.openSession(child)
      })
      return child
    } finally { pending.delete(id) }
  }
  return {
    edit:(id,turn,text)=>fork(id,turn,text),
    regenerate:(id,turn)=>fork(id,turn),
    switchTo, versions,
    subscribe(fn){ listeners.add(fn); return ()=>listeners.delete(fn) },
    getSnapshot:()=>revision,
  }
}
