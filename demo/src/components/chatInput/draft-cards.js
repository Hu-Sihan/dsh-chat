// The ink is paint only. Hit-test its line fragments without putting an
// interactive element above the editor (that would break drag selection).
function bindReferences(editor,ink,activate){
  const doc=editor.ownerDocument
  const plain=editor.tagName==='TEXTAREA'
  let chips=[],nodes=[],composing=false,pressed,dragged=false
  const listeners=[]
  function listen(target,event,fn){
    target.addEventListener(event,fn,true)
    listeners.push(()=>target.removeEventListener(event,fn,true))
  }
  function hit(e){
    return nodes.findIndex(node=>Array.from(node.getClientRects()).some(r=>
      e.clientX>=r.left&&e.clientX<r.right&&e.clientY>=r.top&&e.clientY<r.bottom))
  }
  function mark(i,on){
    const node=nodes[i]
    if(!node||node.hasAttribute('data-dc-selected')===on)return
    node.toggleAttribute('data-dc-selected',on)
    node.style.backgroundColor=on?'#315bd6':'rgba(90,135,255,.115)'
    node.style.color=on?'#fff':'var(--dc-draft-accent,#4779eb)'
    node.style.textDecorationColor=on?'#fff':'rgba(90,135,255,.46)'
  }
  function sync(){
    if(!chips.length||composing)return
    if(plain){
      let a=editor.selectionStart,b=editor.selectionEnd
      const backward=editor.selectionDirection==='backward'
      for(const t of chips){
        if(a===b){
          if(t.left<a&&a<t.right)a=b=a-t.left<t.right-a?t.left:t.right
        }else if(a<t.right&&b>t.left){
          a=Math.min(t.left,a);b=Math.max(t.right,b)
        }
      }
      if(a!==editor.selectionStart||b!==editor.selectionEnd)
        editor.setSelectionRange(a,b,backward?'backward':'forward')
      chips.forEach((t,i)=>mark(i,a<t.right&&b>t.left&&a!==b))
      return
    }
    // Lexical owns the true atomic nodes. Reflect its DOM selection into
    // the overlay, which otherwise masks the native selection background.
    const sel=doc.getSelection()
    const range=sel?.rangeCount&&!sel.isCollapsed?sel.getRangeAt(0):null
    const native=[...editor.querySelectorAll('[data-composer-chip]')]
    let next=0
    chips.forEach((t,i)=>{
      const node=native[next]
      const label=node?.querySelector('[title]')?.title??node?.textContent.trim()
      if(node&&(label===t.name||native.length===chips.length)){
        next++
        mark(i,!!range&&range.intersectsNode(node))
      }else mark(i,false)
    })
  }
  function key(e){
    if(!plain||composing||e.isComposing||e.ctrlKey||e.metaKey||e.altKey)return
    const a=editor.selectionStart,b=editor.selectionEnd
    const left=e.key==='ArrowLeft',right=e.key==='ArrowRight'
    const focus=editor.selectionDirection==='backward'?a:b
    if(left||right){
      if(!e.shiftKey&&a!==b)return
      const chip=chips.find(t=>left?t.right===focus:t.left===focus)
      if(!chip)return
      const edge=left?chip.left:chip.right,anchor=e.shiftKey?(focus===a?b:a):edge
      e.preventDefault()
      editor.setSelectionRange(Math.min(anchor,edge),Math.max(anchor,edge),edge<anchor?'backward':'forward')
      sync()
    }else if(a===b&&(e.key==='Backspace'||e.key==='Delete')){
      const chip=chips.find(t=>e.key==='Backspace'?t.right===a:t.left===a)
      if(chip)editor.setSelectionRange(chip.left,chip.right)
    }
  }
  listen(doc,'selectionchange',sync)
  for(const type of ['select','selectionchange','keyup','mouseup','copy','cut','beforeinput'])listen(editor,type,sync)
  listen(editor,'keydown',key)
  listen(editor,'compositionstart',()=>{composing=true})
  listen(editor,'compositionend',()=>{composing=false;sync()})
  listen(editor,'pointerdown',e=>{pressed=[e.clientX,e.clientY];dragged=false})
  listen(editor,'pointermove',e=>{
    if(e.buttons&&pressed&&Math.hypot(e.clientX-pressed[0],e.clientY-pressed[1])>4)dragged=true
    editor.toggleAttribute('data-dc-over-ref',hit(e)>=0)
  })
  listen(editor,'pointerleave',()=>editor.removeAttribute('data-dc-over-ref'))
  listen(editor,'click',e=>{
    const moved=dragged
    pressed=null;dragged=false
    if(moved||composing||e.button!==0||e.detail>1||e.shiftKey||e.defaultPrevented)return
    sync()
    if(plain?editor.selectionStart!==editor.selectionEnd:doc.getSelection()?.isCollapsed===false)return
    const i=hit(e)
    if(i<0)return
    // Let Lexical deliver genuine Work clicks to their registered owner.
    if(!plain&&e.target.closest?.('[data-composer-chip]'))return
    if(activate(chips[i].raw)){e.preventDefault();e.stopPropagation()}
  })
  return {
    update(view){chips=view.chips;nodes=[...ink.querySelectorAll('[data-dc-ref]')];sync()},
    dispose(){listeners.forEach(off=>off());editor.removeAttribute('data-dc-over-ref')}
  }
}

