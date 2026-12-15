// Read the public input projections; do not wrap registerSource, onPick or submit.
function attachmentBridge(ctx,frame,current,remote,snapshot,showChat){
  const kit=referenceKit(), known=new Map(),temporary=new WeakMap(),picked=new Map()
  const sessions=()=>ctx.get?.('sessions')??ctx.sessions
  const workspaces=()=> (ctx.get?.('workspaces')??ctx.workspaces)?.list?.getSnapshot()?.items??[]
  const owner=id=>workspaces().find(w=>w.sessionIds.includes(id))
  const catalog=new Map()
  function book(key){
    if(!known.has(key))known.set(key,new Map())
    return known.get(key)
  }
  function filePath(file){
    try{return window.__DSH_HOST_PATHS__?.pathFor(file)||''}catch{return ''}
  }
  function address(file){
    if(!temporary.has(file))temporary.set(file,filePath(file)||'memory:'+crypto.randomUUID())
    return temporary.get(file)
  }
  // Stamp the incoming FileList *before* Work splits it into path references
  // and upload IDs. Never key an image by display name, size or timestamp.
  const ranks=new WeakMap(),confirmed=new WeakMap()
  let sequence=0
  function rank(raw,order){
    if(!ranks.has(raw))ranks.set(raw,order??++sequence)
    return ranks.get(raw)
  }
  function ordered(files){
    const rows=files.map(f=>{
      const order=f.raw?rank(f.raw,f.order):f.order??++sequence
      return f.order===order?f:{...f,order}
    })
    return rows.sort((a,b)=>a.order-b.order)
  }
  function unique(files){
    const seen=new Set()
    return ordered(files).filter(f=>{
      if(f.image)return true
      const key=f.location??address(f.raw)
      if(seen.has(key))return false
      seen.add(key)
      return true
    })
  }
  function inputFor(id){
    const binding=id&&sessions()?.binding?.(id)
    return binding && (ctx.get?.('conversation')??ctx.conversation)?.input?.for(binding.ctx)
  }
  // A confirmed path is part of the draft, not of its last text occurrence.
  // Native uploads retain their own lifecycle (attachmentIds).
  const retained=new Map()
  function clearPaths(id){
    retained.delete(id)
    picked.delete(id)
  }
  function paths(id){
    const workspace=owner(id)?.workspaceId
    if(retained.has(id)&&retained.get(id).workspace!==workspace)clearPaths(id)
    if(!retained.has(id))retained.set(id,{workspace,files:new Map()})
    return retained.get(id).files
  }
  const pathKey=f=>f.location?'pool:'+f.location:'file:'+address(f.raw).replace(/\\/g,'/')
  function dropPath(id,f){
    paths(id).delete(pathKey(f))
    if(!f.location&&f.raw)picked.get(id)?.delete(address(f.raw).replace(/\\/g,'/'))
  }
  function syncPaths(id,previous,files){
    const active=paths(id)
    const kept=new Set(files.filter(f=>f.pathRef).map(pathKey))
    for(const f of previous)if(!kept.has(pathKey(f)))dropPath(id,f)
    for(const f of files){
      if(!f.pathRef)continue
      if(!f.location){
        // A new blank may have replaced the previous Work session. Only a
        // File paired with a real picker event in this workspace may follow.
        const original=confirmed.get(f.raw)
        if(original&&original.workspace===owner(id)?.workspaceId&&original.ref===f.pathRef){
          active.set(pathKey(f),f)
          if(!picked.has(id))picked.set(id,new Map())
          picked.get(id).set(address(f.raw).replace(/\\/g,'/'),f.raw)
        }
        continue
      }
      if(!f.poolId)continue
      const row=catalog.get(f.pathRef)
      if(row?.id===f.poolId&&row.workspace===owner(id)?.workspaceId){
        const {raw,...metadata}=f
        active.set(pathKey(f),metadata)
      }
    }
    if(id===activeId)refreshView?.()
  }
  function documents(id){
    const state=inputFor(id)?.state?.getSnapshot()
    if(!state)return []
    const active=paths(id)
    const native=(ctx.get?.('conversation')??ctx.conversation)?.resolveDraftAttachments?.(state.attachmentIds??[])??[]
    const docs=native.filter(f=>f.kind!=='image').map(({id,file})=>({raw:file,name:file.name,size:file.size,nativeId:id,image:false}))
    // Desktop files are native path chips, not uploads. Only use File objects
    // actually picked for this editor; never dereference arbitrary typed paths.
    const cwd=sessions()?.list.getSnapshot().byId[id]?.cwd??owner(id)?.path
    const norm=s=>s?.replace(/\\/g,'/').replace(/\/$/,'')
    for(const o of state.occurrences??[]){
      if(o.source==='dsh-attachment'){
        const row=catalog.get(o.ref)
        if(row?.location && row.workspace===owner(id)?.workspaceId)
          docs.push({order:row.order??=++sequence,name:row.name,size:row.size,image:false,pathRef:o.ref,poolId:row.id,location:row.location})
        continue
      }
      if(o.source!=='reference'||o.appearance!=='file')continue
      const path=norm(o.ref.replace(/^@/,'').replace(/^"(.*)"$/,'$1'))
      const raw=picked.get(id)?.get(path)??picked.get(id)?.get(norm(cwd)+'/'+path)
      if(raw)docs.push({raw,pathToken:kit.attachment(raw.name,address(raw)),name:raw.name,size:raw.size,image:false,pathRef:o.ref})
    }
    for(const f of ordered(docs))if(f.pathRef){
      active.set(pathKey(f),f)
      if(f.raw)confirmed.set(f.raw,{workspace:owner(id)?.workspaceId,ref:f.pathRef})
    }
    return unique([...docs.filter(f=>f.nativeId),...active.values()])
  }
  function capture(e){
    const card=e.target.closest?.('[data-composer-card]')??document.querySelector('[data-conversation-session] [data-composer-card]')
    const id=card?.closest('[data-conversation-session]')?.dataset.conversationSession
    if(!id)return
    for(const f of e.dataTransfer?.files??e.clipboardData?.files??e.target.files??[]){
      rank(f)
      const path=filePath(f)
      if(!path||f.type.startsWith('image/'))continue
      paths(id)
      if(!picked.has(id))picked.set(id,new Map())
      picked.get(id).set(path.replace(/\\/g,'/'),f)
    }
  }
  async function call(workspace,req){
    if(!workspace)return null
    const result=await remote()?.pool?.({workspace,...req})
    if(req.op==='put'&&!result)throw Error('附件池未连接')
    return result
  }
  const attachment=(name,md)=>({source:'dsh-attachment',label:name,appearance:'file',ref:md,clipboardText:md})
  async function options(workspace,query,files,sessionId){
    const needle=query.toLowerCase()
    const rows=[]
    for(const f of unique(files)){
      if(f.image||!f.name.toLowerCase().includes(needle))continue
      const md=kit.attachment(f.name,f.location??address(f.raw))
      const item={name:f.name,size:f.size,md,section:'附件',hint:'本次消息',pending:!f.poolId}
      if(f.poolId)item.id=f.poolId
      if(f.location)item.location=f.location
      rows.push(item)
      catalog.set(md,{...item,workspace,sessionId,path:f.pathRef,desktop:f.raw&&filePath(f.raw),order:f.order})
    }
    rows.forEach((row,i)=>{
      if(rows.some((other,j)=>j!==i&&other.name===row.name))row.hint+=' · '+(i+1)
    })
    const saved=await call(workspace,{op:'list',query}).catch(()=>[])??[]
    for(const doc of saved){
      const md=kit.attachment(doc.name,doc.location)
      if(rows.some(r=>r.md===md))continue
      const item={...doc,md,section:'附件',hint:'工作区 · '+(saved.some(d=>d.id!==doc.id&&d.name===doc.name)?doc.id.slice(0,6):doc.size<1024?doc.size+' B':Math.ceil(doc.size/1024)+' KB')}
      rows.push(item)
      catalog.set(md,{...item,workspace,order:catalog.get(md)?.order})
    }
    return rows
  }
  // A saved Work chip does not carry a Blob. Resolve only chips the registered
  // provider actually minted for this workspace; pasted links stay inert.
  async function prepare(){
    const id=document.querySelector('[data-conversation-session] [data-composer-card]')?.closest('[data-conversation-session]')?.dataset.conversationSession
    if(!id)return []
    const workspace=owner(id)?.workspaceId
    const files=documents(id).filter(f=>f.poolId)
    if(files.length>5||files.reduce((n,f)=>n+f.size,0)>20*1024*1024)throw Error('所选文件超过 Chat 容量')
    return Promise.all(files.map(async f=>{
      const doc=await call(workspace,{op:'get',location:f.location})
      if(!doc||doc.id!==f.poolId||doc.name!==f.name)throw Error('请重新选择工作区附件')
      return {...f,raw:new File([Uint8Array.from(atob(doc.data),c=>c.charCodeAt(0))],doc.name)}
    }))
  }
  function encode(state,id,key){
    const target=book(key)
    const paths=new Map((id?documents(id):[]).filter(f=>f.pathToken).map(f=>[f.pathRef,f.pathToken]))
    let md=kit.encode(state,target,row=>
      row.source==='reference' && paths.has(row.ref)?paths.get(row.ref):kit.convert(row))
    // /skill is a text completion, not a chip. Limit sidecar conversion to
    // the live lexicon; never claim the command or call the skill ourselves.
    const binding=id&&sessions()?.binding?.(id)
    const controller=binding&&ctx.get?.('inputTriggers')?.sessionOf?.(binding.ctx)
    const words=controller?.lexicon?.getSnapshot?.().get('/')
    if(words?.length){
      const spans=kit.parse(md)
      md=md.replace(/(^|\s)\/([^\s/]+)(?=\s|$)/gu,(whole,gap,name,i)=>{
        if(!words.includes(name)||spans.some(t=>i>=t.start&&i<t.end)||md.slice(0,i).split(String.fromCharCode(96)).length%2===0)return whole
        const token=kit.convert({source:'skill',ref:'/'+name,label:name})
        target.set(token,{plain:'/'+name})
        return gap+token
      })
    }
    return md
  }
  function draftFiles(workspace){
    const detail={workspaceId:workspace}
    frame.contentWindow?.dispatchEvent(new CustomEvent('dc-workspace-draft',{detail}))
    return detail.files??[]
  }
  function forget(workspace,file){
    const token=kit.attachment(file.name,file.location??address(file.raw))
    return text=>text.split(token).join('')
  }
  function activate(md,preferred){
    if(!md)return false
    const token=kit.parse(md)[0]
    if(!token||token.raw!==md)return false
    const {url,markdown}=token
    if(/^https?:\/\//i.test(url)){
      const dest=new URL(url)
      if(dest.username||dest.password)return false
      window.open(dest.href,'_blank','noopener,noreferrer')
      return true
    }
    const workspace=current()
    if(!workspace)return false
    const home=workspaces().find(w=>w.workspaceId===workspace)
    const sessionId=[preferred,activeId,(ctx.get?.('uiWorkspace')??ctx.uiWorkspace)?.mainReference?.sessionId,
      ...(home?.sessionIds??[])].find(k=>k&&home?.sessionIds.includes(k)&&sessions()?.binding?.(k))
    const binding=sessionId&&sessions().binding(sessionId)
    const controller=binding&&(ctx.get?.('inputTriggers')??ctx.inputTriggers)?.sessionOf?.(binding.ctx)
    const known=book(workspace).get(md)??book(workspace).get(markdown)
    const open=(source,ref,appearance)=>!!controller?.openReference?.(source,{ref,...(appearance?{appearance}:{})})
    // Only let a live registered source handle its structured payload.
    // In particular, parsing plugin:// is never a way to invoke a command.
    if(known?.source&&known.source!=='dsh-attachment'&&open(known.source,known.ref,known.appearance))return true
    if(known?.plain)return open(undefined,known.plain)
    if(url.startsWith('session://')){
      const key=decodeURIComponent(url.slice(10))
      if(snapshot().sessions.some(s=>s.id===key&&s.workspaceId===workspace)){
        showChat(key);return true
      }
      const nav=ctx.get?.('workspaceNavigation')??ctx.workspaceNavigation
      if(home?.sessionIds.includes(key)&&nav?.openSession){nav.openSession(key);return true}
      return false
    }
    let path
    if(url.startsWith('attach://')){
      const item=catalog.get(markdown)??catalog.get(md)
      const selected=documents(sessionId).find(f=>f.pathToken===markdown)
      if(selected?.pathRef)return open('reference',selected.pathRef,'file')
      if(item?.workspace===workspace&&!item.location&&item.path)return open('reference',item.path,'file')
      const loc=url.slice(9)
      if(/^[a-f0-9]{64}\/content\.[a-z0-9]{1,10}$/i.test(loc))path='.dsh/attachments/v1/'+loc
      else if(item?.workspace===workspace&&item.desktop)path=item.desktop
    }else if(url.startsWith('file://workspace/')){
      path=decodeURIComponent(url.slice('file://workspace/'.length))
      if(/(^|[\\/])\.\.([\\/]|$)|^[\\/]|:/.test(path))return false
    }
    // A direct click can request the native file preview. Unlike a
    // selected File, this does not enroll a pasted path in the model scope.
    if(!path&&/^(attach|file):\/\/\/[a-z]:\//i.test(url))
      path=decodeURIComponent(url.slice(url.indexOf(':///')+4))
    if(!path||/["\x00-\x1f]/.test(path)||/^(?:[\\/]{2}|[a-z]:.*:)/i.test(path))return false
    return open('reference','@"'+path+'"',path.endsWith('/')?'folder':'file')
  }
  function preview(md,id){
    try{return activate(md,id)}catch{return false}
  }
  async function mentionItems({sessionId},{query,signal,drilled,quoted},files){
    const workspace=owner(sessionId)?.workspaceId
    if(!workspace||drilled||quoted||signal?.aborted)return []
    const hits=await options(workspace,query,files,sessionId)
    if(signal?.aborted)return []
    const items=hits.map(row=>({name:row.name,section:'附件',description:row.hint,value:row.md,icon:'file'}))
    const state=snapshot()
    for(const s of state.sessions??[]){
      if(s.workspaceId!==workspace||s.id===state.activeId||!s.title.toLowerCase().includes(query.toLowerCase()))continue
      items.push({name:s.title,section:'会话',description:'Chat',value:kit.session(s.title,s.id),icon:'session'})
    }
    return items
  }
  const source={
    trigger:'@', name:'dsh-attachment',showGroupTitle:false,
    async candidates({sessionId},req){
      const workspace=owner(sessionId)?.workspaceId
      if(!workspace)return []
      const local=documents(sessionId)
      if(sessions().list.getSnapshot().byId[sessionId]?.blank)
        local.push(...draftFiles(workspace).filter(f=>!f.nativeId&&!f.pathRef))
      return mentionItems({sessionId},req,local)
    },
    openReference(session,{ref}){
      return preview(ref.startsWith('md:')?ref.slice(3):ref,session.sessionId)
    },
    onPick({candidate,session}){
      if(candidate.icon==='session'){
        const key=owner(session.sessionId)?.workspaceId
        const match=snapshot().sessions.find(s=>s.workspaceId===key&&kit.session(s.title,s.id)===candidate.value)
        if(match)return {insert:{source:'dsh-attachment',label:match.title,appearance:'session',
          ref:'md:'+candidate.value,clipboardText:candidate.value}}
        return
      }
      const row=catalog.get(candidate.value)
      if(!row||owner(session.sessionId)?.workspaceId!==row.workspace)return
      if(row.location&&!documents(session.sessionId).some(f=>f.location===row.location))row.order=++sequence
      const insert=attachment(row.name,row.md)
      book(row.workspace).set(row.md,insert)
      return {insert}
    },
    codec:{
      clipboardText:ref=>ref.startsWith('md:')?ref.slice(3):ref,
      async serialize(ref){
        if(ref.startsWith('md:'))return ref.slice(3)
        const row=catalog.get(ref)
        if(row?.location)return ref
        if(row?.path)return row.path
        if(row?.pending)return '附件：'+row.name
        throw Error('附件已失效，请重新选择')
      }
    }
  }
  const mentions=workMentions(ctx,frame,current,workspaces,sessions,kit,book,{
    name:source.name,list:mentionItems,
    metadata(row){
      if(row.source!=='dsh-attachment')return
      const item=catalog.get(row.ref)
      if(item?.workspace===current()&&item?.location)return {id:item.id,location:item.location}
    }
  })
  async function archive(workspace,files,chat=false){
    const stored=[]
    for(const f of chat?files:unique(files)){
      if(f.poolId&&f.location){stored.push({id:f.poolId,location:f.location,name:f.name});continue}
      if(!workspace||(!chat&&f.image)||!f.raw)continue
      const blob=f.raw
      if(blob.size>20*1024*1024)throw Error('文档超过 20 MB')
      const data=await new Promise((resolve,reject)=>{
        const r=new FileReader()
        r.onload=()=>resolve(r.result.split(',')[1])
        r.onerror=()=>reject(r.error)
        r.readAsDataURL(blob)
      })
      const doc=await call(workspace,{op:'put',name:f.name,data,...chat?{chat:true,draft:!frame.contentDocument?.documentElement.hasAttribute('data-dc-docked')}:{}})
      const ext=f.name.match(/\.[a-z0-9]{1,10}$/i)?.[0]??'.bin'
      if(!doc||doc.name!==f.name||!/^[a-f0-9]{64}$/.test(doc.id)||doc.location!==doc.id+'/content'+ext)
        throw Error('工作区未返回有效的附件地址')
      stored.push({id:doc.id,location:doc.location,name:doc.name})
      catalog.set(kit.attachment(doc.name,doc.location),{...doc,workspace,order:f.order})
    }
    return stored
  }
  // A Work sink returns to plain with a cleared draft on acceptance; failed
  // sends preserve the draft and attachment ids. Ignore command adjudication.
  let watch,clean,card,editor,refreshView,activeId
  const locals=new WeakMap()
  function setLocal(host,files,drop,handoff){
    if(files.length)locals.set(host,{files,drop,handoff})
    else locals.delete(host)
    observe()
    if(host===card)refreshView?.()
  }
  function observe(){
    const next=document.querySelector('[data-conversation-session] [data-composer-card]')??
      document.querySelector('[data-conversation-content] [data-composer-card]')
    const field=next?.querySelector('[data-composer-input],textarea')
    const id=next?.closest('[data-conversation-session]')?.dataset.conversationSession
    const input=id&&inputFor(id)
    if(next===card&&editor===field&&id===activeId&&watch?.state===input?.state)return
    clean?.();clean=refreshView=undefined
    activeId=id;watch=input;card=next;editor=field
    if(!field)return
    const surface=workSurface(next,field,md=>preview(md,id))
    const service=ctx.get?.('conversation')??ctx.conversation
    const unbind=input&&bindSink(service,id)
    let attempt,composing=false
    function remove(entry){
      if(entry.local){locals.get(next)?.drop(entry.local);return}
      const state=input?.state?.getSnapshot()
      if(!state||state.phase&&state.phase!=='plain')return
      if(entry.nativeId){
        if(input.removeAttachment?.(entry.nativeId))service?.releaseDraftAttachment?.(entry.nativeId)
        return
      }
      const hit=state.occurrences?.find(o=>o.ref===entry.pathRef)
      if(hit&&(!kit.supported(state)||input.draftSnapshot?.quotes?.length))return
      dropPath(id,entry)
      if(hit){
        const saved=book(owner(id)?.workspaceId),md=kit.encode(state,saved)
        input.setDraft(kit.restore(md.split(kit.convert(hit)).join(''),saved))
      }
      refresh()
    }
    const refresh=refreshView=()=>{
      const s=input?.state?.getSnapshot()
      let files=s?documents(id):[]
      const workspace=id&&owner(id)?.workspaceId
      if(s?.phase==='sending'&&!attempt)attempt={files,workspace}
      if(s?.phase==='plain'&&attempt){
        const sent=attempt;attempt=null
        if(!s.draft&&!s.attachmentIds?.length&&sent.files.length){
          clearPaths(id)
          files=documents(id)
          archive(sent.workspace,sent.files).catch(()=>input.notify?.('error','文件已发送，工作区附件归档失败'))
        }
      }
      let view
      if(!composing&&!field.hasAttribute('data-composer-composing')){
        if(s&&typeof s.draft==='string'&&kit.supported(s)&&!input.draftSnapshot?.quotes?.length){
          view=kit.project(encode(s,id,workspace))
        }else if(!s&&!field.hasAttribute('data-lexical-editor')){
          const value=field.value??field.innerText
          view={value,chips:[]}
        }
      }
      const ids=s?.attachmentIds??[]
      const resolved=ids.length?service?.resolveDraftAttachments?.(ids)??[]:[]
      const complete=ids.length>0&&resolved.length===ids.length&&resolved.every(f=>f?.file)
      const uploads=service?.fileUploads?.getSnapshot?.()
      const native=complete?resolved.map(({id:nativeId,kind,file})=>({
        raw:file,nativeId,name:file.name,size:file.size,image:kind==='image',
        upload:uploads?.[nativeId],retry:()=>service.retryFileUpload?.(id,nativeId)
      })):[]
      const taken=new Set([...native,...files].map(f=>f.raw).filter(Boolean))
      const local=(locals.get(next)?.files??[]).filter(f=>!taken.has(f.raw)).map(f=>({...f,local:f}))
      const all=unique([...native,...files.filter(f=>f.pathRef),...local])
      surface.update(view,all,remove,entry=>locals.get(next)?.handoff(entry.local),complete)
    }
    const begin=()=>{composing=true;refresh()}
    const end=()=>{composing=false;refresh()}
    field.addEventListener('compositionstart',begin)
    field.addEventListener('compositionend',end)
    if(!input)field.addEventListener('input',refresh)
    const stop=input?.state?.subscribe?.(refresh)
    const uploadStop=input&&service?.fileUploads?.subscribe?.(refresh)
    clean=()=>{
      stop?.();uploadStop?.();unbind?.()
      field.removeEventListener('input',refresh)
      field.removeEventListener('compositionstart',begin)
      field.removeEventListener('compositionend',end)
      surface.dispose()
    }
    refresh()
  }
  async function nativeOptions(workspace,query,rows){
    const items=workspaces().find(w=>w.workspaceId===workspace)
    if(!items)return
    const byId=sessions().list.getSnapshot().byId
    const id=items.sessionIds.find(k=>sessions().binding?.(k)&&byId[k]?.blank)
    const meta=book(workspace)
    const add=(name,section,hint,ref,appearance)=>{
      const row={source:'reference',label:name,appearance,ref,clipboardText:ref}
      const md=kit.convert(row)
      meta.set(md,row)
      rows.push({name,section,hint,md})
    }
    for(const k of items.sessionIds){
      const s=byId[k]
      const label=s?.title??s?.displayTitle
      if(!label||s.blank||!label.toLowerCase().includes(query.toLowerCase()))continue
      const data=btoa(Array.from(new TextEncoder().encode(JSON.stringify(k)),c=>String.fromCharCode(c)).join('')).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')
      add(label,'会话',s.origin==='subagent'?'子代理':'Work','@['+label.replace(/[\\[\]]/g,'\\$&')+'](dsh-session:'+data+')','session')
    }
    if(!id)return
    const result=await ctx.remote.fileReferences?.list?.(id,query,new AbortController().signal)
    if(!result?.ok)return
    for(const f of result.value){
      if(!f.path||/["\n\r]/.test(f.path))continue
      const dir=f.kind==='directory'
      const path=f.path.replace(/\/$/,'')+(dir?'/':'')
      add(f.path.split('/').at(-1)+(dir?'/':''),'工作区',dir?'文件夹':'文件','@"'+path+'"',dir?'folder':'file')
    }
  }
  // Batch cold replay metadata lookups. Never fetch a document body to
  // render a badge. Only workspace-confirmed raster images need bytes.
  const listing=new Map()
  function listSaved(workspace){
    if(!listing.has(workspace))listing.set(workspace,call(workspace,{op:'list',query:''})
      .finally(()=>listing.delete(workspace)))
    return listing.get(workspace)
  }
  async function sent(workspace,files){
    const fromCatalog=f=>{
      const item=catalog.get(f.md)
      return item?.workspace===workspace&&item.location===f.location?item:null
    }
    let rows=[]
    if(files.some(f=>!fromCatalog(f))){
      rows=await listSaved(workspace)??[]
    }
    return Promise.all(files.map(async f=>{
      const doc=fromCatalog(f)??rows.find(r=>r.location===f.location)
      if(!doc||doc.name!==f.name||workspace!==current())return {}
      const info={size:doc.size}
      const ext=/\/content\.(png|jpe?g|gif|webp)$/i.exec(f.location)?.[1]
      if(ext&&doc.size<=20*1024*1024){
        try{
          const img=await call(workspace,{op:'get',location:f.location})
          if(workspace===current()&&img?.location===f.location&&img.name===f.name){
            const type='image/'+ext.toLowerCase().replace(/^jpg$/,'jpeg')
            info.raw=new Blob([Uint8Array.from(atob(img.data),c=>c.charCodeAt(0))],{type})
            info.image=true
          }
        }catch{}
      }
      return info
    }))
  }
  async function handle(m){
    const workspace=current()
    if(workspace!==m.workspace)throw Error('工作区已切换')
    if(m.op==='sent')return sent(workspace,m.files)
    if(m.op==='list'){
      const rows=await options(workspace,m.query,m.files)
      const q=m.query.toLowerCase()
      for(const s of snapshot().sessions){
        if(s.id!==snapshot().activeId&&s.workspaceId===workspace&&s.title.toLowerCase().includes(q))
          rows.push({name:s.title,section:'会话',hint:'Chat',md:kit.session(s.title,s.id)})
      }
      await nativeOptions(workspace,m.query,rows).catch(()=>{})
      return rows
    }
    if(m.op==='get')return call(workspace,{op:'get',location:m.location})
    if(m.op==='archive')return archive(workspace,m.files,true)
  }
  // Preserve native editing and submission. Only intercept copying a complete
  // chip selection when DOM anchors match the current Lexical projection.
  function copyReferences(e){
    const selection=document.getSelection()
    if(!e.clipboardData||selection?.isCollapsed||selection?.rangeCount!==1)return
    const range=selection.getRangeAt(0)
    const editor=card?.querySelector('[data-composer-input]')
    if(!editor?.contains(range.commonAncestorContainer))return
    const state=watch?.state?.getSnapshot()
    if(!state?.occurrences?.length||!kit.supported(state)||watch.draftSnapshot?.quotes?.length)return
    const chips=Array.from(editor.querySelectorAll('[data-composer-chip]'))
    if(chips.length!==state.occurrences.length)return
    const subset=chips.filter(n=>range.intersectsNode(n))
    if(!subset.length||subset.some(n=>n.contains(range.startContainer)||n.contains(range.endContainer)))return
    const part=range.cloneContents()
    const selected=Array.from(part.querySelectorAll('[data-composer-chip]'))
    if(selected.length!==subset.length)return
    const id=card.closest('[data-conversation-session]')?.dataset.conversationSession
    const docs=documents(id)
    for(const [i,node] of selected.entries()){
      const row=state.occurrences[chips.indexOf(subset[i])]
      if(node.dataset.composerChip!==row.source)return
      const doc=row.source==='reference'&&docs.find(f=>f.pathRef===row.ref)
      node.replaceWith(doc?.pathToken||kit.convert(row))
    }
    for(const br of part.querySelectorAll('br'))br.replaceWith('\\n')
    for(const p of part.querySelectorAll('p:not(:last-child)'))p.append('\\n')
    const md=kit.clipboard(part.textContent)
    e.clipboardData.setData('text/plain',md)
    e.clipboardData.setData('text/markdown',md)
    e.preventDefault()
    e.stopPropagation()
  }
  // Intercept text *before* the Work plain-text paste handler. Only a
  // reference already in this draft can carry an active native identity.
  // External links get visual chips whose codec returns just Markdown.
  function pasteReferences(e){
    const data=e.clipboardData
    const editor=e.target?.closest?.('[data-composer-input]')
    if(!editor||!card?.contains(editor)||!watch?.insertReference||!data||
       e.defaultPrevented||data.files?.length||data.types?.includes('application/x-dsh-file')||
       editor.hasAttribute('data-composer-composing')||watch.editor?.isComposing?.())return
    const state=watch.state.getSnapshot()
    if(state.phase!=='plain'||!kit.supported(state))return
    const text=(data.getData('text/markdown')||data.getData('text/plain')).replace(/\r\n?/g,'\n')
    if(!text||text.length>262144||/[\u0000\ue100-\ue11d\ufffc]/u.test(text))return
    const links=kit.parse(text)
    if(!links.length||links.length>100)return
    const actions=watch.actions
    const span=actions?.captureInsertion?.()??(watch.caretSpan&&{...watch.caretSpan(),draftRev:state.draftRev})
    if(!span||span.draftRev!==state.draftRev)return
    const id=card.closest('[data-conversation-session]')?.dataset.conversationSession
    const docs=documents(id)
    const live=new Map()
    for(const row of state.occurrences??[]){
      const {source,ref,label,appearance,clipboardText}=row
      const doc=source==='reference'&&docs.find(f=>f.pathRef===ref)
      const md=doc?.pathToken||kit.convert(row)
      live.set(kit.clipboard(md),{source,ref,label,appearance,clipboardText})
    }
    function reference(t){
      const md=t.markdown
      const appearance=t.url.startsWith('session:')?'session':
        /^(file|attach):/.test(t.url)?(t.url.endsWith('/')?'folder':'file'):undefined
      return live.get(md)??{source:'dsh-attachment',ref:'md:'+md,label:t.name,appearance,clipboardText:md}
    }
    if(links.length===1&&links[0].raw===text){
      if(!watch.insertReference(reference(links[0]),span))return
    }else{
      if(!actions?.insertText||!actions.captureInsertion)return
      // Use native detect positions: chips occupy one UTF-16 position
      // regardless of their label or clipboard length. Replace only the
      // pasted range, never rebuild the rest of a live Lexical document.
      if(!actions.insertText(text,span))return
      let delta=0
      for(const token of links){
        const start=span.start+token.start+delta
        const end=start+token.raw.length
        const draftRev=watch.state.getSnapshot().draftRev
        if(!watch.insertReference(reference(token),{start,end,draftRev}))break
        delta+=1-token.raw.length
        // The native picker may add a separator. Pasting prose must not
        // insert an extra blank before punctuation or adjacent references.
        const next=actions.captureInsertion()
        if(next.start===start+2&&next.end===next.start){
          if(!actions.insertText('',{...next,start:start+1}))break
        }
      }
      const end=span.start+text.length+delta
      actions.insertText('',{start:end,end,draftRev:watch.state.getSnapshot().draftRev})
    }
    e.preventDefault()
    e.stopImmediatePropagation()
  }
  // Work normally serializes desktop paths via inline chips. Include missing
  // addresses only at its plain-message sink, never by rewriting the editor.
  function bindSink(service,sessionId){
    const send=service?.sendSession
    if(typeof send!=='function')return
    const own=Object.hasOwn(service,'sendSession')
    async function withPaths(session,text,ids,mode,signal,accept){
      const id=session?.sessionId
      const forward=body=>send.call(this,session,body,ids,mode,signal,accept)
      const draft=retained.get(id)
      if(id!==sessionId||!signal||!accept||!draft?.files.size)return forward(text)
      // DSH publishes 'sending' immediately after invoking the sink.
      await Promise.resolve()
      const state=inputFor(id)?.state?.getSnapshot()
      if(signal.aborted||state?.phase!=='sending'||retained.get(id)!==draft||
         owner(id)?.workspaceId!==draft.workspace)return forward(text)
      const refs=new Set((state.occurrences??[]).map(o=>o.ref))
      const missing=[]
      for(const f of draft.files.values()){
        if(refs.has(f.pathRef)||(f.pathToken&&refs.has(f.pathToken)))continue
        missing.push(f.location?kit.attachment(f.name,f.location):f.pathRef)
      }
      return forward(missing.length?[text,...missing].filter(Boolean).join('\n\n'):text)
    }
    if(!Reflect.set(service,'sendSession',withPaths))return
    return ()=>{
      if(service.sendSession!==withPaths)return
      if(own)service.sendSession=send
      else delete service.sendSession
    }
  }
  // Native Work owns the bubble and selection. Only the
  // canonical pool link (or its old serialized spelling) is an attachment.
  const slot='conversation.user.text.node'
  const rule={id:'dsh-attachment',order:20,match(text,from){
    if(!text.includes('attach://')&&!text.includes('.dsh/attachments/v1/'))return
    const t=kit.workLinks(text,true).find(t=>t.start>=from)
    if(t)return {id:'dsh-attachment',start:Math.max(from,t.trailerStart??t.start),end:t.end,
      data:{location:t.location,name:t.name,trailer:t.trailerStart!==undefined}}
  }}
  // DSH passes the stored Markdown to MessageIconActions, not the visible body.
  function bindBodyCopy(bubble,sessionId){
    const actions=bubble.parentElement.nextElementSibling
    if(!actions?.matches('[data-clock="start"]'))return
    async function copy(e){
      const button=e.target.closest?.('button')
      if(!button||button!==actions.querySelector('button'))return
      e.preventDefault()
      e.stopPropagation()
      const text=bubble.hidden?'':bubble.innerText
      const input=inputFor(sessionId)
      if(!text.trim())return input?.notify?.('info','没有可复制的正文')
      try{
        await navigator.clipboard.writeText(text)
      }catch{
        input?.notify?.('error','复制失败，请选中正文后复制')
      }
    }
    actions.addEventListener('click',copy,true)
    return ()=>actions.removeEventListener('click',copy,true)
  }
  // One sibling in the native user stack. Metadata can resolve out of order.
  const rails=new WeakMap()
  function mountFile(bubble,offset,file,open,sessionId){
    let rail=rails.get(bubble)
    if(!rail){
      const root=document.createElement('div')
      bubble.before(root)
      rail={root,entries:new Map(),hidden:bubble.hidden,unbindCopy:bindBodyCopy(bubble,sessionId)}
      rails.set(bubble,rail)
    }
    function paint(){
      rail.release?.()
      if(!rail.entries.size){
        rail.unbindCopy?.()
        rail.root.remove()
        bubble.hidden=rail.hidden
        rails.delete(bubble)
        return
      }
      const files=new Map()
      for(const [,f] of [...rail.entries].sort(([a],[b])=>a-b))files.set(f.location,f)
      rail.release=sentSurface(rail.root,[...files.values()],open)
      bubble.hidden=rail.hidden||!bubble.textContent.trim()
    }
    rail.entries.set(offset,file)
    paint()
    return ()=>{rail.entries.delete(offset);paint()}
  }
  function WorkFile({sessionId,node,raw,interactive}){
    const root=useRef(null)
    const {name,location,trailer}=node.data
    const workspace=owner(sessionId)?.workspaceId
    useLayoutEffect(()=>{
      const el=root.current
      const bubble=el.closest('[data-message-bubble]')
      el.textContent=name||raw
      if(!workspace||!interactive||!bubble)return
      let active=true,release
      const open=link=>{
        if(workspace===current()&&owner(sessionId)?.workspaceId===workspace)preview(link,sessionId)
      }
      const show=doc=>{
        if(!active||!doc||doc.location!==location||(name&&name!==doc.name))return
        const md=kit.attachment(doc.name,location)
        el.replaceChildren()
        if(!trailer){
          const link=document.createElement('span')
          link.role='link'
          link.tabIndex=0
          link.dataset.dcRef='attach'
          link.textContent=link.title=doc.name
          Object.assign(link.style,sentLinkStyle())
          link.onclick=e=>{if(!e.shiftKey&&document.getSelection()?.isCollapsed)open(md)}
          link.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();open(md)}}
          el.append(link)
        }
        release=mountFile(bubble,node.start,{name:doc.name,size:doc.size,location,md},open,sessionId)
      }
      const item=catalog.get(name?kit.attachment(name,location):raw)
      if(item?.workspace===workspace)show(item)
      else listSaved(workspace).then(rows=>show(rows?.find(r=>r.location===location))).catch(()=>{})
      return ()=>{active=false;release?.()}
    },[workspace,sessionId,node.start,name,location,trailer,raw,interactive])
    return h('span',{ref:root})
  }
  function start(){
    ctx.inject?.(['uiConversation'],scope=>{
      const registry=(scope.get?.('uiConversation')??scope.uiConversation)?.userText
      if(!registry)return
      scope.effect(()=>registry.register(rule))
      scope.slots.inject(slot,()=>scope.slots.register({name:slot,key:rule.id,priority:100},WorkFile))
    })
    const list=sessions()?.list
    const prune=list?.subscribe?.(()=>{
      const snapshot=list.getSnapshot()
      if(snapshot?.phase==='ready')for(const id of retained.keys())if(!snapshot.byId[id])clearPaths(id)
    })
    const fn=e=>{
      const m=e.detail
      if(m.op==='mentions'){
        try{m.owner=mentions.start(m)}catch{mentions.stop()}
        return
      }
      if(m.op==='activate'){m.opened=preview(m.md);return}
      if(m.op==='order'){
        m.sorted=ordered(m.files)
        for(const f of m.sorted)if(f.poolId&&f.location){
          const row=catalog.get(kit.attachment(f.name,f.location))
          if(row&&row.workspace===current())row.order=f.order
        }
        return
      }
      if(m.op==='address'){m.address=address(m.file);return}
      if(m.op==='remember'){
        const row=catalog.get(m.md)
        if(row&&row.workspace===current())book(row.workspace).set(m.md,attachment(row.name,m.md))
        return
      }
      m.task=handle(m)
    }
    frame.addEventListener?.('dc-pool',fn)
    document.addEventListener?.('copy',copyReferences,true)
    document.addEventListener?.('paste',pasteReferences,true)
    const events=['change','drop','paste']
    for(const t of events)document.addEventListener?.(t,capture,true)
    const observer=new MutationObserver(observe)
    observer.observe(document.body,{childList:true,subtree:true})
    ctx.inject?.(['inputTriggers'],scope=>{
      const triggers=scope.get?.('inputTriggers')??scope.inputTriggers
      if(triggers?.registerSource)scope.effect(()=>triggers.registerSource(source))
    })
    return ()=>{
      mentions.stop();observer.disconnect();clean?.()
      frame.removeEventListener?.('dc-pool',fn)
      for(const t of events)document.removeEventListener?.(t,capture,true)
      document.removeEventListener?.('copy',copyReferences,true)
      document.removeEventListener?.('paste',pasteReferences,true)
      prune?.();retained.clear();picked.clear();known.clear();catalog.clear()
    }
  }
  return {start,mentions,kit,book,setLocal,documents,syncPaths,clearPaths,unique,encode,prepare,forget}
}
