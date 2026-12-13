// The rc.5 hero HOC receives the owner's scroll body wrapped in a
// HocContentBoundary. Keep the boundary and both child positions stable.
// If a future renderer changes this contract, keep the native transcript.
class ChatBoundary extends React.Component {
  constructor(props) { super(props); this.state={failed:false} }
  static getDerivedStateFromError() { return {failed:true} }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}
function withChatView(node, replacement, depth=0) {
  if (depth>6 || !React.isValidElement(node)) return node
  const inner=node.props.children
  if (Object.hasOwn(node.props,'data-conversation-scroll')) {
    if (!Array.isArray(inner) || inner.length!==2 ||
        !Object.hasOwn(inner[1]?.props ?? {},'data-composer-seat')) return node
    return React.cloneElement(node,null,h(ChatBoundary,{key:replacement.key,fallback:inner[0]},replacement),inner[1])
  }
  if (typeof node.type==='string' || !React.isValidElement(inner)) return node
  const next=withChatView(inner,replacement,depth+1)
  return inner===next ? node : React.cloneElement(node,null,next)
}

const threadCSS = `
[data-conversation-scroll]:has(> .dc-thread) {overflow-anchor:none; scroll-behavior:auto}
[data-dsh-mode=chat][data-content-phase=active] [data-composer-seat] {padding-bottom:12px}
[data-dsh-mode=chat][data-content-phase=active] [data-composer-card] {gap:12px;padding-top:12px}
[data-dsh-mode=chat][data-content-phase=active] [data-input-scroll] {min-height:28px}
:has(> [data-dsh-mode=chat]) > :is(header,[data-slot="conversation.header"],[data-conversation-region=header]) [data-conversation-tabs] {display:none}
[data-dsh-mode=chat] [data-slot="conversation.input.right"],
[data-dsh-mode=chat] [data-slot="conversation.input.activity"] {display:none!important}
.dc-thread {
  flex:1 0 auto;box-sizing:border-box;position:relative;margin:0 auto;width:min(728px,calc(100% - 48px));
  padding:30px 0 22px;color:var(--dc-ink);font-size:var(--dsh-content-font-size,16px);line-height:1.75;
  overflow-wrap:anywhere;user-select:text;min-width:0;
}
.dc-thread * {box-sizing:border-box}
.dc-thread button {font-family:inherit;cursor:pointer;appearance:none;user-select:none}
.dc-thread button:disabled {opacity:.45;cursor:default}
.dc-thread :is(button,textarea):focus-visible {outline:2px solid var(--dc-blue);outline-offset:3px}
.dc-turn {position:relative;margin:0 0 32px;scroll-margin-top:24px}
.dc-turn:last-child {margin-bottom:6px}
.dc-question {
  margin:0 0 0 auto;max-width:min(84%,575px);width:fit-content;padding:10px 17px;
  background:color-mix(in srgb,#568aff 11%,var(--dc-surface));border-radius:20px 20px 5px 20px;
  white-space:pre-wrap;line-height:1.65;min-width:40px;
}
.dc-response {margin-top:7px}
.dc-answer {min-width:0;line-height:1.8}
.dc-actions,.dc-pager,.dc-edit-actions {display:flex;align-items:center;gap:2px}
.dc-actions {margin-top:8px;color:var(--dc-muted);flex-wrap:wrap}
.dc-user-actions {justify-content:flex-end;margin-top:4px}
.dc-icon,.dc-thinking,.dc-load,.dc-retry,.dc-bottom,.dc-edit-actions button {
  display:inline-flex;gap:6px;align-items:center;justify-content:center;
  font-size:13px;line-height:20px;color:var(--dc-muted);padding:5px 8px;
  border:0;background:transparent;border-radius:9px;transition:background .12s,color .12s;
}
.dc-icon {height:30px;width:30px;padding:0}
.dc-thread :is(.dc-icon,.dc-load,.dc-retry,.dc-thinking,.dc-edit-actions button):not(:disabled):hover {background:var(--dc-soft);color:var(--dc-ink)}
.dc-pager {font-size:12px;font-variant-numeric:tabular-nums;gap:1px}
.dc-page-index {min-width:28px;text-align:center}
.dc-thinking {margin:0 0 8px -6px;font-weight:500;gap:7px}
.dc-thinking[aria-expanded=true] svg:last-child {transform:rotate(180deg)}
.dc-reasoning-body {
  white-space:pre-wrap;font-size:.92em;line-height:1.7;color:var(--dc-muted);
  border-left:2px solid var(--dc-edge);margin:0 0 17px 7px;padding:1px 0 1px 15px;
}
.dc-loading,.dc-result,.dc-alert,.dc-history {font-size:13px;line-height:1.6;color:var(--dc-muted)}
.dc-loading {display:flex;gap:9px;align-items:center;padding:7px 0}
.dc-loading::before {content:'';height:8px;width:8px;border-radius:50%;background:var(--dc-blue);animation:dc-breathe 1s ease-in-out infinite alternate}
@keyframes dc-breathe {to {opacity:.25;transform:scale(.78)}}
.dc-alert {color:var(--dsw-alias-label-error,#c44545);margin-top:8px;white-space:pre-wrap}
.dc-result {margin-top:10px}
.dc-retry {background:var(--dc-soft);color:var(--dc-ink);padding-inline:11px}
.dc-history {text-align:center;margin:0 0 25px}
.dc-load {border:1px solid var(--dc-edge);border-radius:16px;padding:4px 13px}
.dc-jump {position:sticky;z-index:7;bottom:calc(var(--dsh-composer-height,150px) + 13px);height:0;display:flex;justify-content:center;pointer-events:none}
.dc-bottom {
  width:36px;height:36px;border-radius:50%;border:1px solid var(--dc-edge);pointer-events:auto;
  background:var(--dc-surface);color:var(--dc-ink);box-shadow:0 3px 10px #11254c12;transform:translateY(-100%)
}
.dc-edit {background:var(--dc-soft);border-radius:18px;padding:14px 16px}
.dc-edit textarea {display:block;font:inherit;color:inherit;width:100%;resize:vertical;min-height:90px;max-height:50vh;line-height:1.65;background:transparent;border:none}
.dc-edit-actions {justify-content:flex-end;gap:6px;margin-top:12px}
.dc-edit-actions button {background:var(--dc-surface);color:var(--dc-ink);border-radius:18px;padding:6px 14px}
.dc-edit-actions button[type=submit] {background:#4169e1;color:white}
.dc-edit-actions button[type=submit]:not(:disabled):hover {background:#3158d7;color:white}
@media (hover:hover) {
  .dc-user-actions .dc-icon:not(.dc-pager *) {opacity:0}
  .dc-turn:is(:hover,:focus-within) .dc-user-actions .dc-icon {opacity:1}
}
@container (max-width:510px) {
  .dc-thread {width:calc(100% - 32px);padding-top:20px}
  .dc-question {max-width:91%}
}
@media (prefers-reduced-motion:reduce) {
  .dc-loading::before {animation:none}
  .dc-thread button {transition:none}
}
`

