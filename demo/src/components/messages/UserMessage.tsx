import { nativeHost, editNative, useNative } from '../../bridge.js'
import {sentSurface} from '../chatInput/draft-cards.js'
import {links,poolEvent} from '../../services/chat/pool.js'
import {ReferenceText} from '../chatInput/useReferences.js'
import { loadFile } from '../../services/chat/db.js'
import type { FileAttachment } from '../../services/chat/types.js'
import { useTranslate } from '../../i18n/index.js'
import clsx from 'clsx'
import { memo, useMemo, useLayoutEffect, useRef, useState } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { IconEditOutline16 } from '../base/icons.js'
import { editMessage } from '../../services/chat/store.js'
import type { UserMessage as UserMessageType } from '../../services/chat/types.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import {
  BranchSwitcher,
  type MessageVersions,
  type SelectMessageVersion,
} from './BranchSwitcher.js'
import { CopyButton } from './CopyButton.js'
import styles from './UserMessage.module.css'

function NativeFiles({files}:{files:Array<{name:string;location:string;md:string}>}){
  const workspace=useNative()?.workspace
  const rail=useRef<HTMLDivElement>(null)
  useLayoutEffect(()=>{
    const root=rail.current
    if(!root||!workspace)return
    let active=true
    const open=(md:string)=>poolEvent({op:'activate',md})
    let release=sentSurface(root,files,open)
    const show=()=>{
      observer.disconnect()
      void poolEvent({op:'sent',workspace,files}).task?.then((meta:object[])=>{
        if(!active||!meta)return
        release()
        release=sentSurface(root,files.map((f,i)=>({...f,...meta[i]})),open)
      }).catch(()=>{})
    }
    const observer=new IntersectionObserver(entries=>{
      if(entries.some(e=>e.isIntersecting))show()
    },{rootMargin:'240px'})
    observer.observe(root)
    return ()=>{active=false;observer.disconnect();release()}
  },[workspace,files])
  return <div ref={rail} className={styles.files}/>
}

function SentFile({file}:{file:FileAttachment}){
  const [src,setSrc]=useState('')
  useLayoutEffect(()=>{
    if(!file.isImage)return
    let url='',alive=true
    void loadFile(file.id).then(blob=>{
      if(alive && blob){url=URL.createObjectURL(blob);setSrc(url)}
    }).catch(()=>{})
    return ()=>{alive=false;if(url)URL.revokeObjectURL(url)}
  },[file.id,file.isImage])
  return <span data-dc-sent-file="" title={file.name} style={{maxWidth:'100%',overflowWrap:'anywhere'}}>
    {file.isImage && src ? <img alt={file.name} src={src}
      style={{width:104,height:104,objectFit:'cover',borderRadius:14}}/> :
      <span style={{display:'inline-block',padding:'9px 14px',border:'1px solid #8884',borderRadius:14}}>{file.name}</span>}
  </span>
}

export const UserMessage = memo(function UserMessage({
  sessionId,
  message,
  retryUploadId,
  isFirst,
  isLast,
  busy,
  versions,
  onSelectVersion,
}: {
  sessionId: string
  message: UserMessageType
  /** 回答因补传附件失败可重试时为该回答 id */
  retryUploadId: string | null
  isFirst: boolean
  isLast: boolean
  busy: boolean
  versions: MessageVersions
  onSelectVersion: SelectMessageVersion
}) {
  const t = useTranslate()
  const order=message.locations?.join('|')
  const sent=useMemo(()=>nativeHost?links.sentParts(message.content,order?.split('|')):{body:message.content,files:[]},
    [message.content,order])
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(message.content)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const isMobile = useIsMobile()
  const [saving,setSaving]=useState(false)
  const [error,setError]=useState('')
  const canSend = !saving && !busy && draft.trim() !== ''

  useLayoutEffect(() => {
    const textarea = textareaRef.current
    if (editing && textarea) {
      textarea.style.height = 'auto'
      textarea.style.height = `${Math.min(textarea.scrollHeight, 202)}px`
    }
  }, [editing, draft])

  const sendEdit = async () => {
    if(!canSend)return
    if(nativeHost){
      setSaving(true)
      setError('')
      try{
        // Reuse only the original attachment references still present.
        const original=new Set(links.parse(message.content).map(t=>t.url))
        const locations=links.parse(draft).map(t=>t.url).filter(url=>original.has(url)&&/^attach:\/\/[a-f0-9]{64}\//.test(url)).map(url=>url.slice(9))
        await editNative(sessionId,message.id,draft.trim(),[...new Set(locations)])
        setEditing(false)
      }catch(e){setError((e as Error).message)}
      finally{setSaving(false)}
      return
    }
    if (canSend && editMessage(sessionId, message.id, draft.trim())) {
      setEditing(false)
    }
  }

  return (
    <div data-dc-turn-id={message.id} className={clsx(styles.container, isFirst && styles.isFirst)}>
      {!!sent.files.length && <NativeFiles files={sent.files}/>}
      {!!message.files.length && <div className={styles.files}>{message.files.map(file=><SentFile key={file.id} file={file}/>)}</div>}
      {editing ? (
        <div className={styles.editor}>
          <textarea
            ref={textareaRef}
            className={styles.textarea}
            aria-label={t('editMessage')}
            autoFocus
            rows={1}
            value={draft}
            disabled={busy||saving}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) {
                return
              }
              if (event.key === 'Escape') {
                setEditing(false)
              } else if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !isMobile) {
                event.preventDefault()
                sendEdit()
              }
            }}
          />
          {error?<div role="alert">{error}</div>:null}
          <div className={styles.editorActions}>
            <Button size="s" variant="outlined" onClick={() => setEditing(false)}>
              {t('cancel')}
            </Button>
            <Button size="s" disabled={!canSend} onClick={sendEdit}>
              {t('send')}
            </Button>
          </div>
        </div>
      ) : (
        <>
          {sent.body.trim() ? <div className={styles.bubble}><ReferenceText text={sent.body}/></div> : null}
          <div className={styles.bottom}>
            <div className={clsx(styles.actions, isLast && styles.alwaysShow)}>
              {message.content ? <CopyButton text={links.clipboard(message.content)} /> : null}
              <IconButton data-dc-edit=""
                icon={<IconEditOutline16 />}
                tooltip={t('editMessage')}
                tooltipPlacement="bottom"
                disabled={busy}
                onClick={() => {
                  setError('')
                  setDraft(message.content)
                  setEditing(true)
                }}
              />
            </div>
            <BranchSwitcher versions={versions} disabled={busy} onSelect={onSelectVersion} />
          </div>
        </>
      )}
    </div>
  )
})
