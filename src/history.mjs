import { randomUUID } from 'node:crypto'

// Same eligibility as rc.5's conversationContinuation projection. A native
// retry is an empty receipt, never a way to supply new text or pick a skill.
const recoverable = new Set(['RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'EMPTY_RESPONSE', 'STREAM_CLOSED'])
const fail = reason => { throw Error('DSH_CHAT: ' + reason) }

// DSH appends a route notice after the question when the model changes.
const isContext = m => m.role === 'user' && (m.source?.kind === 'skill-invocation' ||
  (m.source?.kind === 'model-selection' && m.source.form === 'notice'))

// Only the original append events belong to a turn. Model-only replacements
// may be logged much later, including after a restart or a fork.
function* rounds(session) {
  let round
  for (const {type, data, seq, surfaceOp} of session.snapshotEvents()) {
    if (type === 'turn/start') round = { turn:data.turn }
    if (!round) continue
    if (type === 'user/message' && surfaceOp === 'append') {
      if (isContext(data)) continue
      if (round.user || round.answer) fail('历史轮次包含额外输入')
      round.user = {seq, message:data}
    } else if (type === 'assistant/message' && surfaceOp === 'append') {
      if(data.message.content.some(b=>b.type==='tool-call'))continue
      if (!round.user || round.answer || data.turn !== round.turn) fail('历史回复无法匹配问题')
      round.answer = {seq, message:data.message}
    } else if (type === 'assistant/attempt' && data.turn === round.turn) {
      round.attempt = true
    } else if (type === 'turn/end') {
      if (round.turn !== data.turn) fail('历史轮次不一致')
      yield {...round, reason:data.reason}
      round = undefined
    }
  }
}

export function retryBody(session, message) {
  let last
  for (const round of rounds(session)) last = round
  const user = last?.user?.message
  if (message.role !== 'user' || message.source?.kind !== 'retry' ||
      !Array.isArray(message.content) || message.content.length ||
      last?.reason?.kind !== 'error' || !recoverable.has(last.reason.error?.code) ||
      !last.attempt || last.answer || user?.role !== 'user' || user.source?.kind !== 'user' ||
      !session.surface.nodes.includes(last.user.seq) || !Array.isArray(user.content) ||
      !user.content.every(b => b.type === 'text' && typeof b.text === 'string')) fail('没有可重试的纯文字问题')
  const body = user.content.map(b => b.text).join('')
  if (!body.trim()) fail('重试问题为空')
  return body
}

// AgentLoop freezes the request. Use the session's replacement protocol
// before it derives messages, leaving the human transcript and fork cuts intact.
export function prepareHistory(session, turn, step) {
  const active = new Set(session.surface.nodes)
  for (const {user, answer, reason} of rounds(session)) {
    if (!user || !active.has(user.seq) || (answer && !active.has(answer.seq))) continue
    const completed = reason?.kind === 'completed' || reason?.kind === 'max-tokens' ||
      (reason?.kind === 'aborted' && reason.reason?.kind === 'user')
    const text = answer?.message.content.filter(b => b.type === 'text') ?? []
    // Retain complete answers in their native representation. The rc.5
    // adapter owns reasoning/replay state for a retained model response.
    if (completed && text.some(b => b.text.trim()) && !text.some(b => b.isTemplate) &&
        user.message.content.some(b => b.text.trim())) continue
    // An empty system node is DSH's native non-emitting replacement.
    session.append('system/message', {
      turn, step,
      message:{id:randomUUID(), role:'system', source:{kind:'system-prompt'}, content:[]},
    }, {
      surfaceOp:{op:'replace', startSeq:user.seq, endSeq:answer?.seq ?? user.seq},
      sourceEventSeqs:answer ? [user.seq, answer.seq] : [user.seq],
    })
  }
}

// Completed tool steps are native history, never a new attachment grant.
export function chatDialogue(messages){
  return messages.filter(m=>!isContext(m)&&
    !(m.role==='tool'&&m.source?.kind==='tool')&&
    !(m.role==='assistant'&&m.source?.kind==='model'&&m.content.some(b=>b.type==='tool-call')))
}
