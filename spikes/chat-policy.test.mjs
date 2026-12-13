import test from 'node:test'
import assert from 'node:assert/strict'
import { chatInstructions, chatStream, installToolPolicy } from './chat-policy.mjs'
import { appendBranch, getVisibleMessages, selectVersion } from '../reference/chat-demo/src/services/chat/branches.ts'
import { canContinueReply, toRequestMessages } from '../reference/chat-demo/src/services/chat/reply.ts'

const user = id => ({ id, role: 'user', content: id, files: [] })
const assistant = (id, status = 'done') => ({ id, role: 'assistant', status, blocks: [{ type: 'text', text: id }] })

test('Demo | regenerating and restoring an answer restores its descendants', () => {
  const original = { messages: [user('q'), assistant('a'), user('q2'), assistant('a2')] }
  const fork = appendBranch(original, 'q', [assistant('alternative')])
  const ids = session => getVisibleMessages(session).map(m => m.id)
  assert.deepEqual(ids(fork), ['q', 'alternative'])
  assert.deepEqual(ids(selectVersion(fork, 'a')), ['q', 'a', 'q2', 'a2'])
})

test('Demo | failed and empty answers drop their questions, a partial stop survives', () => {
  const history = [user('one'), assistant('bad', 'error'), user('two'), assistant(''), user('three'), assistant('part', 'stopped')]
  const messages = toRequestMessages(history, user('four'))
  assert.deepEqual(messages.map(m => m.role), ['user', 'assistant', 'user'])
  assert.equal(messages[0].content, 'three')
  assert.equal(messages.at(-1).content, 'four')
})

test('Demo | continue requires an eligible prefix', () => {
  const reply = { ...assistant('part'), prefix: true, stopReason: 'max_tokens' }
  assert.equal(canContinueReply(reply), true)
  assert.equal(canContinueReply({ ...reply, stopReason: 'refusal' }), false)
  assert.equal(canContinueReply({ ...reply, prefix: false }), false)
})

test('Chat | bundled IDs only, no paths or inherited properties', () => {
  assert.match(chatInstructions('explain'), /例子/)
  for (const id of ['../explain', 'C:/skills/anything', 'constructor', '__proto__', 'file:///a', 'global']) {
    assert.throws(() => chatInstructions(id), /CHAT_UNKNOWN_SKILL/)
  }
})

test('Chat | scoped restrictions and unconditional guard are both disposed', () => {
  const calls = []
  const dispose = installToolPolicy({
    guard(fn) { assert.match(fn({}), /disables/); return () => calls.push('guard') },
    restrict(filter) { assert.deepEqual(filter, { allow: [] }); return () => calls.push('mask') },
  })
  dispose()
  assert.deepEqual(calls, ['mask', 'guard'])
})

const binding = { sessionId: 'chat-1', system: chatInstructions() }
const request = { sessionId: binding.sessionId, messages: [
  { role: 'system', content: [{ type: 'text', text: binding.system }] },
  { role: 'user', content: [{ type: 'text', text: '你好' }] },
] }
const finish = { type: 'finish', reason: { kind: 'stop' } }
const collect = stream => Array.fromAsync(stream)

test('Chat | reject work context and declarations before opening the model stream', async () => {
  let calls = 0
  const extra = (role, type) => ({ messages: [...request.messages, { role, content: [{ type }] }] })
  for (const patch of [
    { tools: [{ name: 'deepseek_read_url' }] }, { toolHistory: { tools: [], updates: [{}] } },
    { sessionId: 'work-2' }, { system: 'extra' }, extra('developer', 'text'), extra('tool', 'text'),
    extra('assistant', 'tool-call'), extra('user', 'file'), extra('system', 'text'),
  ]) {
    await assert.rejects(collect(chatStream({ ...request, ...patch }, binding, () => { calls++; return [finish] })), /CHAT_POLICY/)
  }
  assert.equal(calls, 0)
})

test('Chat | tool frames, unknown frames and incomplete streams fail closed', async () => {
  for (const chunk of [
    { type: 'block-start', blockType: 'tool-call' }, { type: 'tool-call-delta' },
    { type: 'block-end', block: { type: 'tool-call' } },
    { type: 'finish', reason: { kind: 'tool-calls' } }, { type: 'future-action' },
  ]) {
    await assert.rejects(collect(chatStream(request, binding, () => [chunk, finish])), /CHAT_POLICY/)
  }
  await assert.rejects(collect(chatStream(request, binding, () => [])), /CHAT_POLICY/)
})

test('Chat | thinking and text flow through with usage and finish', async () => {
  const frames = ['reasoning', 'text'].flatMap((type, index) => [
    { type: 'block-start', index, blockType: type },
    { type: type + '-delta', index, text: '片段' },
    { type: 'block-end', index, block: { type, text: '片段' } },
  ]).concat({ type: 'usage', usage: {} }, finish)
  assert.deepEqual(await collect(chatStream(request, binding, () => frames)), frames)
})