const paths={
  copy:'M9 9h11v12H9z M15 6V3H4v12h2',
  check:'m5 12 5 5L20 6', edit:'m14 5 5 5M4 20l5-1L21 7l-4-4L5 15z',
  refresh:'M20 10a8 8 0 1 0-1 7M20 4v6h-6',
  prev:'m15 6-6 6 6 6',next:'m9 6 6 6-6 6',bottom:'M12 4v16m-7-7 7 7 7-7',
}
function symbol(name) {
  return h('svg',{width:16,height:16,viewBox:'0 0 24 24',stroke:'currentColor',fill:'none',strokeWidth:1.75,
    strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},h('path',{d:paths[name]}))
}
function action(label,kind,callback,disabled=false,cls='dc-icon'){
  return h('button',{type:'button',className:cls,title:label,'aria-label':label,onClick:callback,disabled},symbol(kind),
    cls==='dc-retry'?label:null)
}
function Copy({text,label}) {
  const [copied,setCopied]=useState(false)
  const timer=useRef()
  useEffect(()=>()=>clearTimeout(timer.current),[])
  async function copy(){
    try{await navigator.clipboard.writeText(text);setCopied(true)}
    catch {setCopied('error')}
    clearTimeout(timer.current)
    timer.current=setTimeout(()=>setCopied(false),1600)
  }
  return h(Fragment,null,action(label,copied===true?'check':'copy',copy),copied==='error'&&h('span',{role:'status'},'复制失败，请手动选择文字'))
}
function Reasoning({turn}) {
  const [choice,setChoice]=useState(null)
  const expanded=choice ?? turn.reasoningOpen
  return h('div',{className:'dc-reasoning'},
    h('button',{type:'button',className:'dc-thinking','aria-expanded':!!expanded,onClick:()=>setChoice(!expanded)},
      icon('thought'),turn.reasoningOpen?'正在思考':'思考过程',icon('down',13)),
    expanded && h('div',{className:'dc-reasoning-body'},turn.reasoning))
}
function Editor({turn,save,close,disabled}) {
  const [draft,set]=useState(turn.text)
  const submit=e=>{e.preventDefault();if (!disabled && draft.trim()) save(draft)}
  return h('form',{className:'dc-edit',onSubmit:submit},
    h('textarea',{autoFocus:true,'aria-label':'编辑问题',value:draft,rows:Math.min(10,Math.max(3,draft.split('\n').length)),
      onChange:e=>set(e.target.value),onKeyDown:e=>{
        if (e.nativeEvent.isComposing) return
        if (e.key==='Escape'&&!disabled) close()
        if (e.key==='Enter'&&(e.ctrlKey||e.metaKey)) submit(e)
      }}),
    h('div',{className:'dc-edit-actions'},
      h('button',{type:'button',disabled,onClick:close},'取消编辑'),
      h('button',{type:'submit',disabled:disabled||!draft.trim()},'发送修改')))
}
function createChatView(ctx,branches) {
  // Only a turn number and viewport offset cross a version switch.
  let jump
  const Row=React.memo(function Row({sessionId,turn,running,revision,busy,run,editing,setEdit}) {
    const {ids,index}=branches.versions(sessionId,turn)
    const locked=running||busy||turn.status==='pending'||turn.status==='streaming'
    const switchPage=next=>e=>{
      const target=ids[next]
      const row=e.currentTarget.closest('.dc-turn')
      const port=row.closest('[data-conversation-scroll]')
      jump={target,turn:turn.turn,offset:row.getBoundingClientRect().top-port.getBoundingClientRect().top,at:Date.now()}
      run(()=>branches.switchTo(sessionId,target),turn.id)
    }
    const regenerate=()=>run(()=>branches.regenerate(sessionId,turn),turn.id)
    const failed=turn.status==='error'
    const partial=turn.status==='stopped'||turn.status==='length'
    const live=turn.status==='pending'||turn.status==='streaming'
    return h('article',{className:'dc-turn','data-dc-turn':turn.turn},
      editing ? h(Editor,{turn,disabled:locked,close:()=>setEdit(null),
        save:text=>run(()=>branches.edit(sessionId,turn,text),turn.id)})
        : h(Fragment,null,
          h('div',{className:'dc-question',dir:'auto'},turn.text),
          h('div',{className:'dc-actions dc-user-actions'},
            h(Copy,{label:'复制问题',text:turn.text}),
            action('编辑问题','edit',()=>setEdit(turn.id),locked),
            ids.length>1&&h('div',{className:'dc-pager'},
              action('上一个版本','prev',switchPage(index-1),locked||index<1),
              h('span',{className:'dc-page-index'},(index+1)+' / '+ids.length),
              action('下一个版本','next',switchPage(index+1),locked||index===ids.length-1)))),
      h('div',{className:'dc-response'},
        turn.reasoning&&h(Reasoning,{turn}),
        turn.answer&&h('div',{className:'dc-answer',dir:'auto'},h(Markdown,{text:turn.answer,streaming:live})),
        live&&!turn.reasoning&&!turn.answer&&h('div',{className:'dc-loading',role:'status'},'正在生成'),
        partial&&h('div',{className:'dc-result'},turn.status==='length'?'已达到回复长度限制':'已停止生成'),
        failed&&h('div',{className:'dc-alert',role:'alert'},turn.error||'回复失败，请重试'),
        !live&&h('div',{className:'dc-actions'},
          turn.answer&&h(Copy,{label:'复制回答',text:turn.answer}),
          failed?action('重试','refresh',regenerate,locked,'dc-retry'):action('重新生成','refresh',regenerate,locked))))
  })
  return function ChatView({sessionId}) {
    const {turns,running,error,loadOlder,hasMore,loadingOlder,openState}=useChatTurns(ctx,sessionId)
    const revision=useSyncExternalStore(branches.subscribe,branches.getSnapshot)
    const [edit,setEdit]=useState(null)
    const [busy,setBusy]=useState(false)
    const [failure,report]=useState(null)
    const [away,setAway]=useState(false)
    const thread=useRef(null)
    const pinned=useRef(true)
    const anchor=useRef(null)
    const inFlight=useRef(false)
    const run=React.useCallback(async (fn,id)=>{
      if(inFlight.current) return
      inFlight.current=true
      setBusy(true)
      report(null)
      try {
        const result=await fn()
        if(result?.ok===false) throw Error(result.error?.message||'操作未完成')
        if(id) setEdit(null)
      } catch(e) { report({id,message:e?.message||'操作未完成'}) }
      finally { inFlight.current=false;setBusy(false) }
    },[])
    const bottom=()=>{
      const port=thread.current.parentElement
      pinned.current=true
      setAway(false)
      port.scrollTop=port.scrollHeight
    }
    useLayoutEffect(()=>{
      const el=thread.current
      const port=el.parentElement
      const scroll=()=>{
        pinned.current=port.scrollHeight-port.clientHeight-port.scrollTop<=40
        setAway(!pinned.current)
      }
      const follow=()=>{if (pinned.current) port.scrollTop=port.scrollHeight}
      const observer=new ResizeObserver(follow)
      observer.observe(el)
      observer.observe(port)
      const seat=port.querySelector('[data-composer-seat]')
      if(seat) observer.observe(seat)
      port.addEventListener('scroll',scroll,{passive:true})
      return ()=>{observer.disconnect();port.removeEventListener('scroll',scroll)}
    },[])
    useLayoutEffect(()=>{
      const el=thread.current, port=el.parentElement
      if (jump?.target===sessionId && Date.now()-jump.at<7000 && turns.length) {
        const row=[...el.querySelectorAll('.dc-turn')].find(node=>+node.dataset.dcTurn===jump.turn)
        if (row) {
          pinned.current=false
          port.scrollTop+=row.getBoundingClientRect().top-port.getBoundingClientRect().top-jump.offset
          setAway(port.scrollHeight-port.clientHeight-port.scrollTop>40)
          jump=null
          return
        }
      }
      const saved=anchor.current
      if (saved && saved.node.isConnected && saved.node!==el.querySelector('.dc-turn')) {
        port.scrollTop+=saved.node.getBoundingClientRect().top-saved.y
        anchor.current=null
      }
      if(pinned.current) port.scrollTop=port.scrollHeight
    },[turns])
    const older=()=>{
      const node=thread.current.querySelector('.dc-turn')
      if (node) anchor.current={node,y:node.getBoundingClientRect().top}
      void run(loadOlder)
    }
    const alert=message=>h('div',{className:'dc-alert',role:'alert'},message)
    return h(Fragment,null,
      h('section',{className:'dc-thread','aria-label':'Chat 消息',ref:thread},
        hasMore&&h('div',{className:'dc-history'},
          h('button',{type:'button',className:'dc-load',disabled:loadingOlder||busy,onClick:older},
            loadingOlder?'正在加载…':'加载更早的消息')),
        !turns.length&&!error&&h('div',{className:'dc-loading',role:'status'},openState==='open'?'等待回复':'正在恢复对话'),
        turns.map(turn=>h(Fragment,{key:turn.id},
          h(Row,{sessionId,turn,running,busy,revision,run,editing:edit===turn.id,setEdit}),
          failure?.id===turn.id&&alert(failure.message))),
        error&&alert(error),
        failure&&!failure.id&&alert(failure.message)),
      away&&h('div',{className:'dc-jump'},action('回到底部','bottom',bottom,false,'dc-bottom')))
  }
}
