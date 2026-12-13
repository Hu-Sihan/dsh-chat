// Offline contract prototype. Only the future Host adapter can decide which
// sessions are Chat. Do not register this middleware for all sessions.
const skills = new Map([
  ['explain', '先用一句话解释核心概念，再给一个例子，最后指出容易混淆的地方。'],
])

export function chatInstructions(skillId) {
  const base = '你是对话助手。根据对话内容回答问题。没有工作区、文件、联网或工具访问权限。'
  if (skillId === undefined) return base
  if (!skills.has(skillId)) throw new Error('CHAT_UNKNOWN_SKILL')
  return base + '\n' + skills.get(skillId)
}

// Call only with the dedicated scoped Tools service. Never pass the root.
export function installToolPolicy(scopedTools) {
  const unguard = scopedTools.guard(() => 'Chat mode disables all tools')
  let unrestrict
  try {
    unrestrict = scopedTools.restrict({ allow: [] })
  } catch (error) {
    unguard()
    throw error
  }
  return () => {
    try { unrestrict() } finally { unguard() }
  }
}

function requireChat(ok) {
  if (!ok) throw new Error('CHAT_POLICY_REJECTED')
}

const empty = value => value === undefined || (Array.isArray(value) && value.length === 0)
const replyType = type => type === 'text' || type === 'reasoning'

// Strict text-only subset of the DSH GenerateOptions contract. Validate before
// calling next(). The expected prompt and session ID must be Host-owned.
export function checkRequest(options, { sessionId, system }) {
  requireChat(typeof sessionId === 'string' && sessionId.length > 0 && options.sessionId === sessionId)
  requireChat(empty(options.tools) && options.system === undefined)
  if (options.toolHistory !== undefined) {
    const history = options.toolHistory
    requireChat(history && empty(history.tools) && empty(history.updates))
  }
  const messages = options.messages
  requireChat(Array.isArray(messages) && messages.length >= 2)
  const first = messages[0]
  requireChat(typeof system === 'string' && system.length > 0 && first.role === 'system' &&
    first.content.length === 1 && first.content[0].type === 'text' && first.content[0].text === system)
  for (const message of messages.slice(1)) {
    requireChat(message.role === 'user' || message.role === 'assistant')
    requireChat(Array.isArray(message.content) && message.content.every(block =>
      block.type === 'text' || (message.role === 'assistant' && block.type === 'reasoning')))
  }
}

// Inspect DSH StreamChunk before the AgentLoop accumulates tool calls.
export async function* chatStream(options, binding, next) {
  checkRequest(options, binding)
  let finished = false
  for await (const chunk of next()) {
    requireChat(!finished)
    switch (chunk.type) {
      case 'block-start': requireChat(replyType(chunk.blockType)); break
      case 'block-end': requireChat(replyType(chunk.block.type)); break
      case 'text-delta':
      case 'reasoning-delta':
      case 'usage': break
      case 'finish':
        requireChat(['stop', 'max-tokens', 'error', 'aborted'].includes(chunk.reason.kind))
        finished = true
        break
      default: requireChat(false)
    }
    yield chunk
  }
  requireChat(finished)
}
