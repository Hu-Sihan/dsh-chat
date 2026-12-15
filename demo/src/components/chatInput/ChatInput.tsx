import {useReferences} from './useReferences.js'
import {links,identify,poolEvent} from '../../services/chat/pool.js'
import clsx from 'clsx'
import { memo, useLayoutEffect, useRef, useState } from 'react'
import { IconMicOutline16, IconMicFill16, IconPaperclipOutline16, IconSendOutline16, IconStopFill16, IconThinkOutline14, IconGlobeLanguageOutline14 } from '../base/icons.js'
import { setThinking, useSettings } from '../../services/settings.js'
import { useIsMobile } from '../../app/viewport.js'
import { draftKey, sendMessage, stopReply, useChatStore } from '../../services/chat/store.js'
import { clearSentDraft, EMPTY_DRAFT, getDraft, readDraftFiles, setDraftFiles, setDraftText, useDrafts } from '../../services/chat/drafts.js'
import { Tooltip } from '../base/Tooltip.js'
import { ModelPicker } from './ModelPicker.js'
import { Select } from '../base/Select.js'
import { useTranslate } from '../../i18n/index.js'
import { nativeHost, useNative, dispatchNative, canThink, selectModel, useCatalog, changeControls, nativeModel } from '../../bridge.js'
import { draftSurface } from './draft-cards.js'
import { useVoice } from './useVoice.js'
import styles from './ChatInput.module.css'

export const ChatInput = memo(function ChatInput({ sessionId }: { sessionId: string | null }) {
  return <Input key={sessionId === null ? 'new' : `session:${sessionId}`} sessionId={sessionId} />
})

// 同名模型可以来自不同服务商，按一对 ID 区分，显示名称不参与选择。
const modelKey = (item: { provider: string; model: string }) =>
  JSON.stringify([item.provider, item.model])

