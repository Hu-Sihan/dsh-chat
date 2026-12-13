const railSelector='[role=group][class*="_rail"],[data-slot="conversation.input.attachments"] [role=group]'
// Work owns input, selection, upload and submit. The public draft projection
// drives the very same visible controls as the Chat textarea.
function workSurface(card,editor,activate) {
  const ink=document.createElement('div'), rail=document.createElement('div')
  let seat=card.querySelector('[data-input-scroll]')??editor
  while(seat.parentNode!==card)seat=seat.parentElement
  card.insertBefore(rail,seat)
  const parent=editor.parentElement
  const positioned=getComputedStyle(parent).position==='static'
  const saved=parent.style.position
  if(positioned)parent.style.position='relative'
  ink.style.cssText='position:absolute;overflow:hidden;box-sizing:border-box;z-index:1;color:var(--dsw-alias-label-primary,inherit)'
  editor.after(ink)
  const surface=draftSurface(ink,rail,editor,activate)
  const style=document.createElement('style')
  style.textContent=[
    '[data-dc-over-ref],[data-dc-over-ref] *{cursor:pointer!important}',
    '[data-dc-rail-owner] [data-slot="conversation.input.attachments"] [role=group], [data-dc-rail-owner] [role=group][class*="_rail"]{display:none!important}',
    '[data-dc-painted],[data-dc-painted] *{-webkit-text-fill-color:transparent!important;text-shadow:none!important}',
    '[data-dc-painted]{caret-color:var(--dsw-alias-brand-text,#4779da)!important}',
    '[data-dc-painted] [data-composer-chip],[data-dc-painted] [data-composer-chip] span{display:inline!important;font:inherit!important;background:none!important;border:0!important;padding:0!important;margin:0!important;white-space:inherit!important;box-shadow:none!important;text-decoration:none!important}',
    '[data-dc-painted] [data-composer-chip] :is(svg,[aria-hidden=true]){display:none!important}'
  ].join('\n')
  document.head.append(style)
  function sync(){
    ink.scrollTop=editor.scrollTop
    ink.scrollLeft=editor.scrollLeft
  }
  function align(){
    const css=getComputedStyle(editor)
    for(const name of ['padding','font-family','font-weight','font-size','font-style','font-stretch','font-variant-ligatures','font-feature-settings','font-kerning','font-variant-east-asian','letter-spacing','word-spacing','line-height','text-autospace','text-spacing-trim','direction','text-align','tab-size'])
      ink.style.setProperty(name,css.getPropertyValue(name))
    Object.assign(ink.style,{left:editor.offsetLeft+editor.clientLeft+'px',top:editor.offsetTop+editor.clientTop+'px',
      width:editor.clientWidth+'px',height:editor.clientHeight+'px'})
    sync()
  }
  editor.addEventListener('scroll',sync)
  const resize=new ResizeObserver(align)
  resize.observe(editor)
  resize.observe(parent)
  align()
  return {rail,update(view,files,remove,transfer,complete){
    const visible=!!view?.value
    ink.hidden=!visible
    surface.update(view??{value:'',chips:[]},files,remove,transfer)
    // The Work host already insets the card; do not apply its gutter twice.
    if(files.length){
      const css=getComputedStyle(card)
      rail.style.marginTop=(1-(parseFloat(css.paddingTop)||0))+'px'
      rail.style.marginBottom=(8-(parseFloat(css.rowGap)||0))+'px'
    }
    editor.toggleAttribute('data-dc-painted',visible)
    card.toggleAttribute('data-dc-rail-owner',complete)
    sync()
  },dispose(){
    resize.disconnect()
    editor.removeEventListener('scroll',sync)
    surface.dispose()
    editor.removeAttribute('data-dc-painted')
    card.removeAttribute('data-dc-rail-owner')
    rail.remove();ink.remove();style.remove()
    if(positioned)parent.style.position=saved
  }}
}

// Work thumbnails also have aria-busy. Only target the submit action.
function workSend(card) {
  return card?.querySelector('button[class*="_primary"][aria-busy]') ??
    card?.querySelector('button[aria-label="发送"],button[aria-label="Send" i]')
}

