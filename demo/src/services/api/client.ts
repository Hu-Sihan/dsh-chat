import { streamReply } from '../../bridge.js'
import type { MessageStreamEvent } from './types.js'

export type ConversationText = { role: 'user' | 'assistant'; content: string }
export type ApiErrorKind = 'stream' | 'interrupted' | 'protocol'

export class ApiError extends Error {
  readonly kind: ApiErrorKind
  constructor(kind: ApiErrorKind, message: string) {
    super(message)
    this.name = 'ApiError'
    this.kind = kind
  }
}

/**
 * Convert the DSH delta stream into the Demo's native block lifecycle.
 * The bridge owns authentication, model selection and cancellation.
 */
export async function* streamMessage(
  messages: ConversationText[],
  signal: AbortSignal,
  thinking: boolean,
  scope?: {workspace:string;locations:string[]}
): AsyncGenerator<MessageStreamEvent> {
  let active: 'text' | 'reasoning' | undefined
  let index = -1
  signal.throwIfAborted()
  for await (const frame of streamReply(messages, signal, thinking, scope)) {
    signal.throwIfAborted()
    if (frame.type === 'error') throw new ApiError('stream', frame.message)
    if (frame.type === 'finish') {
      if (active) yield { type: 'content_block_stop', index }
      yield {
        type: 'message_delta',
        delta: { stop_reason: frame.reason === 'max-tokens' ? 'max_tokens' : 'end_turn', stop_sequence: null },
      }
      return
    }
    if (frame.type !== 'text' && frame.type !== 'reasoning') {
      throw new ApiError('protocol', '无法识别的回复类型')
    }
    if (!frame.text) continue
    if (frame.type !== active) {
      if (active) yield { type: 'content_block_stop', index }
      active = frame.type
      index++
      yield {
        type: 'content_block_start',
        index,
        content_block: active === 'text'
          ? { type: 'text', text: '' }
          : { type: 'thinking', thinking: '', signature: '' },
      }
    }
    yield {
      type: 'content_block_delta',
      index,
      delta: active === 'text'
        ? { type: 'text_delta', text: frame.text }
        : { type: 'thinking_delta', thinking: frame.text },
    }
  }
  signal.throwIfAborted()
  throw new ApiError('interrupted', '生成中断，请重试')
}
