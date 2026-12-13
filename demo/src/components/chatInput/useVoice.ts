import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { getDraft, setDraftText } from '../../services/chat/drafts.js'

type Dictation = {
  lang: string
  processLocally?: boolean
  start(): void
  stop(): void
  abort(): void
  onresult: (event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void
  onerror: (event: { error: string }) => void
  onend: () => void
}
type SpeechWindow = Window & {
  SpeechRecognition?: new () => Dictation
  webkitSpeechRecognition?: new () => Dictation
}

// Do not silently switch to a remote speech service. If the local runtime
// cannot dictate, leave the caret in the editor for Windows voice typing.
export function useVoice(key: string | null, editor: RefObject<HTMLTextAreaElement | null>, en: boolean) {
  const current = useRef<Dictation | null>(null)
  const [recording, setRecording] = useState(false)
  const [voiceError, setError] = useState('')
  useLayoutEffect(() => {
    const cancel = () => {
      const engine = current.current
      current.current = null
      engine?.abort()
      setRecording(false)
      setError('')
    }
    const hidden = () => { if (document.hidden) cancel() }
    window.addEventListener('dc-park', cancel)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      window.removeEventListener('dc-park', cancel)
      document.removeEventListener('visibilitychange', hidden)
      cancel()
    }
  }, [key])

  const toggleVoice = () => {
    const fallback = en ? 'Local dictation unavailable. Press Win + H to dictate.' :
      '当前环境不支持本地转写。可按 Win + H 使用系统语音输入。'
    const win = window as SpeechWindow
    const Dictate = win.SpeechRecognition ?? win.webkitSpeechRecognition
    const input = editor.current
    input?.focus()
    if (current.current) {
      current.current.stop()
      return
    }
    setError('')
    try {
      const engine = Dictate && new Dictate()
      if (!engine || !('processLocally' in engine)) { setError(fallback); return }
      engine.processLocally = true
      engine.lang = en ? 'en-US' : 'zh-CN'
      current.current = engine
      engine.onresult = event => {
        if (current.current !== engine || !input) return
        const transcript = event.results[0]?.[0]?.transcript
        if (!transcript) return
        const { selectionStart: start, selectionEnd: end } = input
        const text = getDraft(key).text
        setDraftText(key, text.slice(0, start) + transcript + text.slice(end))
        requestAnimationFrame(() => {
          if (editor.current === input && input.isConnected) input.setSelectionRange(start + transcript.length, start + transcript.length)
        })
      }
      engine.onend = () => {
        if (current.current !== engine) return
        current.current = null
        setRecording(false)
      }
      engine.onerror = event => {
        if (current.current !== engine) return
        setError(event.error === 'not-allowed' ?
          (en ? 'Allow microphone access to dictate.' : '请允许麦克风访问后重试。') : fallback)
        engine.onend()
      }
      setRecording(true)
      engine.start()
    } catch {
      current.current = null
      setRecording(false)
      setError(fallback)
    }
  }
  return { recording, toggleVoice, voiceError }
}