// Both adapters supply the same plain-text projection, chip ranges and ordered
// files. Never let the visible layer receive focus or own editor state.
export function draftSurface(ink, rail, editor, activate) {
  const refs=bindReferences(editor,ink,activate)
  const doc=ink.ownerDocument
  ink.dataset.dcInk=''
  ink.setAttribute('aria-hidden','true')
  Object.assign(ink.style,{whiteSpace:'pre-wrap',wordBreak:'break-word',pointerEvents:'none',userSelect:'none'})
  let previous, entries=[], language, release, onRemove, onTransfer
  function paint(view) {
    const {value,chips}=view
    if(previous?.value===value && previous.chips.length===chips.length &&
      chips.every((t,i)=>t.left===previous.chips[i].left && t.raw===previous.chips[i].raw))return
    const parts=doc.createDocumentFragment()
    let offset=0
    for(const t of chips){
      parts.append(value.slice(offset,t.left))
      const span=doc.createElement('span')
      span.dataset.dcRef=t.url.split(':')[0]
      span.dataset.dcUrl=t.url
      span.title=t.raw
      span.style.cssText='border-radius:4px;color:var(--dc-draft-accent,#4779eb);background:rgba(90,135,255,.115);box-decoration-break:clone;text-decoration:underline;text-decoration-color:rgba(90,135,255,.46);text-underline-offset:3px'
      span.textContent=value.slice(t.left,t.right)
      parts.append(span)
      offset=t.right
    }
    parts.append(value.slice(offset)+'\n')
    ink.replaceChildren(parts)
    previous=view
    refs.update(view)
  }
  function update(view, files, remove, transfer, en=false){
    paint(view)
    onRemove=remove
    onTransfer=transfer
    // A text edit must not recreate image URLs, reset scroll or steal focus.
    const same=language===en && files.length===entries.length && files.every((f,i)=>{
      const old=entries[i]
      return f.raw===old.raw && f.location===old.location && f.name===old.name &&
        f.nativeId===old.nativeId && f.local===old.local && f.order===old.order && f.upload?.status===old.upload?.status && f.upload?.message===old.upload?.message
    })
    entries=files
    language=en
    if(same){
      const progress=rail.querySelectorAll('progress')
      let index=0
      for(const {upload} of entries)if(upload?.status==='uploading'){
        const bar=progress[index++]
        if(bar&&upload.total){bar.max=upload.total;bar.value=upload.loaded}
      }
      return
    }
    const x=rail.scrollLeft
    release?.()
    release=undefined
    if(!files.length){
      delete rail.dataset.dcFiles
      rail.style.display='none'
      return
    }
    release=renderDraftCards(rail,files,i=>onRemove(entries[i]),i=>onTransfer?.(entries[i]),en)
    rail.scrollLeft=x
  }
  return {update,dispose(){
    refs.dispose()
    release?.()
    ink.replaceChildren()
    delete ink.dataset.dcInk
    delete rail.dataset.dcFiles
    rail.style.display='none'
  }}
}

