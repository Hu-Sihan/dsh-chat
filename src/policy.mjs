import { lookup } from './skills.mjs'

export const PRESET = 'dsh-chat'
const BASE = '你是一个纯对话助手。根据对话内容回答问题。你无法读取工作区、使用工具、访问网络或执行操作。不要声称已执行这些操作。'
const fail = reason => { throw new Error('DSH_CHAT: ' + reason) }
const empty = x => x === undefined || (Array.isArray(x) && x.length === 0)
const text = block => block?.type === 'text' && typeof block.text === 'string'
const reply = type => type === 'reasoning' || type === 'text'

export function promptFor(id, find=lookup) {
  if (id === 'off') return BASE
  const skill = find(id)
  if (!skill) fail('未知的内置技能，请使用 #chat:off 或重新选择技能')
  return BASE + '\n\n[Chat Skill ' + id + ' v' + skill.version + ' ' + skill.hash.slice(0, 16) + ']\n' + skill.text
}

// Only an explicit first line in a direct user message selects a Chat skill ID.
export function splitInput(message, find=lookup) {
  if (message?.role !== 'user' || message.source?.kind !== 'user' ||
      !Array.isArray(message.content) || !message.content.every(text)) fail('仅接受用户纯文本输入')
  const raw = message.content.map(b => b.text).join('')
  if (!raw.trim()) fail('不能发送空消息')
  if (!raw.startsWith('#chat:')) return { body: raw }
  const header = /^#chat:([a-z][a-z0-9-]*)[ \t]*\r?\n/.exec(raw)
  if (!header || !raw.slice(header[0].length).trim()) fail('请在技能选择行下方输入问题')
  return { body: raw.slice(header[0].length), system: promptFor(header[1],find) }
}

// Restore from DSH's durable system message. Never interpret old prompt text as a path.
export function restorePrompt(session, find=lookup) {
  const log = session.snapshotEvents()
  const nodes = session.surface?.nodes.map(seq => log[seq]) ?? log
  const event = nodes.findLast(e => e.type === 'system/message' && e.data.message.content.length)
  if (!event) return BASE
  const content = event.data.message.content
  const saved = content.length === 1 && text(content[0]) ? content[0].text : undefined
  return currentPrompt(saved,find)
}

// Never keep a removed or replaced custom skill active in a live or restored session.
export function currentPrompt(saved,find=lookup) {
  if (saved === BASE) return BASE
  const id = saved?.match(/\[Chat Skill ([a-z][a-z0-9-]*) v/)?.[1]
  if (id && !lookup(id) && find!==lookup && (!find(id)||saved!==promptFor(id,find))) return BASE
  if (!id || saved !== promptFor(id,find)) fail('技能或提示词版本已变化，请重新选择技能或使用 #chat:off')
  return saved
}

export function checkHistory(list,find=lookup) {
  let lastSystem
  for (const msg of list) {
    if (!Array.isArray(msg.content)) fail('无效的消息格式')
    switch (msg.role) {
      case 'system': {
        const value = msg.content[0]?.text
        const id = typeof value === 'string' && value.match(/\[Chat Skill ([a-z][a-z0-9-]*) v/)?.[1]
        if (msg.source?.kind !== 'system-prompt' || msg.content.length !== 1 || !text(msg.content[0]) ||
            (value !== BASE && (!id || promptFor(id,find) !== value))) fail('额外系统提示')
        lastSystem = value
        break
      }
      case 'user':
        if (msg.source?.kind !== 'user' || !msg.content.every(text)) fail('检测到非对话上下文')
        break
      case 'assistant':
        if (msg.source?.kind !== 'model' || !msg.content.every(b => text(b) || b.type === 'reasoning')) fail('不允许的历史回复')
        break
      default: fail('不允许的消息角色')
    }
  }
  return lastSystem
}

function checkRequest(options, binding) {
  const { sessionId, system, userId, body } = binding
  if (!sessionId || options.sessionId !== sessionId || !system || !body || !userId ||
      options.system !== undefined || !empty(options.tools) ||
      (options.toolHistory !== undefined && (!options.toolHistory ||
       !empty(options.toolHistory.tools) || !empty(options.toolHistory.updates)))) fail('请求包含额外能力或会话未绑定')
  const list = options.messages
  if (!Array.isArray(list) || list.length < 2) fail('缺少用户问题')
  const lastSystem = checkHistory(list,binding.find)
  let expected = 'user'
  for (const msg of list) {
    if (msg.role === 'system') continue
    if ((msg.role !== expected && !(binding.branch && msg.role==='user' && expected==='assistant')) || !msg.content.some(b => text(b) && b.text.trim()) ||
        msg.content.some(b => b.isTemplate)) fail('历史问答未正确配对')
    expected = expected === 'user' ? 'assistant' : 'user'
  }
  const last = list.at(-1)
  if (list[0].role !== 'system' || lastSystem !== system || last.role !== 'user' ||
      last.id !== userId || last.content.map(b => b.text).join('') !== body) fail('请求与本轮对话不一致')
}

export async function* chatStream(options, binding, next) {
  checkRequest(options, binding)
  let done = false
  const written = new Set()
  for await (const frame of next()) {
    if (done) fail('流结束后出现额外事件')
    switch (frame.type) {
      case 'block-start':
        if (!reply(frame.blockType)) fail('模型尝试调用工具或返回不支持的内容')
        break
      case 'block-end':
        if (!reply(frame.block?.type)) fail('不允许的回复块')
        if (frame.block.type === 'text') {
          if (frame.block.text.trim()) written.add(frame.index)
          else written.delete(frame.index)
        }
        break
      case 'text-delta':
        if (frame.text.trim()) written.add(frame.index)
        break
      case 'reasoning-delta':
      case 'usage': break
      case 'finish':
        if (!['stop', 'max-tokens', 'error', 'aborted'].includes(frame.reason?.kind)) fail('不允许的结束原因')
        done = true
        if (!written.size && ['stop', 'max-tokens'].includes(frame.reason.kind)) {
          yield { type:'finish', reason:{ kind:'error', failure:{ code:'EMPTY_RESPONSE', message:'回复没有正文，请重试' } } }
          continue
        }
        break
      default: fail('不允许的流式事件')
    }
    yield frame
  }
  if (!done && !options.signal?.aborted) fail('回复流提前结束')
}