// New-session adapters. Lexical and the Demo textarea retain IME, selection,
// keyboard handling and submission. Only the visible draft crosses modes.
function workspaceDrafts(ctx,frame,workspaceId,refs) {
  let pending, work
  const cards='[data-conversation-content] [data-composer-card]'
  const exchange=detail=>{
    frame.contentWindow?.dispatchEvent(new CustomEvent('dc-workspace-draft',{detail}))
    return detail
  }
  function native(card) {
    const editor=card?.querySelector('[data-composer-input],textarea')
    if (!editor) return
    const id=card.closest('[data-conversation-session]')?.dataset.conversationSession
    const sessions=ctx.get?.('sessions')??ctx.sessions
    const binding=id ? sessions?.binding?.(id) : undefined
    const input=binding && (ctx.get?.('conversation')??ctx.conversation)?.input?.for(binding.ctx)
    const state=input?.state?.getSnapshot()
    // Leave quotes, commands and unknown projections in Work; valid chips round-trip.
    const owner=workspaceId(),known=refs.book(owner)
    const rich=!!(state && !refs.kit.supported(state) ||
        input?.draftSnapshot?.quotes?.length || editor.hasAttribute('data-composer-composing') ||
        (editor.hasAttribute('data-lexical-editor') && !input?.setDraft))
    const read=()=>rich ? undefined : input ? refs.encode(input.state.getSnapshot(),id,owner) : editor.value ?? editor.innerText
    const write=text=>{
      if (input?.setDraft) {
        // Preserve pasted Markdown as a non-executing native chip even if
        // it has never passed through the Work picker.
        const projected=new Map(known)
        for(const t of refs.kit.parse(text)){
          if(projected.has(t.raw)||projected.has(t.markdown))continue
          projected.set(t.raw,{source:'dsh-attachment',label:t.name,ref:'md:'+t.markdown,
            clipboardText:t.markdown,...(/^(attach|file):/.test(t.url)?{appearance:'file'}:{})})
        }
        input.setDraft(refs.kit.restore(text,projected))
      }
      else if (editor.tagName==='TEXTAREA') {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(editor,text)
        editor.dispatchEvent(new Event('input',{bubbles:true}))
      } else if (!editor.hasAttribute('data-lexical-editor')) {
        editor.textContent=text
        editor.dispatchEvent(new Event('input',{bubbles:true}))
        const placeholder=card.querySelector('[data-composer-placeholder]')
        if (placeholder) placeholder.style.display=text?'none':''
      }
    }
    const service=ctx.get?.('conversation')??ctx.conversation
    const files=()=>service?.resolveDraftAttachments?.(input?.state.getSnapshot().attachmentIds??[])??[]
    const removeFile=fileId=>{
      if (input?.removeAttachment?.(fileId)) service?.releaseDraftAttachment?.(fileId)
    }
    return {id,read,write,files,removeFile,rich}
  }
  function before(toChat,saved=[]) {
    const key=workspaceId()
    const draft=exchange({workspaceId:key})
    pending=undefined
    if (draft.read===undefined) return
    if (!toChat) {
      pending={key,files:draft.files,text:draft.read}
      return
    }
    const adapter=native(document.querySelector(cards))
    if (!adapter) {work=undefined;return}
    const value=adapter.read()
    const same=work?.key===key && work.id===adapter.id
    let text=adapter.rich ? draft.read : value || (same?'':draft.read)
    if (!same && draft.read && value && draft.read!==value) text=draft.read+'\n\n'+value
    // Only browser-selected bytes may become an attachment.
    const local=draft.files.filter(file=>!file.nativeId&&!file.pathRef)
    const nativeFiles=adapter.files().filter(item=>!adapter.rich || item.kind==='image').map(({id,kind,file})=>({
      nativeId:id,name:file.name,size:file.size,image:kind==='image',raw:file
    }))
    if(adapter.id&&!adapter.rich)nativeFiles.push(...refs.documents(adapter.id).filter(f=>f.pathRef&&!f.poolId),...saved)
    const imported=new Set(nativeFiles.map(f=>f.raw))
    exchange({workspaceId:key,write:text,files:refs.unique([...nativeFiles,...local.filter(f=>!imported.has(f.raw))])})
    work={key,id:adapter.id,original:value,adapter,pathFiles:nativeFiles.filter(f=>f.pathRef),nativeIds:nativeFiles.map(f=>f.nativeId).filter(Boolean)}
  }
  function mount(card) {
    if (!pending || !card || workspaceId()!==pending.key) return
    const {key,files,text}=pending
    pending=undefined
    const adapter=native(card)
    if (!adapter) return
    const value=adapter.read()
    const same=work?.key===key && work.id===adapter.id
    if(!adapter.rich && value!==text && (!value || (same && value===work.original))) adapter.write(text)
    // A native card removed by the user in Chat must not reappear in Work.
    if (same) for(const id of work.nativeIds??[]) {
      if(!files.some(f=>f.nativeId===id)) adapter.removeFile(id)
    }
    const previous=same?work.pathFiles??[]:[]
    work={key,id:adapter.id,original:text,adapter}
    // Preserve the File of each missing photo after a native rebind. Clipboard
    // photos frequently share the same name, timestamp and dimensions.
    const live=adapter.files()
    const restored=files.map(entry=>{
      if(adapter.id&&!adapter.rich&&entry.poolId&&entry.location&&!entry.pathRef)
        return {...entry,pathRef:refs.kit.attachment(entry.name,entry.location)}
      if(!entry.nativeId || live.some(f=>f.id===entry.nativeId)) return entry
      const {nativeId,...local}=entry
      return local
    })
    if(restored.some((f,i)=>f!==files[i])) exchange({workspaceId:key,files:restored})
    if(adapter.id&&!adapter.rich)refs.syncPaths(adapter.id,previous,restored)
    const owned=new Set(live.map(f=>f.file))
    let local=restored.filter(file=>!file.nativeId && !file.pathRef && !owned.has(file.raw) &&
      !(file.poolId && adapter.id && text.includes(refs.kit.attachment(file.name,file.location))))
    if (!local.length) return
    function update(){refs.setLocal(card,local,drop,handoff)}
    function drop(entry,handed=false){
      local=local.filter(f=>f!==entry)
      const current=exchange({workspaceId:key})
      const write=!handed&&!entry.image?refs.forget(key,entry):null
      if(write){
        const old=adapter.read()
        if(typeof old==='string'&&write(old)!==old)adapter.write(write(old))
      }
      exchange({workspaceId:key,files:current.files.filter(f=>f!==entry),write:write?.(current.read)})
      update()
    }
    // Work's intake can begin an upload, so switching modes alone must
    // never invoke it. Require a deliberate click on the local card.
    function handoff(entry) {
      const row=card.querySelector('[data-dc-files]')??card
      const picker=card.querySelector('input[type=file]')
      if(!picker || picker.disabled) {row.title='Work 当前不能接收文件';return}
      const data=new DataTransfer()
      data.items.add(entry.raw)
      picker.files=data.files
      picker.dispatchEvent(new Event('change',{bubbles:true}))
      // A rejected selection must leave the local draft intact.
      const check=()=>{
        if(!row.isConnected || !local.includes(entry)) return
        if(adapter.files().some(item=>item.file===entry.raw)||adapter.id&&refs.documents(adapter.id).some(f=>f.raw===entry.raw)) drop(entry,true)
        else row.title='Work 尚未接收，请检查文件类型或大小'
      }
      queueMicrotask(check)
      setTimeout(check,500)
    }
    function guard(event) {
      const row=card.querySelector('[data-dc-files]')
      if(!row)return
      if(!local.length) return
      if(event.type==='keydown' ? event.key!=='Enter'||event.shiftKey||event.isComposing||row.contains(event.target)
        : event.target.closest('button')!==workSend(card)) return
      event.preventDefault()
      event.stopPropagation()
      row.querySelector('[data-dc-photo] button,[data-dc-file][tabindex]')?.focus()
      row.animate?.([{outline:'2px solid #477aff'},{outline:'2px solid transparent'}],650)
    }
    update()
    card.addEventListener('click',guard,true)
    card.addEventListener('keydown',guard,true)
    return ()=>{
      refs.setLocal(card,[])
      card.removeEventListener('click',guard,true)
      card.removeEventListener('keydown',guard,true)
    }
  }
  function submitted(key,acceptedId) {
    if(!work || work.key!==key) return
    const {original,adapter,nativeIds:acceptedFiles=[]}=work
    work=pending=undefined
    // The host may already have released its blank. Never clear a newer edit.
    const list=(ctx.get?.('sessions')??ctx.sessions)?.list?.getSnapshot()
    if (adapter.id && adapter.id!==acceptedId && !list?.byId[adapter.id]?.blank) return
    if (!adapter.rich && adapter.read()===original) {
      if(original)adapter.write('')
      if(adapter.id)refs.clearPaths(adapter.id)
      if(acceptedId&&adapter.id===acceptedId)for(const fileId of acceptedFiles)adapter.removeFile(fileId)
    }
  }
  return {before,mount,submitted}
}