// Shared, content-only draft rail. It owns no picker and no upload capability.
// Use textContent for untrusted file names and short-lived object URLs for photos.
export function sentLinkStyle(){
  return {cursor:'pointer',color:'var(--dsw-alias-brand-text,#456be0)',textDecoration:'underline',textUnderlineOffset:'2px'}
}
export function sentSurface(root,files,open){
  const release=renderDraftCards(root,files,null,null,false,open)
  Object.assign(root.style,{padding:'0',justifyContent:'flex-end',flexWrap:'wrap',overflow:'visible'})
  return release
}
function renderDraftCards(root, files, remove, handoff, en=false, open=null) {
  const doc=root.ownerDocument
  const urls=[]
  const make=(tag,css,parent=root)=>{
    const el=doc.createElement(tag)
    el.style.cssText=css
    parent.append(el)
    return el
  }
  root.replaceChildren()
  root.dataset.dcFiles=''
  root.style.cssText='box-sizing:border-box;display:flex;align-items:center;gap:10px;padding:9px 10px 0;max-width:100%;min-width:0;flex:none;overflow:auto hidden;scrollbar-width:none'
  if(files.some(f=>f.image)){
    const style=make('style','')
    style.textContent='[data-dc-photo] [data-dc-remove]{opacity:0;transition:opacity .15s}[data-dc-photo]:is(:hover,:focus-within) [data-dc-remove]{opacity:1}@media (hover:none){[data-dc-photo] [data-dc-remove]{opacity:1}}'
  }
  function uploadState(item,file){
    const state=file.upload
    if(state?.status==='uploading'){
      item.setAttribute('aria-busy','true')
      const progress=make('progress','position:absolute;bottom:0;left:12%;width:76%;height:4px',item)
      progress.setAttribute('aria-label','上传中：'+file.name)
      if(state.total){progress.max=state.total;progress.value=state.loaded}
    }
    if(state?.status!=='error')return
    const retry=make('button','position:absolute;left:2px;bottom:2px;background:#972333;color:white;border:0;border-radius:5px;font:11px/18px system-ui;cursor:pointer',item)
    retry.title=state.message
    retry.type='button'
    retry.textContent=state.reason?'上传失败':'重试'
    retry.disabled=!!state.reason
    retry.onclick=()=>file.retry?.()
  }
  for(const [i,file] of files.entries()){
    const transfer=file.local?handoff:null
    if(file.image){
      const item=make('div','position:relative;flex:none;width:64px;height:64px')
      item.dataset.dcFile=item.dataset.dcPhoto=''
      const button=make('button','display:block;padding:0;width:64px;height:64px;box-sizing:border-box;overflow:hidden;border:.5px solid var(--dsw-alias-border-l2-darkmode-thin,#0002);border-radius:var(--dc-input-image-radius,var(--dsw-radius-xl,20px));corner-shape:superellipse(1.5);background:var(--dsw-alias-interactive-bg-hover,#8881);cursor:'+(transfer?'pointer':'zoom-in'),item)
      button.type='button'
      button.title=transfer?file.name+' · 点击交给 Work':file.name
      button.setAttribute('aria-label',(transfer?'交给 Work：':en?'Preview ':'预览图片：')+file.name)
      const img=make('img','display:block;object-fit:cover;width:100%;height:100%',button)
      const url=URL.createObjectURL(file.raw)
      urls.push(url)
      img.alt=file.name
      img.dcBlob=file.raw
      img.src=url
      button.onclick=()=>{
        if(transfer){transfer(i);return}
        const dialog=make('dialog','max-width:90vw;max-height:85vh;border:0;padding:0;border-radius:12px;cursor:zoom-out',item)
        const photo=make('img','display:block;max-width:88vw;max-height:82vh;object-fit:contain',dialog)
        photo.src=url
        photo.alt=file.name
        dialog.setAttribute('aria-label',file.name)
        dialog.onclick=()=>dialog.close()
        dialog.onclose=()=>dialog.remove()
        dialog.showModal()
      }
      if(open){item.dataset.dcSentFile='';continue}
      const close=make('button','position:absolute;z-index:1;right:4px;top:4px;display:grid;place-items:center;width:18px;height:18px;corner-shape:round;border-radius:50%;border:0;padding:0;background:var(--dsw-alias-button-contrast-fill,#222);color:var(--dsw-alias-label-primary-inverted,#fff);cursor:pointer;font:14px/1 system-ui',item)
      close.dataset.dcRemove=''
      close.type='button'
      close.textContent='×'
      close.setAttribute('aria-label',(en?'Remove ':'移除附件：')+file.name)
      close.onclick=e=>{e.stopPropagation();remove(i)}
      uploadState(item,file)
      continue
    }
    const item=make('div','box-sizing:border-box;position:relative;display:flex;align-items:center;gap:10px;flex:0 0 auto;height:64px;width:240px;max-width:100%;padding:0 32px 0 12px;border:.5px solid var(--dsw-alias-border-l2,#dadde3);border-radius:var(--dsw-radius-lg,14px);corner-shape:round;background:var(--dsw-specific-input-major,#fff);color:var(--dsw-alias-label-primary,#202630);font:400 13px/18px var(--dc-input-font-family,var(--dsw-font-family,system-ui));text-autospace:normal;text-spacing-trim:normal;letter-spacing:normal;word-spacing:normal;font-kerning:auto;text-align:left')
    item.dataset.dcFile=''
    item.dataset.dcDocument=''
    uploadState(item,file)
    item.title=file.name
    const badge=make('span','display:grid;place-items:center;flex:none;background:#6588ff1c;color:var(--dc-draft-accent,#4779eb);border-radius:8px;width:28px;height:28px;font:600 10px/1 system-ui',item)
    badge.textContent=(file.name.match(/\.([a-z0-9]{1,5})$/i)?.[1]||'FILE').toUpperCase()
    badge.style.whiteSpace='nowrap'
    if(badge.textContent.length>=4)badge.style.fontSize=badge.textContent.length===4?'9px':'8px'
    const meta=make('span','display:block;min-width:0;flex:1',item)
    const label=make('span','display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis',meta)
    label.textContent=file.name
    const detail=make('span','display:block;font-size:11px;line-height:16px;opacity:.72;white-space:nowrap',meta)
    const size=file.size<1024 ? file.size+' B':file.size<1048576?Math.ceil(file.size/1024)+' KB':(file.size/1048576).toFixed(1)+' MB'
    detail.textContent=Number.isFinite(file.size)?size:'附件'
    if(open){
      item.dataset.dcSentFile=''
      item.style.paddingRight='12px'
      item.style.cursor='pointer'
      item.tabIndex=0
      item.role='link'
      item.setAttribute('aria-label',file.name)
      item.onclick=()=>open(file.md)
      item.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();open(file.md)}}
      continue
    }
    if(transfer) {
      item.tabIndex=0
      item.role='button'
      item.setAttribute('aria-label','交给 Work：'+file.name)
      item.style.cursor='pointer'
      item.title=file.name+' · 点击交给 Work 的原生附件入口'
      item.onclick=()=>transfer(i)
      item.onkeydown=e=>{
        if(e.target===item && (e.key==='Enter'||e.key===' ')){e.preventDefault();transfer(i)}
      }
    }
    const close=make('button','position:absolute;top:4px;right:4px;width:20px;height:20px;display:grid;place-items:center;background:transparent;color:inherit;font:16px/1 system-ui;cursor:pointer;opacity:.75;border:0;border-radius:50%;padding:0',item)
    close.type='button'
    close.textContent='×'
    close.setAttribute('aria-label',(en?'Remove ':'移除附件：')+file.name)
    close.onclick=e=>{e.stopPropagation();remove(i)}
  }
  return ()=>{
    for(const url of urls) URL.revokeObjectURL(url)
    root.replaceChildren()
  }
}
