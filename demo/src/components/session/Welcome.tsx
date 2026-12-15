import { useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTheme } from '../../app/theme.js'
import { useNative, dispatchNative } from '../../bridge.js'
import { MessageList } from '../messages/MessageList.js'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import { ChatInput } from '../chatInput/ChatInput.js'
import { MobileHeader } from './MobileHeader.js'
import styles from './Welcome.module.css'

// Render in normal Work document flow, with Demo styles scoped to messages only.
function useTranscript(id?: string) {
  const [target,setTarget]=useState<{root:ShadowRoot;scroll:HTMLElement}>()
  // The same session can be reopened with a newly mounted Work slot.
  const scroll=id?window.frameElement?.closest<HTMLElement>('[data-conversation-scroll]'):null
  const host=scroll?.querySelector<HTMLElement>('[data-dc-flow]')
  useLayoutEffect(()=>{
    if(!host||!scroll)return
    const root=host.shadowRoot??host.attachShadow({mode:'open'})
    const style=host.ownerDocument.createElement('style')
    style.textContent=Array.from(document.querySelectorAll('style'),s=>s.textContent).join('\n')
      .replaceAll('KaTeX_','DSHChatKaTeX_').replaceAll(':root',':host').replace(/(^|[{},\s])body(?=[.\s,{:\[])/g,'$1[data-dc-messages]')
    // Chromium resolves @font-face in the portal's document, not its shadow tree.
    const fonts=host.ownerDocument.createElement('style')
    fonts.textContent=Array.from(document.styleSheets).flatMap(sheet=>
      Array.from(sheet.cssRules).filter(rule=>rule.type===CSSRule.FONT_FACE_RULE&&rule.cssText.includes('KaTeX_'))
        .map(rule=>rule.cssText.replaceAll('KaTeX_','DSHChatKaTeX_'))).join('\n')
    host.append(fonts)
    root.append(style)
    setTarget({root,scroll})
    return ()=>{style.remove();fonts.remove()}
  },[host,scroll])
  return target?.root.host===host?target:undefined
}

/** 新对话：问候语 + 输入框。桌面端居中；移动端输入框吸底 */
export const Welcome = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const native=useNative()
  const docked=native?.docked
  const target=useTranscript(docked?native.id:undefined)
  const theme=useTheme()
  return (
    <div data-dc-welcome="" className={styles.container}>
      {isMobile && !docked ? <MobileHeader /> : null}
      {docked && native.messages && target && createPortal(
        <div data-dc-messages="" className={theme} data-ds-dark-theme={theme==='dark'?'dark':undefined}>
          {native.hasMore && <button disabled={native.loadingOlder}
            onClick={()=>void dispatchNative({op:'older',id:native.id}).catch(()=>{})}>加载更早的消息</button>}
          <MessageList nativeScroll={target.scroll} key={native.id} streaming={native.running} footer={null}
            session={{id:native.id,title:'',createdAt:0,updatedAt:0,messages:native.messages,rootMessageId:native.rootMessageId}} />
        </div>,target.root
      )}
      <div className={styles.welcome}>
        <div data-dc-title="" className={styles.greeting}>{t('welcomeMessageChat250808')}</div>
        <ChatInput sessionId={null} />
        {isMobile ? <div className={styles.caveat}>{t('contentCaveat')}</div> : null}
      </div>
    </div>
  )
}