// One set of visible control faces is docked in the host's real hit targets.
// Preserve the targets, native menu, shortcut/IME wiring and disabled state.
// During navigation lift the same nodes to a viewport layer above both roots.
function sharedInput(frame) {
  const nodes={}
  // The iframe may still be loading when Work first renders. Build each
  // icon once here, independently of which composer is ready first.
  const paths={
    send:'M8 14V2 M2.5 7.5 8 2l5.5 5.5',
    voice:'M5.2 4a2.8 2.8 0 0 1 5.6 0v3a2.8 2.8 0 0 1-5.6 0z M2.4 7.6a5.7 5.7 0 0 0 11.2 0 M8 12.5v2.2'
  }
  for (const name of ['text','cards','voice','send']) {
    const el=nodes[name]=document.createElement('span')
    el.dataset.dcMove=name
    el.setAttribute('aria-hidden','true')
  }
  let active, flight, waiting
  const css=`
    [data-dc-unpainted] {
      background:transparent!important;border-color:transparent!important;box-shadow:none!important;
    }
    [data-dc-target] {position:relative}
    [data-dc-target=send] {
      border-radius:50%!important;corner-shape:round!important;aspect-ratio:1;
    }
    [data-dc-target]>svg {visibility:hidden}
    [data-dc-target]>[data-dc-move] {
      position:absolute;inset:0;display:grid;place-items:center;pointer-events:none;
      color:inherit;line-height:0
    }
    [data-dc-target]>[data-dc-move] svg {width:16px;height:16px}
    [data-dc-work-tool] {
      display:grid;place-items:center;flex:none;width:30px;height:30px;border:none;
      padding:0;border-radius:50%;color:inherit;background:transparent;cursor:pointer
    }
    [data-dc-work-tool]:hover {background:var(--dsw-alias-interactive-bg-hover,#80808018)}
  `
  function targets(card,chat) {
    const q=selector=>card?.querySelector(selector)
    return chat?{
      text:q('textarea'),cards:q('[data-dc-files]'),voice:q('[data-dc-voice]'),send:q('[data-dc-send]')
    }:{
      text:q('[data-composer-input],textarea'),cards:q('[data-dc-files]')??q(railSelector),
      voice:q('[data-dc-work-tool=voice],button[aria-label*="语音"],button[aria-label*="麦克风"],button[aria-label*="Voice" i],[class*="_activity"] button'),
      send:workSend(card)
    }
  }
  function workTools(card) {
    const {send,voice}=targets(card,false)
    if (!send) return []
    const added=[]
    function tool(name,label,before,click) {
      const button=document.createElement('button')
      button.type='button'
      button.dataset.dcWorkTool=name
      button.title=label
      button.setAttribute('aria-label',label)
      button.addEventListener('mousedown',e=>e.preventDefault())
      button.addEventListener('click',click)
      before.before(button)
      added.push(button)
      return button
    }
    function notice(text) {
      const hint=document.createElement('div')
      hint.textContent=text
      hint.role='status'
      hint.style.cssText='position:absolute;bottom:100%;right:0;padding:6px 10px;font-size:13px'
      card.append(hint)
      setTimeout(()=>hint.remove(),3500)
    }
    if (!voice) tool('voice','语音输入',send,()=>{
      card.querySelector('[data-composer-input],textarea')?.focus()
      notice('按 Win + H 开始系统语音输入')
    })
    return added
  }
  function dock(){
    if(!active || flight) return
    const {card,chat}=active
    const dest=targets(card,chat)
    for (const key of ['voice','send']) {
      const face=nodes[key],host=dest[key]
      if(face.parentElement && face.parentElement!==host && face.parentElement.dataset.dcTarget===key){
        delete face.parentElement.dataset.dcTarget
        face.remove()
      }
      if (!host || face.parentNode===host) continue
      if (!face.firstChild) {
        const ns='http://www.w3.org/2000/svg'
        const svg=document.createElementNS(ns,'svg')
        const path=document.createElementNS(ns,'path')
        for (const [k,v] of Object.entries({viewBox:'0 0 16 16',width:16,height:16,fill:'none',stroke:'currentColor',
          'stroke-linecap':'round','stroke-linejoin':'round','stroke-width':key==='send'?2:1.4})) svg.setAttribute(k,v)
        path.setAttribute('d',paths[key])
        svg.append(path)
        face.append(svg)
      }
      face.removeAttribute('style')
      host.dataset.dcTarget=key
      host.append(face)
    }
  }
  function mount(card,chat) {
    if (!card) return
    const style=card.ownerDocument.createElement('style')
    style.textContent=css
    card.ownerDocument.head.append(style)
    const added=chat?[]:workTools(card)
    const token=active={card,chat}
    dock()
    const observer=new MutationObserver(()=>{if (active===token) dock()})
    observer.observe(card,{childList:true,subtree:true})
    return ()=>{
      observer.disconnect()
      if(active===token) active=undefined
      for(const el of card.querySelectorAll('[data-dc-target]')) {
        delete el.dataset.dcTarget
        el.querySelector('[data-dc-move]')?.remove()
      }
      for(const el of added) el.remove()
      style.remove()
    }
  }
  function attach(chat,card) {
    let cleanup,stop=false
    function connect(){
      if(stop) return
      const target=chat?frame.contentDocument?.querySelector('[data-dc-input]'):card
      if(!target && chat) {waiting=requestAnimationFrame(connect);return}
      cleanup=mount(target,chat)
    }
    connect()
    return ()=>{stop=true;cancelAnimationFrame(waiting);cleanup?.()}
  }
  function measure(card,chat) {
    const result={}
    const offset=chat?frame.getBoundingClientRect():{left:0,top:0}
    for(const [key,target] of Object.entries(targets(card,chat))) {
      if(!target) continue
      const ink=key==='text'&&card.querySelector('[data-dc-ink]:not([hidden])')
      const el=ink&&ink.textContent!=='\n'?ink:target
      const rect=el.getBoundingClientRect()
      if(!rect.width) continue
      const st=getComputedStyle(el)
      const x=offset.left+rect.left,y=offset.top+rect.top
      const px=0,py=0
      const diameter=Math.min(rect.width,rect.height)
      result[key]=key==='send'
        ? {el,st,x:x+(rect.width-diameter)/2,y:y+(rect.height-diameter)/2,w:diameter,h:diameter}
        : {el,st,x,y,w:rect.width,h:rect.height}
    }
    return result
  }
  // A node reparented into the top document loses its frame's stylesheet,
  // variables and inherited typography. Freeze resolved longhands, not font
  // shorthand (which can be empty for non-default typographic features).
  function freezeType(source,copy){
    const css=getComputedStyle(source)
    for(const prop of ['font-family','font-weight','font-size','font-style','font-stretch','font-feature-settings',
        'font-kerning','font-variant-east-asian','font-variant-ligatures','font-variant-numeric','line-height',
        'letter-spacing','word-spacing','text-autospace','text-spacing-trim','text-align','text-transform',
        'white-space','overflow-wrap','word-break','tab-size','direction','color','background-color','text-decoration',
        'text-underline-offset','-webkit-text-fill-color']){
      copy.style.setProperty(prop,css.getPropertyValue(prop),'important')
    }
  }
  function freezeTree(source,copy){
    freezeType(source,copy)
    const nodes=copy.querySelectorAll('*')
    source.querySelectorAll('*').forEach((node,i)=>freezeType(node,nodes[i]))
  }
  function lift(card,chat){
    flight=measure(card,chat)
    for (const [key,{el,st,x,y,w,h}] of Object.entries(flight)) {
      const node=nodes[key]
      node.style.cssText='position:fixed;display:block;pointer-events:none;z-index:2147483647;box-sizing:border-box;overflow:hidden'
      if(key==='voice'||key==='send') Object.assign(node.style,{display:'grid',placeItems:'center'})
      const text=key==='text'
      Object.assign(node.style,{left:x+'px',top:y+'px',width:w+'px',height:h+'px',color:st.color,
        backgroundColor:st.backgroundColor,borderRadius:key==='send'?'50%':st.borderRadius})
      if(key==='send'){
        // DSH applies superellipse corners globally. Force a true circle,
        // including while the glyph is detached from either button.
        node.style.setProperty('corner-shape','round','important')
        node.style.setProperty('border-radius','50%','important')
        node.style.clipPath='circle(50% at 50% 50%)'
      }
      if(key==='cards') {
        // A cloned flex rail must keep its original viewport. Centering
        // the shrink-wrapped content here moves the photos to the middle.
        const content=el.cloneNode(true)
        freezeTree(el,content)
        // A host rule scoped to its slot no longer matches the detached clone.
        Object.assign(content.style,{boxSizing:'border-box',width:'100%',height:'100%',margin:'0',
          display:st.display,flexDirection:st.flexDirection,alignItems:st.alignItems,
          justifyContent:st.justifyContent,gap:st.gap,padding:st.padding,overflow:'hidden'})
        flight.cards.scroll=el.scrollLeft
        const images=el.querySelectorAll('img')
        content.querySelectorAll('img').forEach((img,i)=>{
          // Recreating an object URL here starts a second, asynchronous
          // decode. Capture the already painted crop *before* leaving Chat.
          const source=images[i]
          if(!source.complete||!source.naturalWidth||!source.dcBlob)return
          const tile=document.createElement('canvas')
          const size=Math.min(512,Math.ceil(64*window.devicePixelRatio))
          tile.width=tile.height=size
          const w=source.naturalWidth,h=source.naturalHeight,side=Math.min(w,h)
          tile.getContext('2d').drawImage(source,(w-side)/2,(h-side)/2,side,side,0,0,size,size)
          tile.dataset.dcFrozen=''
          tile.style.cssText='display:block;position:absolute;inset:0;width:100%;height:100%;pointer-events:none'
          img.parentElement.style.position='relative'
          img.style.opacity='0'
          img.removeAttribute('src')
          img.parentElement.append(tile)
        })
        node.replaceChildren(content)
      }
      if(text) {
        // Freeze the visible ink, not the transparent input beneath it.
        // Keeping the content box intact prevents an extra word fitting on
        // the first line while the two different editor paddings interpolate.
        const ink=el.hasAttribute('data-dc-ink')
        const value=el.value??el.innerText
        if(ink){
          node.replaceChildren(...Array.from(el.childNodes,n=>n.cloneNode(true)))
          freezeTree(el,node)
        }else{
          node.textContent=value || el.placeholder || card.querySelector('[data-composer-placeholder]')?.textContent || ''
          freezeType(el,node)
          if(!value){
            node.style.setProperty('color','var(--dsw-alias-label-caption,#9ca4b0)','important')
            node.style.setProperty('-webkit-text-fill-color','currentColor','important')
          }
        }
        Object.assign(node.style,{padding:st.padding,width:el.clientWidth+'px',height:el.clientHeight+'px',margin:'0'})
        flight.text.inset=[parseFloat(st.paddingLeft),parseFloat(st.paddingTop)]
        flight.text.scroll=[el.scrollLeft,el.scrollTop]
      }
      if(key==='send' && st.opacity!=='1') node.style.backgroundColor='color-mix(in srgb,'+st.backgroundColor+' '+(Number(st.opacity)*100)+'%,transparent)'
      document.body.append(node)
      if(key==='cards') node.firstElementChild.scrollLeft=flight.cards.scroll
    }
  }
  function move(card,chat,play) {
    const end=measure(card,chat)
    return Object.entries(flight).map(([key,from])=>{
      const to=end[key]??from
      if(key==='cards' && end.cards){
        // Work and Chat use different rail padding. Translate the entire
        // frozen strip by the thumbnail delta, not by the container delta.
        to.el.scrollLeft=from.scroll
        const preview=nodes.cards.querySelector('img,[data-dc-document]')
        const destination=to.el.querySelector('img,[data-dc-document]')
        if(preview && destination){
          const a=preview.getBoundingClientRect(), b=destination.getBoundingClientRect()
          const offset=chat?frame.getBoundingClientRect():{left:0,top:0}
          const dx=offset.left+b.left-a.left, dy=offset.top+b.top-a.top
          const slide=(el,x,y)=>play(el,[{transform:'translate(0px,0px)'},
            {transform:'translate('+x+'px,'+y+'px)'}],260,'cubic-bezier(.22,.75,.22,1)')
          // Keep the entire strip in flight. Correct each document against
          // its own target rather than assuming its gap equals the photo gap.
          const targets=[...to.el.querySelectorAll('[data-dc-document]')]
          const moves=[]
          for(const doc of nodes.cards.querySelectorAll('[data-dc-document]')){
            const index=targets.findIndex(t=>t.title===doc.title || t.textContent===doc.textContent)
            const target=targets.splice(index<0?0:index,1)[0]
            if(!target)continue
            const source=doc.getBoundingClientRect(),dest=target.getBoundingClientRect()
            moves.push(slide(doc,offset.left+dest.left-source.left-dx,offset.top+dest.top-source.top-dy))
          }
          return Promise.all([...moves,slide(nodes.cards,dx,dy)])
        }
      }
      if(key==='text'){
        const [x,y]=from.inset
        const dx=to.x-from.x+parseFloat(to.st.paddingLeft)-x
        const dy=to.y-from.y+parseFloat(to.st.paddingTop)-y
        return play(nodes.text,[{transform:'translate(0,0)'},{transform:'translate('+dx+'px,'+dy+'px)'}],
          260,'cubic-bezier(.22,.75,.22,1)')
      }
      const style={
        backgroundColor:key==='send' && to.st.opacity!=='1'
          ? 'color-mix(in srgb,'+to.st.backgroundColor+' '+(Number(to.st.opacity)*100)+'%,transparent)'
          : to.st.backgroundColor}
      return play(nodes[key],[
        {transform:'translate(0px,0px)',width:from.w+'px',height:from.h+'px'},
        {...style,transform:'translate('+(to.x-from.x)+'px,'+(to.y-from.y)+'px)',width:to.w+'px',height:to.h+'px'}
      ],260,'cubic-bezier(.22,.75,.22,1)')
    })
  }
  // Keep the painted tiles in front until the *current* destination images
  // have decoded. A native refresh may replace them during the flight.
  async function ready(card,signal){
    if(!flight?.cards||!nodes.cards.querySelector('[data-dc-frozen]'))return
    const deadline=performance.now()+1500
    const get=()=>[...card.querySelectorAll('[data-dc-photo] button>img')]
    while(!signal.aborted&&flight&&card.isConnected){
      const images=get()
      const left=deadline-performance.now()
      if(!images.length||left<=0)return
      let timer
      try{
        await Promise.race([
          Promise.allSettled(images.map(img=>img.decode())),
          new Promise(resolve=>{timer=setTimeout(resolve,left)})
        ])
      }finally{clearTimeout(timer)}
      if(signal.aborted||!flight)return
      await new Promise(requestAnimationFrame)
      const live=get()
      if(live.length===images.length&&live.every((img,i)=>img===images[i]&&img.complete&&img.naturalWidth))return
    }
  }
  function land() {
    if (!flight) return
    for(const node of Object.values(nodes)) {
      // The destination button already supplies the final position. A
      // retained fill transform would apply the displacement twice.
      for(const a of node.getAnimations()) a.cancel()
      node.remove()
    }
    nodes.cards.replaceChildren()
    nodes.text.textContent=''
    flight=undefined
    dock()
  }
  return {attach,targets,lift,move,ready,land,dock}
}
