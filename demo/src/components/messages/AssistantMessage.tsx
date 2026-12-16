import {ImageAsLink} from '../markdown/Link.js'
import {links,poolEvent} from '../../services/chat/pool.js'
import { nativeHost } from '../../bridge.js'
import { useTranslate } from '../../i18n/index.js'
import clsx from 'clsx'
import { memo } from 'react'
import { IconRefreshOutline16, IconWarningOutline16 } from '../base/icons.js'
import { describeReply } from '../../services/chat/describe.js'
import { regenerateReply } from '../../services/chat/store.js'
import type { AssistantMessage as AssistantMessageType } from '../../services/chat/types.js'
import { IconButton } from '../base/IconButton.js'
import { Markdown } from '../markdown/Markdown.js'
import { SiteThumbnails } from '../search/SiteLogo.js'
import { toggleSearchPanel, useSearchPanel } from '../search/searchPanelState.js'
import { CopyButton } from './CopyButton.js'
import { ReplyArea } from './ReplyArea.js'
import { buildReplyView } from '../../services/chat/view.js'
import { useReplyView } from './useReplyView.js'
import {
  BranchSwitcher,
  type MessageVersions,
  type SelectMessageVersion,
} from './BranchSwitcher.js'
import styles from './AssistantMessage.module.css'



const operations:Record<string,string>={get_time:'时间换算',web_search:'智能搜索',search_attachment:'检索附件',calculate:'计算',analyze_table:'统计分析',create_chart:'绘制图表',extract_text:'提取文本',format_json:'格式化 JSON',dedupe_lines:'按行去重',sort_lines:'按行排序',replace_text:'替换文本',edit_office:'编辑文档',convert_pdf:'转为 PDF'}
const states={running:'进行中',done:'已完成',failed:'失败',skipped:'已跳过',cancelled:'已停止'}