const Input = ({ sessionId }: { sessionId: string | null }) => {
  const t = useTranslate()
  const native=useNative()
  const key = useChatStore(state => draftKey(native?.docked?native.id:sessionId,state.draftWorkspaceId))
  const { text, attachments } = useDrafts((state) => state.drafts.get(key) ?? EMPTY_DRAFT)
  const demoStreaming = useChatStore(
    (state) => sessionId !== null && Object.hasOwn(state.streaming, sessionId)
  )
  const streaming=native?.running??demoStreaming
  const importingHistory = useChatStore((state) => state.importingHistory)
  const webSearch = useSettings((state) => state.search)
  const preferThinking = useSettings((state) => state.thinking)
  const en = useSettings((state) => state.locale.startsWith('en'))
  const isMobile = useIsMobile()
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const rail=useRef<HTMLDivElement>(null)
  const [reading, setReading] = useState(false)
  const [fileError, setFileError] = useState('')
  const workspace=useChatStore(state=>state.draftWorkspaceId)
  const refs=useReferences(key,workspace,textareaRef,reading||importingHistory,setFileError)
  const { recording, toggleVoice, voiceError } = useVoice(key, textareaRef, en)
  // Keep consecutive drops and pastes in order, including batches with
  // identical filenames. Finish decoding before Work takes a snapshot.
  const pending=useRef<Promise<void>|null>(null)
  useLayoutEffect(()=>{
    if(sessionId!==null)return
    const flush=(event:Event)=>{
      const detail=(event as CustomEvent).detail
      if(pending.current) detail.ready=pending.current
    }
    window.addEventListener('dc-flush-images',flush)
    return ()=>window.removeEventListener('dc-flush-images',flush)
  },[sessionId])
  const attach = (list: FileList | File[] | null) => {
    if (!list?.length || importingHistory || (reading && !pending.current)) return
    const files=Array.from(list)
    setReading(true)
    setFileError('')
    const task=(pending.current??Promise.resolve()).then(async()=>{
      const current=getDraft(key).attachments
      const next=await readDraftFiles(files,current,en)
      if(getDraft(key).attachments===current) setDraftFiles(key,next)
    }).catch((error:Error)=>setFileError(error.message)).finally(()=>{
      if(pending.current===task) {
        pending.current=null
        setReading(false)
      }
    })
    pending.current=task
  }
  useLayoutEffect(() => {
    if(!nativeHost||!native)return
    const receive=(e:Event)=>{
      const {files,folder}=(e as CustomEvent).detail
      if(folder){setFileError(en?'Choose files, not folders.':'请拖入具体文件，暂不支持文件夹。');return}
      attach(files)
    }
    window.addEventListener('dc-attachment-drop',receive)
    return ()=>window.removeEventListener('dc-attachment-drop',receive)
  },[key,native?.id,reading,importingHistory,en])
  useLayoutEffect(() => { setFileError('') }, [key])
  const togglesRef = useRef<HTMLDivElement>(null)
  const composing = useRef(false)
  const compositionEnd = useRef(-Infinity)
  const { current, models, loading, error } = useCatalog()
  const selected = current ? models.find((item) => modelKey(item) === modelKey(current)) : null
  const available = canThink(selected ?? undefined)
  const thinking = available && preferThinking
  const efforts = selected?.efforts.filter(effort => effort.id !== 'off') ?? []
  const modelLabel = en ? 'Model' : '模型'
  const effortLabel = en ? 'Thinking effort' : '思考强度'
  const ink=useRef<HTMLDivElement>(null)
  const surface=useRef<ReturnType<typeof draftSurface>|null>(null)
  useLayoutEffect(()=>{
    if(!rail.current||!ink.current||!textareaRef.current)return
    const view=draftSurface(ink.current,rail.current,textareaRef.current,
      md=>!!poolEvent({op:'activate',md}).opened)
    surface.current=view
    return ()=>{view.dispose();surface.current=null}
  },[])
  useLayoutEffect(()=>{
    surface.current?.update(refs.view,attachments,f=>{
      if(!reading) {
        if(!f.image){
          const token=links.attachment(f.name,f.location??identify(f.raw).address)
          const md=getDraft(key).text.split(token).join('')
          setDraftText(key,f.pathToken?md.split(f.pathToken).join(''):md)
        }
        setDraftFiles(key,attachments.filter(item=>item!==f))
        setFileError('')
      }
    },null,en)
    if(ink.current&&textareaRef.current)ink.current.scrollTop=textareaRef.current.scrollTop
  },[key,refs.view,attachments,reading,en])
  const canSend = (!nativeHost||!!native) && !refs.busy && !importingHistory && !streaming && !loading && current !== null && !reading && !recording && (!!text.trim() || !!attachments.length)
  const defaultEffort = en ? 'Default' : '默认'
  const notice = voiceError || fileError || error || (loading
    ? en ? 'Loading DSH models…' : '正在加载 DSH 模型…'
    : !current ? (en ? 'Select a model in DSH to start chatting.' : '请先在 DSH 中选择可用模型') : '')

  useLayoutEffect(() => {
    const toggles = togglesRef.current
    if (!toggles) return
    const updateLabels = () => {
      toggles.classList.remove(styles.collapsedToggles)
      toggles.classList.toggle(styles.collapsedToggles, toggles.scrollWidth > toggles.clientWidth)
    }
    updateLabels()
    const observer = new ResizeObserver(updateLabels)
    observer.observe(toggles)
    return () => observer.disconnect()
  }, [t, thinking, efforts.length, current?.reasoningEffort])

  const send = async () => {
    if (!canSend || composing.current) return
    refs.dismiss()
    const initial=getDraft(key)
    if(attachments.length){
      if(!workspace){setFileError('请先选择工作区以保存附件');return}
      setReading(true)
      try{
        if(attachments.length>5||attachments.reduce((n,f)=>n+f.size,0)>20*1024*1024)
          throw Error('最多 5 个文件，合计不超过 20 MB。')
        // The pool must acknowledge the real address before a model request
        // is allowed to refer to it. Never substitute the local file body.
        const stored=await poolEvent({op:'archive',workspace,files:attachments}).task
        if(!stored||stored.length!==attachments.length)throw Error('附件保存未完成，请重试')
        if(!textareaRef.current||getDraft(key)!==initial||useChatStore.getState().draftWorkspaceId!==workspace)return
        let md=initial.text
        const saved=attachments.map((f,i)=>{
          const {location,id}=stored[i]
          const stable=links.attachment(f.name,location)
          const token=links.attachment(f.name,f.location??identify(f.raw).address)
          md=md.split(token).join(stable)
          if(f.pathToken)md=md.split(f.pathToken).join(stable)
          return {...f,location,poolId:id}
        })
        setDraftFiles(key,saved)
        if(md!==initial.text)setDraftText(key,md)
      }catch(err){setFileError((err as Error).message);return}
      finally{setReading(false)}
    }
    if(nativeHost){
      if(!native||!current)return
      const draft=getDraft(key)
      const linked=new Set(links.parse(draft.text).map(t=>t.url))
      const lines=[draft.text]
      const locations:string[]=[]
      for(const file of draft.attachments){
        if(!file.location){setFileError('附件尚未保存');return}
        const url='attach://'+file.location
        if(!linked.has(url))lines.push(links.attachment(file.name,file.location))
        linked.add(url)
        if(!locations.includes(file.location))locations.push(file.location)
      }
      setReading(true)
      try{
        await dispatchNative({op:'send',id:native.id,workspace,locations,webSearch,text:lines.filter(Boolean).join('\n\n'),
          model:nativeModel()})
        if(getDraft(key)===draft)clearSentDraft(key)
        setFileError('')
      }catch(e){setFileError((e as Error).message||'发送失败，草稿已保留')}
      finally{setReading(false)}
      return
    }
    if(!sendMessage(sessionId))return
    if (isMobile) textareaRef.current?.blur()
    else textareaRef.current?.focus()
  }

  return (
    <div
      data-dc-input={sessionId === null ? '' : undefined}
      data-dc-drop-lang={en?'en':'zh'}
      data-dc-drop-blocked={importingHistory||(reading&&!pending.current)||attachments.length>=5}
      className={clsx(styles.wrapper, sessionId === null ? styles.home : styles.session)}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          textareaRef.current?.focus({ preventScroll: true })
        }
      }}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) event.preventDefault()
      }}
      onDrop={(event) => {
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault()
          void attach(event.dataTransfer.files)
        }
      }}
    >
      {refs.menu}
      <input type="file" hidden multiple ref={picker}
        onChange={event => {
          void attach(event.target.files)
          event.target.value = ''
        }}
      />
      <div ref={rail} />
      <div data-dc-editor="" className={styles.textareaWrapper}>
        <textarea
          ref={textareaRef}
          className={clsx(styles.textarea,styles.hasLinks)}
          title={refs.view.chips.map(t=>t.raw).join('\n')||undefined}
          onScroll={e=>{
            const mirror=e.currentTarget.nextElementSibling
            if(mirror)mirror.scrollTop=e.currentTarget.scrollTop
          }}
          onCopy={e=>{
            const {selectionStart:a,selectionEnd:b}=e.currentTarget
            const chips=refs.view.chips
            if(!chips.some(t=>a<=t.left&&b>=t.right))return
            if(chips.some(t=>a>t.left&&a<t.right||b>t.left&&b<t.right))return
            const md=links.clipboard(text.slice(refs.view.raw(a),refs.view.raw(b)))
            e.clipboardData.setData('text/plain',md)
            e.clipboardData.setData('text/markdown',md)
            e.preventDefault()
          }}
          placeholder={t('chatInputPlaceholderChat')}
          aria-label={t('chatInputPlaceholderChat')}
          rows={2}
          autoFocus={!isMobile}
          disabled={importingHistory}
          readOnly={nativeHost&&reading}
          value={refs.view.value}
          aria-expanded={refs.expanded}
          onChange={event=>{
            const el=event.currentTarget
            setDraftText(key,refs.view.change(el.value,el.selectionStart))
            if(!composing.current)refs.track(el)
          }}
          onBlur={refs.dismiss}
          onClick={event=>refs.track(event.currentTarget)}
          onMouseDown={(event) => {
            if (isMobile && event.button === 0 && document.activeElement !== event.currentTarget) {
              event.preventDefault()
              event.currentTarget.focus({ preventScroll: true })
            }
          }}
          onKeyUp={event=>{
            if(!composing.current&&['ArrowLeft','ArrowRight','Home','End'].includes(event.key))refs.track(event.currentTarget)
          }}
          onCompositionStart={() => { composing.current = true; refs.dismiss() }}
          onCompositionEnd={() => {
            composing.current = false
            compositionEnd.current = performance.now()
            if(textareaRef.current)refs.track(textareaRef.current)
          }}
          onKeyDown={(event) => {
            if(!composing.current && refs.keydown(event))return
            if (event.key !== 'Enter' || event.shiftKey) return
            if (event.nativeEvent.isComposing || event.keyCode === 229 || composing.current) return
            event.preventDefault()
            if (!event.repeat && performance.now() - compositionEnd.current > 12) send()
          }}
          onPaste={(event) => {
            if (event.clipboardData.files.length) {
              event.preventDefault()
              void attach(event.clipboardData.files)
              return
            }
            const value=event.clipboardData.getData('text/markdown')||event.clipboardData.getData('text/plain')
            if(!links.parse(value).length||composing.current)return
            const el=event.currentTarget
            const a=el.selectionStart,b=el.selectionEnd
            if(refs.view.chips.some(t=>a>t.left&&a<t.right||b>t.left&&b<t.right))return
            event.preventDefault()
            refs.dismiss()
            const pasted=links.clipboard(value)
            const next=text.slice(0,refs.view.raw(a))+pasted+text.slice(refs.view.raw(b))
            setDraftText(key,next)
            const pos=a+links.project(pasted).value.length
            requestAnimationFrame(()=>{if(textareaRef.current===el&&getDraft(key).text===next)el.setSelectionRange(pos,pos)})
          }}
        />
        <div ref={ink} className={clsx(styles.mirror,styles.linkMirror)} aria-hidden />
      </div>
      {notice && <div role="status" className={styles.notice}>{notice}</div>}
      <div className={styles.functionRow}>
        <div ref={togglesRef} className={styles.toggles}>
          <Tooltip content={t('deactivatedThinkTooltip')}>
            <button
              type="button"
              className={clsx(styles.toggle, thinking && styles.selected)}
              aria-label={t('thinkingSwitch')}
              aria-pressed={thinking}
              disabled={!available}
              onClick={() => nativeHost ? changeControls({thinking:!thinking}) : setThinking(!thinking)}
            >
              <IconThinkOutline14 />
              <span className={styles.toggleLabel}>{t('thinkingSwitch')}</span>
            </button>
          </Tooltip>
          {nativeHost && (
            <button type="button" data-chat-search=""
              className={clsx(styles.toggle, webSearch && styles.selected)}
              aria-label={t('search')} aria-pressed={webSearch} disabled={reading}
              title={en ? 'Allow web searches via DSH' : '允许模型通过 DSH 查询公开网页'}
              onClick={() => changeControls({search:!webSearch})}>
              <IconGlobeLanguageOutline14 />
              <span className={styles.toggleLabel}>{t('search')}</span>
            </button>
          )}
          {!nativeHost && thinking && current && efforts.length > 0 && (
            <span data-chat-effort="" className={styles.effort}>
              <Select
                ariaLabel={effortLabel}
                value={current.reasoningEffort ?? ''}
                placeholder={defaultEffort}
                disabled={loading || streaming}
                options={[
                  ...efforts.map((effort) => ({ value: effort.id, label: effort.name || effort.id })),
                  ...(current.reasoningEffort ? [{ value: '', label: defaultEffort }] : []),
                ]}
                onChange={(reasoningEffort) => {
                  selectModel({
                    provider: current.provider,
                    model: current.model,
                    ...(reasoningEffort ? { reasoningEffort } : {}),
                  })
                }}
              />
            </span>
          )}
        </div>
        <div className={styles.right}>
          {nativeHost ? (
            <ModelPicker key={native?.id} current={current} models={models} thinking={thinking}
              disabled={loading || streaming || reading} en={en}/>
          ) : <span data-chat-model="" className={styles.model}>
            <Select
              ariaLabel={modelLabel}
              value={current ? modelKey(current) : ''}
              placeholder={current?.model || (loading ? (en ? 'Loading…' : '加载中…') : modelLabel)}
              disabled={loading || streaming || models.length === 0}
              options={models.map((item) => ({
                value: modelKey(item),
                label: (item.name || item.model) + ' · ' + item.provider,
              }))}
              onChange={(value) => {
                const item = models.find((candidate) => modelKey(candidate) === value)
                if (item && (!current || value !== modelKey(current))) {
                  selectModel({ provider: item.provider, model: item.model })
                }
              }}
            />
          </span>}
          <Tooltip content={recording ? t('voiceInputStop') : t('voiceInput')}>
            <button type="button" className={styles.inputTool}
              aria-label={recording ? t('voiceInputStop') : t('voiceInput')}
              data-dc-voice="" aria-pressed={recording} disabled={importingHistory} onClick={toggleVoice}>
              {recording ? <IconMicFill16 /> : <IconMicOutline16 />}
            </button>
          </Tooltip>
          <Tooltip content={en ? 'Attach images or files' : '添加图片或文件'}>
            <button type="button" className={styles.inputTool}
              data-dc-attach="" aria-label={en ? 'Attach files' : '添加附件'}
              disabled={reading || importingHistory} onClick={() => picker.current?.click()}>
              <IconPaperclipOutline16 />
            </button>
          </Tooltip>
          {streaming && (sessionId||native) ? (
            <button
              type="button"
              className={styles.sendButton}
              data-dc-stop="" aria-label={t('chatInputStopButtonTooltip')}
              onClick={() => native?void dispatchNative({op:'stop',id:native.id}).catch(()=>setFileError('停止失败')):stopReply(sessionId!)}
            >
              <IconStopFill16 />
            </button>
          ) : (
            <button
              type="button"
              className={clsx(styles.sendButton, !canSend && styles.disabled)}
              data-dc-send="" aria-label={t('send')}
              aria-disabled={!canSend}
              disabled={!canSend}
              onClick={send}
            >
              <IconSendOutline16 />
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
