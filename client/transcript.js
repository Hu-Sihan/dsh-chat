// Read the retained SessionEventSource. One contiguous append is reduced in
// constant history space. Only a new history window or a revision gap replays it.
function createChatTranscript() {
  let source, revision, finished, current, previousEnd, inbox, seenRpc
  function reset() {
    finished = []
    current = undefined
    previousEnd = undefined
    inbox = []
    seenRpc = new Set()
  }
  reset()

  function begin(seq, turn) {
    return {
      seq, turn, startSeq:seq, beforeSeq:previousEnd, blocks:new Map(),
      answer:'', reasoning:'', status:'streaming',
    }
  }
  function content(message) {
    return message?.content?.filter(b=>b.type==='text').map(b=>b.text).join('') ?? ''
  }
  function identify(t, raw, id, rpcId) {
    const header = /^#chat:(?:explain|translate|off)[ \t]*\r?\n/.exec(raw)
    t.raw = raw
    t.text = t.question = header ? raw.slice(header[0].length) : raw
    t.id = rpcId != null ? 'rpc:'+rpcId : 'message:'+id
    t.userId = id
    if (rpcId != null) seenRpc.add(rpcId)
  }
  // The public user/message is the model input, with the control line removed.
  // Preserve the inbox copy only for the exact message claimed by this turn.
  function splice(data,seq) {
    if (data.target !== 'next-turn') return
    const inserted = data.inserted.map(message=>({message,seq}))
    const removed = inbox.splice(data.start,data.removedCount ?? 0,...inserted)
    if (!current || data.outcome === 'canceled' || removed.length !== 1) return
    const {message,seq:inboxSeq} = removed[0]
    if (message.source?.kind !== 'user') return
    current.inboxSeq = inboxSeq
    identify(current,content(message),message.id,message.source.rpcId)
  }

  function chunk(t,c) {
    if (!c) return
    const index = c.index ?? 0
    const blocks = t.blocks
    if (c.type === 'block-start') {
      blocks.set(index,{type:c.blockType,text:''})
    } else if (c.type === 'block-end') {
      // This is a full block, never append it to its earlier deltas.
      blocks.set(index,c.block)
    } else if (c.type === 'text-delta' || c.type === 'reasoning-delta') {
      const type = c.type === 'text-delta' ? 'text' : 'reasoning'
      const prior = blocks.get(index)
      blocks.set(index,{type,text:(prior?.type === type ? prior.text : '') + c.text})
    }
  }
  function replayAttempt(t, records) {
    // rc.5 compacts adjacent deltas in failed/cancelled attempt records.
    if (!records?.length) return
    t.blocks.clear()
    for (const record of records) {
      if (record.type === 'chunk') chunk(t,record.chunk)
      else if (record.type === 'text-chunks' || record.type === 'reasoning-chunks') {
        chunk(t,{type:record.type === 'text-chunks' ? 'text-delta' : 'reasoning-delta',
          index:record.index,text:record.texts.join('')})
      }
    }
  }
  function visible(t) {
    const {blocks,attemptId,...row} = t
    if (blocks.size) {
      const sorted = [...blocks].sort(([a],[b])=>a-b).map(([,b])=>b)
      row.answer = sorted.filter(b=>b?.type==='text').map(b=>b.text).join('')
      row.reasoning = sorted.filter(b=>b?.type==='reasoning').map(b=>b.text).join('')
    }
    row.reasoningOpen = row.status === 'streaming' && !!row.reasoning && !row.answer
    return row
  }

  function close(data,seq) {
    const reason = data.reason
    previousEnd = seq
    const t = current
    current = undefined
    if (!t?.id) return
    const row = visible(t)
    row.reasoningOpen = false
    row.endSeq = seq
    switch (reason?.kind) {
      case 'max-tokens': row.status = 'length'; break
      case 'aborted':
      case 'interrupted':
      case 'forked': row.status = 'stopped'; break
      case 'completed':
        if (row.status !== 'stopped') {
          row.status = row.answer.trim() ? 'done' : 'error'
          if (row.status === 'error') row.error = '没有收到回答'
        }
        break
      default:
        row.status = 'error'
        row.error = reason?.error?.message || (reason?.kind === 'blocked' ? '当前问题未获处理' : '生成失败')
    }
    finished.push(row)
  }

  function accept(entry) {
    const {type,data,seq,surfaceOp} = entry.event
    // Replacement records are model context edits, never extra visible answers.
    if (surfaceOp != null && surfaceOp !== 'append') return
    if (type === 'agent/inbox/spliced') { splice(data,seq); return }
    if (type === 'turn/start') { current = begin(seq,data.turn); return }
    if (type === 'turn/end') { close(data,seq); return }
    if (type === 'user/message') {
      if (data.source?.kind !== 'user') return
      // A paged history can start between turn/start and user/message. Never
      // invent a fork boundary when it isn't in the retained event window.
      current ??= begin(undefined,undefined)
      if (current.userId !== data.id) {
        current.inboxSeq = undefined
        identify(current,content(data),data.id,data.source.rpcId)
      }
      current.userSeq = seq
      return
    }
    const t = current
    if (!t || (t.turn !== undefined && data?.turn !== t.turn)) return
    switch (type) {
      case 'assistant/live-chunk':
        if (t.attemptId !== data.attemptId) {
          t.blocks.clear()
          t.attemptId = data.attemptId
        }
        chunk(t,data.chunk)
        break
      case 'llm/retry': t.blocks.clear(); break
      case 'assistant/attempt': replayAttempt(t,data.stream); break
      case 'assistant/message':
        t.blocks.clear()
        data.message.content.forEach((block,index)=>t.blocks.set(index,block))
        if (data.interrupted) t.status = 'stopped'
        break
    }
  }

  function update(next) {
    if (source === next) return
    if (next?.revision === revision+1 && next.change?.kind === 'append') {
      for (const entry of next.change.entries) accept(entry)
    } else {
      // Reconnect, prepend, or settlement: trust the new authoritative window.
      // Settlement may splice an earlier event and remove transient rows.
      reset()
      for (const entry of next?.entries ?? []) accept(entry)
    }
    source = next
    revision = next?.revision
  }
  function read(session) {
    const turns = finished.slice()
    if (current?.id) turns.push(visible(current))
    for (const pending of session.pendingSubmissions ?? []) {
      if (pending.placement !== 'transcript' || seenRpc.has(pending.requestId)) continue
      const row = begin(undefined,undefined)
      row.status = 'pending'
      row.id = 'rpc:'+pending.requestId
      row.raw = pending.text
      row.question = row.text = pending.text.replace(/^#chat:(?:explain|translate|off)[ \t]*\r?\n/,'')
      turns.push(visible(row))
    }
    return turns
  }
  return {update,read}
}


// Reduce every change synchronously so multiple token deliveries never force a
// history replay. Publish immutable render snapshots no more than once a frame.
function createChatTurnsStore(binding) {
  const {session,eventSource} = binding
  const model = createChatTranscript()
  const subscribers = new Set()
  const cancel = () => session.cancel()
  const loadOlder = () => session.loadOlder()
  let frame, dispose, snapshot
  function flush() {
    frame = undefined
    const s = session.getSnapshot()
    snapshot = {
      turns:model.read(s), running:!!s.running, hasMore:!!s.hasMore,
      loadingOlder:!!s.loadingOlder, openState:s.openState, cancel, loadOlder,
      error:s.openError?.message || s.promptError?.error?.message ||
        (s.historyLoadStatus === 'error' ? '无法加载更早的消息' : ''),
    }
    for (const fn of subscribers) fn()
  }
  function update() {
    model.update(eventSource.getSnapshot())
    frame ??= requestAnimationFrame(flush)
  }
  model.update(eventSource.getSnapshot())
  flush()
  return {
    getSnapshot:()=>snapshot,
    subscribe(fn) {
      subscribers.add(fn)
      if (!dispose) {
        const offEvents = eventSource.subscribe(update)
        const offSession = session.subscribe(update)
        dispose = () => {
          offEvents()
          offSession()
          if (frame !== undefined) cancelAnimationFrame(frame)
          frame = dispose = undefined
        }
        // Include changes between the render read and first subscription.
        update()
      }
      return () => {
        subscribers.delete(fn)
        if (subscribers.size === 0) dispose?.()
      }
    },
  }
}

const emptyChatTurns = {turns:[],running:false,hasMore:false,loadingOlder:false,openState:'cold',error:''}

function useChatTurns(ctx,sessionId) {
  const binding = sessionId && ctx.sessions.binding(sessionId)
  const store = React.useMemo(
    () => binding?.eventSource && binding?.session ? createChatTurnsStore(binding) : undefined,
    [binding],
  )
  return useStore(store, snapshot=>snapshot) ?? emptyChatTurns
}