export const AssistantMessage = memo(function AssistantMessage({
  sessionId,
  message,
  isLast,
  streaming,
  busy,
  versions,
  onSelectVersion,
}: {
  sessionId: string
  message: AssistantMessageType
  isLast: boolean
  streaming: boolean
  busy: boolean
  versions: MessageVersions
  onSelectVersion: SelectMessageVersion
}) {
  const t = useTranslate()
  const calls=nativeHost?message.calls:undefined
  const tail=calls?.at(-1)?.at??0
  const segment=(from:number,to?:number)=>{
    const blocks=message.blocks.slice(from,to)
    return {...message,blocks,thinking:blocks.some(b=>b.type==='thinking')}
  }
  const final=tail?segment(tail):message
  const view = useReplyView(final, streaming)
  const panelEntry = useSearchPanel((state) => state.entry)
  const notice = streaming ? null : describeReply(message)
  // 安全拒绝：已下发的思考与正文按协议丢弃，只显示模板答复。
  const refused = message.stopReason === 'refusal'
  const answer = refused ? null : view.answer
  const responseText = [answer?.text, notice?.presentation === 'response' ? notice.text : null]
    .filter(Boolean)
    .join('\n\n')
  const copyText = responseText || notice?.text
  const waiting = streaming && view.steps.length === 0 && !view.answer && !message.thinking
  const summaryEntry = `${message.id}-summary`
  return (
    <div className={styles.message}>
      {!refused && calls?.map((call,i)=>{
        const chunk=segment(calls[i-1]?.at??0,call.at??0)
        const prior=buildReplyView(chunk,false)
        const status=call.status==='running'&&!streaming?'cancelled':call.status
        const title=call.skill?(call.origin==='model'?'模型调用技能':call.origin==='host'?'宿主加载技能':'技能'):call.tool==='create_file'?'生成文件':call.tool==='read_attachment'?'读取附件':operations[call.operation||call.tool]||'处理附件'
        return <div key={call.index} data-dc-action={call.tool}>
          {!!chunk.blocks.length&&<ReplyArea message={chunk} view={prior} streaming={false} hasResponse={true}/>}
          {prior.answer&&<Markdown className="ds-assistant-message-main-content" content={prior.answer.markdown} loading={false} cacheKey={message.id+':'+call.index} disableLink={false} sources={prior.sources}/>}
          <div data-dc-skill={call.skill?call.name:undefined} data-dc-tool={call.skill?undefined:call.tool} data-state={status} title={call.tool}
          className={styles.tool} role="status">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M5 4 1.5 8 5 12M11 4l3.5 4-3.5 4M9.5 2 6.5 14"/>
          </svg>
          <span>{title}</span>
          <span title={call.name}>{call.name}</span>
          <span>{states[status]}</span>
          </div>
          {call.error&&<details style={{fontSize:13,overflowWrap:'anywhere',marginBottom:10}}>
            <summary style={{cursor:'pointer'}}>查看工具返回</summary>
            <div>{call.error}</div>
          </details>}
        </div>
      })}
      {refused ? null : (
        <ReplyArea
          message={final}
          view={view}
          streaming={streaming}
          hasResponse={!!responseText}
        />
      )}
      {answer ? (
        <Markdown
          className="ds-assistant-message-main-content"
          content={answer.markdown}
          loading={streaming}
          cacheKey={message.id}
          disableLink={false}
          sources={view.sources}
        />
      ) : null}
      {waiting ? (
        <div className={styles.waiting}>
          {[0, 1, 2].map((index) => (
            <span key={index} className={styles.waitingDot} />
          ))}
        </div>
      ) : null}
      {notice?.presentation === 'response' ? (
        <Markdown
          className="ds-assistant-message-main-content"
          content={notice.text}
          loading={false}
          cacheKey={`${message.id}-template`}
          disableLink={false}
        />
      ) : notice ? (
        <div className={styles.notice}>
          <IconWarningOutline16 />
          <span>
            {notice.text}
          </span>
        </div>
      ) : null}
      {!streaming && !refused && view.searchResults.length > 0 ? (
        <div
          className={clsx(styles.summary, panelEntry === summaryEntry && styles.summaryActive)}
          onClick={() => toggleSearchPanel(summaryEntry, view.searchResults)}
        >
          <SiteThumbnails sources={view.searchResults} />
          <span>
            {t(
              view.searchResults.length === 1 ? 'messageSearchSummary' : 'messageSearchSummaries',
              { count: view.searchResults.length }
            )}
          </span>
        </div>
      ) : null}
      {!streaming && nativeHost && message.outputs?.map(({location,name})=>
        /\.png$/i.test(location)&&!responseText.includes('attach://'+location) ?
          <div key={location} data-dc-chart=""><ImageAsLink node={{type:'image',url:'attach://'+location,alt:name}}/></div> : null)}
      {!streaming && nativeHost && !!message.outputs?.length && (
        <section className={styles.results} aria-label="本轮生成的文件">
          {message.outputs.map(({name,location})=>{
            const ext=location.split('.').pop()!.toLowerCase()
            const kind=ext==='docx'?'Word':ext==='xlsx'?'Excel':ext.toUpperCase()
            const md=links.attachment(name,location)
            return <div className={styles.result} data-dc-output={ext} key={location}>
              <span aria-hidden="true">{kind==='Word'?'W':kind==='Excel'?'X':kind.slice(0,4)}</span>
              <div><strong title={name}>{name}</strong><small>{kind}</small></div>
              <button type="button" aria-label={'打开 '+name} onClick={()=>poolEvent({op:'activate',md})}>打开 ↗</button>
              <CopyButton text={md}/>
            </div>
          })}
        </section>
      )}
      {streaming ? null : (
        <div className={styles.bottom}>
          <BranchSwitcher versions={versions} disabled={busy} onSelect={onSelectVersion} />
          <div className={clsx(styles.actions, isLast && styles.alwaysShow)}>
            {copyText ? <CopyButton text={copyText} /> : null}
            {!nativeHost && <IconButton
              icon={<IconRefreshOutline16 />}
              tooltip={t('regenerate')}
              tooltipPlacement="bottom"
              disabled={busy || refused}
              onClick={() => {
                regenerateReply(sessionId, message.id)
              }}
            />}
          </div>

        </div>
      )}
    </div>
  )
})
