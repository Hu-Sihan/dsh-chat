// A Chat composer lives in a frame, but a drop belongs to the whole desktop
// view. Capture before Work's document listeners so only one draft receives it.
function chatFileDrop(frame,active){
  const root=frame.ownerDocument,outer=root.defaultView
  let mask,timer,inner
  const depth=new Map()
  function reset(){
    clearTimeout(timer)
    depth.clear()
    mask?.remove()
    mask=null
  }
  function show(blocked,en){
    if(mask&&mask.dataset.blocked===String(blocked))return
    mask?.remove()
    mask=root.createElement('div')
    mask.dataset.dcDropMask=''
    mask.dataset.blocked=String(blocked)
    mask.role='status'
    mask.style.cssText='position:fixed;inset:0;z-index:1000;display:grid;place-items:center;pointer-events:none;background:var(--dsw-alias-bg-mask-drop,rgba(125,140,170,.23));backdrop-filter:blur(10px);color:var(--dsw-alias-label-primary,CanvasText);text-align:center'
    const wrap=root.createElement('div')
    wrap.style.cssText='margin-top:-3%;padding:0 40px;display:grid;justify-items:center;gap:16px'
    const art=root.createElementNS('http://www.w3.org/2000/svg','svg')
    art.setAttribute('viewBox','0 0 115 84')
    art.setAttribute('width','115')
    art.setAttribute('height','84')
    art.setAttribute('aria-hidden','true')
    const shape=(tag,attrs)=>{
      const elem=root.createElementNS(art.namespaceURI,tag)
      for(const [k,v] of Object.entries(attrs))elem.setAttribute(k,v)
      art.append(elem)
    }
    shape('rect',{x:10,y:16,width:48,height:52,rx:10,fill:'#80dbe8',transform:'rotate(-18 34 42)'})
    shape('rect',{x:61,y:11,width:43,height:55,rx:9,fill:'#80a9ff',transform:'rotate(16 82 39)'})
    shape('rect',{x:31,y:15,width:54,height:65,rx:11,fill:blocked?'#9397a2':'#466fee'})
    shape('path',{d:blocked?'M45 47h26':'M58 58V34m-11 11 11-11 11 11M45 65h26',fill:'none',stroke:'white','stroke-width':4,'stroke-linecap':'round','stroke-linejoin':'round'})
    const title=root.createElement('div')
    title.style.cssText='font:var(--dsw-font-l-20,500 20px/28px system-ui)'
    title.textContent=blocked?(en?'Cannot add files here':'当前无法添加文件或图片'):(en?'Drop files or images here':'文件或图片拖动到此处即可添加')
    wrap.append(art,title)
    if(!blocked){
      const sub=root.createElement('div')
      sub.style.cssText='font:var(--dsw-font-s-14,400 14px/22px system-ui);color:var(--dsw-alias-label-tertiary,inherit)'
      sub.textContent=en?'Up to 5 attachments, 20 MB total':'最多 5 个附件，合计不超过 20 MB'
      wrap.append(sub)
    }
    mask.append(wrap)
    root.body.append(mask)
    if(!outer.matchMedia('(prefers-reduced-motion: reduce)').matches)
      mask.animate([{opacity:0},{opacity:1}],{duration:160,easing:'ease-out'})
  }
  function drag(e){
    const data=e.dataTransfer
    if(!active()||!data?.types.includes('Files')||!frame.getClientRects().length)return
    const card=frame.contentDocument?.querySelector('[data-dc-input]')
    if(!card)return
    e.preventDefault()
    e.stopImmediatePropagation()
    const target=e.currentTarget
    if(e.type==='dragleave'){
      const n=Math.max(0,(depth.get(target)??1)-1)
      depth.set(target,n)
      if((!n&&!e.relatedTarget)||target===outer&&(e.clientX<=0||e.clientY<=0||
        e.clientX>=outer.innerWidth||e.clientY>=outer.innerHeight)){
        clearTimeout(timer)
        timer=setTimeout(reset,75)
      }
      return
    }
    const blocked=card.dataset.dcDropBlocked==='true'
    if(e.type==='drop'){
      reset()
      if(blocked)return
      const files=Array.from(data.files)
      const folder=Array.from(data.items??[]).some(i=>i.kind==='file'&&i.webkitGetAsEntry?.()?.isDirectory)
      if(files.length||folder)frame.contentWindow.dispatchEvent(new CustomEvent('dc-attachment-drop',{detail:{files,folder}}))
      return
    }
    if(e.type==='dragenter')depth.set(target,(depth.get(target)??0)+1)
    clearTimeout(timer)
    timer=setTimeout(reset,1600)
    data.dropEffect=blocked?'none':'copy'
    show(blocked,card.dataset.dcDropLang==='en')
  }
  const key=e=>{if(e.key==='Escape')reset()}
  function bind(view){
    if(!view)return
    const controller=new AbortController()
    const on=(type,fn)=>view.addEventListener(type,fn,{capture:true,signal:controller.signal})
    for(const type of ['dragenter','dragover','dragleave','drop'])on(type,drag)
    on('dragend',reset)
    on('blur',reset)
    on('keydown',key)
    return ()=>controller.abort()
  }
  const stop=bind(outer)
  const load=()=>{inner?.();inner=bind(frame.contentWindow)}
  load()
  frame.addEventListener('load',load)
  return ()=>{frame.removeEventListener('load',load);stop();inner?.();reset()}
}
