// Exercise the real iframe application, MessageChannel, DSH client bridge and
// panel components. Only the surrounding desktop services and model are fakes.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {launch} from './browser-fixture/launch.mjs'

import {installMenu,workHost} from './browser-fixture/work-menu.mjs'
import {installSettings} from './browser-fixture/chat-settings.mjs'
import {nativeShell,runNative,geometry,publishTurns,railProbe} from "./browser-fixture/native-chat.mjs"
const bundle=readFileSync(process.env.DSH_CHAT_CLIENT || new URL('../src/client.js',import.meta.url),'utf8')
const chatSwitch=page=>page.getByRole('radio',{name:'Chat',exact:true})

function desktop({fallback,blank,hero}) {
  if(fallback) Object.defineProperty(Element.prototype,'moveBefore',{value:undefined})
  const React=window.__fixtureReact.react
  const h=React.createElement
  const view=window.__fixtureReact['react-dom/client'].createRoot(document.getElementById('root'))
  const data=window.host={loads:0,ready:0,mounts:[],catalogs:0,requests:[],standards:[],aborts:0}
  const disposers=[]
  let snapshot={activePanelId:null}, nav
  const listeners=new Set()
  const panelInfo={
    subscribe(fn){listeners.add(fn);return ()=>listeners.delete(fn)},
    getSnapshot:()=>snapshot,
  }
  const slots={}
  const layout={
    panelInfo,toggleSidebar(){data.toggled=true},
    beginNavigation(){nav?.abort();nav=new AbortController();return nav.signal},
    selectPanel(activePanelId){
      if(activePanelId!==null && slots.main.key!==activePanelId) throw Error('Unknown panel')
      nav?.abort()
      snapshot={activePanelId}
      listeners.forEach(fn=>fn())
    },
  }
  const workspace={
    startSession(id,opts){data.standards.push({id,opts});layout.selectPanel(null)},
  }
  const bridge={
    async catalog(){
      data.catalogs++
      const current={provider:'deepseek',model:'local',reasoningEffort:'high'}
      return {ok:true,value:{current,models:[{...current,name:'本地测试模型',efforts:[{id:'high',name:'高'}]}]}}
    },
    async *reply(request,signal){
      data.requests.push(request)
      const index=data.requests.length
      if(request.messages[0].content==='流式验证') {
        yield {type:'reasoning',text:'已读入第一批'}
        await new Promise(resolve=>{data.next=resolve})
        yield {type:'reasoning',text:'，正在处理第二批'}
        await new Promise(resolve=>{data.more=resolve})
      }
      yield {type:'text',text:'**收到** '+index}
      if(index===1 || index===3) await new Promise(resolve=>{
        data.release=resolve
        signal.addEventListener('abort',()=>{data.aborts++;resolve()},{once:true})
      })
      if(signal.aborted) return
      yield {type:'text',text:'，已完成'}
      yield {type:'finish',reason:'stop'}
    },
  }
  const items=[{workspaceId:'a',title:'文档项目',sessionIds:['a1']},
    {workspaceId:'b',title:'前端项目',sessionIds:['pin','b1']}]
  const byId={a1:{id:'a1',updatedAt:2},pin:{id:'pin',updatedAt:1},
    b1:{id:'b1',updatedAt:3,retainedBy:{mainView:1}}}
  data.clears=0
  if (blank) {
    byId.b1.retainedBy.mainView=0
    byId.draft={id:'draft',blank:true,retainedBy:{mainView:0}}
    items[1].sessionIds.push('draft')
    // Mirror UiWorkspaceService.clearMain: release, not delete, then show Conversation.
    if (blank!=='legacy') workspace.clearMain=()=>{
      data.clears++
      const id=workspace.mainReference.sessionId
      workspace.mainReference=undefined
      byId[id].retainedBy.mainView=0
      layout.selectPanel(null)
    }
  }
  const source=value=>({subscribe:()=>()=>{},getSnapshot:()=>value})
  const sessions={list:source({byId,phase:'ready'})}
  const workspaces={list:source({items,phase:'ready',pinnedSessionIds:['pin'],archivedSessionIds:[]})}
  let prefs={groupBy:'workspace',archivedFilter:'default',orderBy:'updated'}
  const watchers=new Set()
  const viewStore={subscribe(fn){watchers.add(fn);return ()=>watchers.delete(fn)},getSnapshot:()=>prefs}
  data.view=patch=>{prefs={...prefs,...patch};watchers.forEach(fn=>fn())}
  const ctx={
    get(name){return {layout,sessions,workspaces,uiWorkspace:workspace,'remote.dshChatDemo':bridge}[name]},
    effect(fn){disposers.push(fn())},
    slots:{
      entriesOfSlot:name=>name==='sidebar.workspaces'?[{store:{create:()=>viewStore}}]:[],
      inject(name,fn){disposers.push(fn())},
      register({name,key},View){slots[name]={key,View};return ()=>delete slots[name]},
    },
    remote:{async $mount(manifest){data.mounts.push(manifest.descriptors.map(item=>item.id))}},
  }
  window.addEventListener('message',event=>{
    if(event.data?.type==='dsh-chat:ready') data.ready++
  })
  document.addEventListener('load',event=>{
    if(event.target?.matches?.('iframe[data-dsh-chat-demo]')) data.loads++
  },true)
  data.pool=[]
  bridge.pool=async q=>{
    data.pool.push(q)
    if(q.op==='put'){
      const id=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await new Blob([q.name,'\0',Uint8Array.from(atob(q.data),c=>c.charCodeAt(0))]).arrayBuffer())),x=>x.toString(16).padStart(2,'0')).join('')
      data.doc={id,name:q.name,data:q.data,location:id+'/content.'+q.name.split('.').pop()}
      return {ok:true,value:data.doc}
    }
    if(q.op==='list')return {ok:true,value:data.doc&&data.doc.name.includes(q.query)?[data.doc]:[]}
    return {ok:true,value:data.doc}
  }
  ctx.inject=(names,fn)=>fn(ctx)
  ctx.inputTriggers={registerSource(src){data.provider=src;return ()=>{delete data.provider}}}
  if(hero==='references'){
    const handlers=new Set()
    let state={phase:'plain',attachmentIds:[],occurrences:[],draft:''}
    const input=data.input={
      state:{getSnapshot:()=>state,subscribe:fn=>{handlers.add(fn);return ()=>handlers.delete(fn)}},
      update(next){state={...state,...next};for(const fn of handlers)fn()},
      setDraft(v){this.update({draft:typeof v==='string'?v:v.text,occurrences:v.references??[]})}
    }
    const base=ctx.get
    data.conversation={input:{for:()=>input},async sendSession(session,text){return text}}
    ctx.get=name=>name==='conversation'?data.conversation:name==='inputTriggers'?ctx.inputTriggers:base(name)
    sessions.binding=()=>({ctx:{}})
    ctx.inputTriggers.sessionOf=()=>({lexicon:{getSnapshot:()=>new Map([['/',['explain']]])}})
    byId.b1.cwd='F:/project'
    window.__DSH_HOST_PATHS__={pathFor:f=>'F:/project/'+f.name}
  }
  window.installSettings?.(ctx,data)
  window.installWork?.(ctx,data,sessions,workspace)
  window.plugin.apply(ctx)
  data.frame=slots['conversation.hero.frame'].View
  data.Leading=slots['sidebar.session.row.leading']?.View
  function nativeNew(item) {
    if(item) {
      for(const row of Object.values(byId)) row.retainedBy={mainView:0}
      const id=item.sessionIds.at(-1)
      byId[id].retainedBy.mainView=1
      workspace.mainReference={sessionId:id}
    }
    layout.selectPanel(null)
  }
  function Project({item}) {
    const [expanded,setExpanded]=React.useState(true)
    const titles={draft:'新会话',a1:blank?'新会话':'整理会议记录',b1:'组件库升级',pin:'置顶 · 发布计划'}
    return h('div',{'data-project':item.workspaceId,style:{'--dsh-workspace-indent':'0px'}},
      h('div',{role:'treeitem','aria-expanded':expanded,'data-row-key':'workspace:'+item.workspaceId,
        onClick:()=>setExpanded(!expanded)},h('span',null,(expanded?'⌄  ':'›  ')+item.title),
        h('button',{'aria-label':'在 '+item.title+' 新建对话',className:'native-create',
          onClick:e=>{e.stopPropagation();setExpanded(true);nativeNew(item)}},'＋')),
      expanded && item.sessionIds.filter(id=>!byId[id].blank || byId[id].retainedBy.mainView>0).map(id=>h('div',{role:'treeitem','data-row-key':'session:'+id,key:id,
        onClick:()=>layout.selectPanel(null)},data.Leading&&h(data.Leading,{sessionId:id}),titles[id])))
  }
  function WorkspaceTree(){
    const {groupBy}=React.useSyncExternalStore(viewStore.subscribe,viewStore.getSnapshot)
    const flat=groupBy==='flat'
    return h('div',{'data-slot':'sidebar.workspaces'},h('button',{id:'workspace',onClick:()=>layout.selectPanel(null)},'工作区'),
      h('div',{'data-sidebar-list-area':''},h('div',{role:'tree',key:groupBy},flat ? Object.keys(byId).map(id=>h('div',{key:id,'data-row-key':'session:'+id},id)) : items.map(item=>h(Project,{key:item.workspaceId,item})))))
  }
  function Standard(){
    if(data.nativeView)return h(data.nativeView)
    const editor=h('textarea',{placeholder:'标准输入'})
    const Frame=slots['conversation.hero.frame'].View
    if (!hero) return h(Frame,{hero:true},editor)
    return h('div',{'data-conversation-content':'','data-conversation-session':hero==='references'?'b1':undefined},
      h(Frame,{hero:true},h('div',{'data-conversation-scroll':'',style:{padding:'110px 30px'}},
        h('h2',{},'原生标题'),h('div',{style:{display:'contents'}},h('button',{},'工作区')),
        h('div',{'data-composer-card':'',style:{width:'75%',height:160,border:'1px solid gray'}},
          editor,h('input',{type:'file',hidden:true}),
          h('button',{'aria-label':'发送','aria-busy':false,style:{width:34,height:34}},h('svg',{width:16,height:16}))))))
  }
  function App(){
    const {activePanelId}=React.useSyncExternalStore(panelInfo.subscribe,panelInfo.getSnapshot)
    return h('div',{style:{display:'grid',gridTemplateColumns:'248px 1fr',height:'100vh'}},
      h('aside',{'data-slot':'sidebar'},
        h('button',{id:'native-new',onClick:()=>nativeNew()},'新建对话'),
        h('div',{style:{display:'flex',flexDirection:'column'}},
          h(WorkspaceTree)),
        h('div',{'data-slot':'sidebar.footer.action'},slots['sidebar.footer.action']&&h(slots['sidebar.footer.action'].View,{wide:true}))),
      h('div',{'data-slot':'main','data-panel':activePanelId??'conversation',style:{minWidth:0,minHeight:0}},
        activePanelId===null
          ? h(Standard)
          : h(slots.main.View)))
  }
  view.render(h(App))
  data.dispose=()=>{view.unmount();for(const fn of disposers.reverse()) fn?.()}
}

async function setup(t,fallback=false,blank=false,hero=false,workMenu=false){
  // The existing DSH fixture exposes its packaged React. Use a separate
  // secure, fully intercepted origin so srcdoc can use IndexedDB.
  const fixture=await launch({plugin:null})
  const errors=[]
  t.after(async()=>{await fixture.close();assert.deepEqual(errors,[])})
  const runtime=await fixture.page.evaluate(()=>[...document.scripts].find(el=>el.text.includes('window.__fixtureReact=')).text)
  const page=await fixture.browser.newPage({locale:'zh-CN',viewport:{width:1280,height:780},serviceWorkers:'block'})
  page.setDefaultTimeout(12000)
  page.on('pageerror',e=>errors.push(e.message))
  const url='https://dsh-chat.test/'
  await page.route('**/*',route=>{
    if(route.request().url()===url) return route.fulfill({contentType:'text/html',body:
      `<!doctype html><style>
        body{margin:0;font:14px system-ui;color:#2d3542}
        aside{background:#f7f8fa;padding:16px 12px}
        [data-row-key]{display:flex;align-items:center;justify-content:space-between;cursor:pointer;font-size:13px;
          padding:0 10px;box-sizing:border-box;height:32px;margin:2px 0}
        [data-row-key^='session:']{padding-left:34px}
        [data-row-key^='workspace:']{font-weight:600;margin-top:10px}
        #native-new,.native-create{border:0;background:transparent;cursor:pointer;color:inherit;font:inherit}
        #native-new{font-weight:500;text-align:left;border-radius:9px;padding:8px 10px;width:100%;background:#e9edf4}
        .native-create{padding:4px;font-size:16px;color:#526070}
        #workspace{display:block;border:none;background:none;padding:14px 8px;font:inherit;color:#747c89}
      </style><div id="root"></div>`})
    errors.push('Unexpected external request '+route.request().url().slice(0,120))
    return route.abort()
  })
  await page.goto(url)
  await page.addScriptTag({content:runtime})
  await page.evaluate(()=>{
    window.__ModuleLoader__={load({factory}){window.plugin=factory(id=>window.__fixtureReact[id])}}
  })
  // Only the native suite loads the shipping build. Earlier suites still
  // exercise the no-Session stand-alone compatibility fixture separately.
  const client=workMenu==='native'?bundle:readFileSync(new URL('../temp/demo-fixture.js',import.meta.url),'utf8')
  await page.addScriptTag({content:client})
  if(workMenu==='native'){
    await page.addScriptTag({content:'window.installSettings='+installSettings.toString()})
    await page.addScriptTag({content:'window.installWork='+nativeShell.toString()})
  }else if(workMenu){
    await installMenu(page)
    await page.addScriptTag({content:'window.installWork='+workHost.toString()})
  }
  await page.evaluate(desktop,{fallback,blank,hero})
  const iframe=page.locator('iframe[data-dsh-chat-demo]')
  const frame=page.frameLocator('iframe[data-dsh-chat-demo]')
  const editor=frame.locator('textarea[placeholder]')
  const mode=id=>page.locator('[data-panel="'+id+'"]').waitFor()
  const answer=frame.locator('.ds-assistant-message-main-content')
  const send=async text=>{
    await editor.fill(text)
    await frame.getByRole('button',{name:'发送',exact:true}).click()
  }
  await page.waitForFunction(()=>host.loads && host.ready && host.catalogs)
  await page.evaluate(()=>{window.original=document.querySelector('iframe').contentDocument})
  const intact=async()=>{
    assert.deepEqual(await page.evaluate(()=>({
      count:document.querySelectorAll('iframe[data-dsh-chat-demo]').length,
      same:window.original===document.querySelector('iframe').contentDocument,
      ready:host.ready,loads:host.loads,mounts:host.mounts,
    })),{count:1,same:true,ready:1,loads:1,mounts:[['dshChatDemo/catalog','dshChatDemo/settings','dshChatDemo/branch','dshChatDemo/decoded','dshChatDemo/pool','dshChatDemo/reply']]})
  }
  return {page,frame,iframe,editor,answer,mode,send,intact}
}

test('Demo keeps one iframe and unsent draft across Chat, Standard and workspace navigation',async t=>{
  const {page,iframe,frame,editor,mode,intact}=await setup(t)
  assert.equal(await iframe.isVisible(),false)
  await chatSwitch(page).click()
  await mode('dsh-chat')
  await editor.waitFor()
  assert.deepEqual(await iframe.boundingBox(),{x:248,y:0,width:1032,height:780})
  assert.ok((await editor.boundingBox()).width>300)
  await editor.fill('保留我的未发送草稿')
  await page.getByRole('radio',{name:'Work'}).click()
  await mode('conversation')
  assert.equal(await iframe.isVisible(),false)
  assert.deepEqual(await page.evaluate(()=>host.standards),[{id:'b',opts:{agentPreset:'standard'}}])
  await chatSwitch(page).click()
  assert.equal(await editor.inputValue(),'保留我的未发送草稿')
  const background=()=>page.locator('[data-dc-surface]').evaluate(el=>getComputedStyle(el).backgroundColor)
  const light=await background()
  const transparent=()=>iframe.evaluate(frame=>{
    const doc=frame.contentDocument,win=frame.contentWindow
    if(getComputedStyle(frame).colorScheme!==win.getComputedStyle(doc.documentElement).colorScheme) return false
    for(let el=doc.querySelector('[data-dc-welcome]');el;el=el.parentElement) {
      if(win.getComputedStyle(el).backgroundColor!=='rgba(0, 0, 0, 0)')return false
    }
    return true
  })
  assert.equal(light,'rgb(255, 255, 255)')
  assert.ok(await transparent())
  await page.evaluate(()=>document.body.setAttribute('data-ds-dark-theme','dark'))
  // The official layout is fixed, so the body itself can be zero height.
  await frame.locator('body.dark').waitFor({state:'attached'})
  await editor.waitFor()
  assert.notEqual(await background(),light)
  assert.ok(await transparent())
  await page.getByRole('radio',{name:'Work'}).click()
  await mode('conversation')
  assert.notEqual(await background(),light)
  await chatSwitch(page).click()
  await mode('dsh-chat')
  await page.locator('#workspace').click()
  await mode('conversation')
  await intact()
  await page.evaluate(()=>host.dispose())
  assert.equal(await iframe.count(),0)
})

test('Demo streams over the real bridge, completes while parked and restores history from the sidebar',async t=>{
  const {page,frame,iframe,answer,editor,mode,send,intact}=await setup(t)
  const fresh=async()=>{
    await page.getByRole('button',{name:'新建对话',exact:true}).click()
    await chatSwitch(page).click()
  }
  await fresh()
  await send('第一条消息')
  await answer.locator('strong').filter({hasText:'收到'}).waitFor()
  assert.deepEqual(await page.evaluate(()=>host.requests[0]),{
    provider:'deepseek',model:'local',reasoningEffort:'high',thinking:true,
    messages:[{role:'user',content:'第一条消息'}],
  })
  const first=page.locator('.dc-sidebar-rows button').filter({hasText:'第一条消息'})
  await first.waitFor()
  await page.locator('#workspace').click()
  await mode('conversation')
  assert.equal(await iframe.isVisible(),false)
  await page.evaluate(()=>host.release())
  await answer.filter({hasText:'已完成'}).waitFor({state:'attached'})
  await first.click()
  await mode('dsh-chat')
  await answer.filter({hasText:'收到 1，已完成'}).waitFor()
  await editor.fill('第一条的后续问题')
  await fresh()
  await answer.waitFor({state:'detached'})
  await send('第二条消息')
  await answer.filter({hasText:'收到 2，已完成'}).waitFor()
  await first.click()
  await answer.filter({hasText:'收到 1，已完成'}).waitFor()
  assert.equal(await editor.inputValue(),'第一条的后续问题')
  assert.equal(await first.getAttribute('aria-current'),'page')
  await send('继续回答')
  await answer.last().filter({hasText:'收到 3'}).waitFor()
  await frame.getByRole('button',{name:'停止生成',exact:true}).click()
  await page.waitForFunction(()=>host.aborts===1)
  assert.deepEqual(await page.evaluate(()=>host.requests[2].messages),[
    {role:'user',content:'第一条消息'},
    {role:'assistant',content:'**收到** 1，已完成'},
    {role:'user',content:'继续回答'},
  ])
  await intact()
})

test('older Chromium fallback parks a single positioned frame',async t=>{
  const {page,iframe,editor,mode,intact}=await setup(t,true)
  await chatSwitch(page).click()
  await editor.fill('草稿')
  await page.locator('#workspace').click()
  await mode('conversation')
  assert.equal(await iframe.isVisible(),false)
  await chatSwitch(page).click()
  assert.equal(await editor.inputValue(),'草稿')
  await intact()
})

test('shipped client uses styled menus, no skill picker and incremental thinking before text',async t=>{
  const {page,frame,answer,send}=await setup(t)
  await chatSwitch(page).click()
  assert.equal(await frame.locator('select').count(),0)
  assert.equal(await frame.getByRole('button',{name:/技能|skill/i}).count(),0)
  for (const name of ['模型','思考强度']) {
    await frame.getByRole('button',{name,exact:true}).click()
    const list=frame.getByRole('listbox')
    await list.waitFor()
    const style=await list.evaluate(e=>{
      const s=getComputedStyle(e)
      return [s.borderRadius,s.boxShadow,s.backgroundColor]
    })
    assert.equal(style[0],'12px')
    assert.notEqual(style[1],'none')
    assert.notEqual(style[2],'rgba(0, 0, 0, 0)')
    if (process.env.DSH_SHOTS && name==='思考强度')
      await page.screenshot({path:process.env.DSH_SHOTS+'/menu.png'})
    await page.keyboard.press('Escape')
    await list.waitFor({state:'detached'})
  }
  await send('流式验证')
  await frame.getByText('已读入第一批').first().waitFor()
  await page.evaluate(()=>host.next())
  await frame.getByText('已读入第一批，正在处理第二批').first().waitFor()
  assert.equal(await answer.count(),0)
  if (process.env.DSH_SHOTS) await page.screenshot({path:process.env.DSH_SHOTS+'/thinking.png'})
  await page.evaluate(()=>host.more())
  await answer.filter({hasText:'收到 1'}).waitFor()
  await page.evaluate(()=>host.release())
  await answer.filter({hasText:'已完成'}).waitFor()
  await page.getByLabel('管理对话：流式验证').click()
  await page.getByText('重命名',{exact:true}).click()
  const rename=page.getByLabel('重命名 Chat 对话')
  await rename.fill('已改名')
  await rename.press('Enter')
  await frame.getByText('已改名',{exact:true}).waitFor()
  await page.getByLabel('管理对话：已改名').click()
  await page.getByText('删除',{exact:true}).click()
  await page.getByText('确认删除',{exact:true}).click()
  await answer.waitFor({state:'detached'})
  assert.equal(await page.locator('.dc-sidebar-row').count(),0)
  assert.equal(await page.locator('#workspace').count(),1)
})

test('mixed workspace rows, independent drafts, persistent moves, collapse and native navigation',async t=>{
  const {page,frame,send,editor,answer,mode}=await setup(t)
  const a=page.locator('[data-project=a]'), b=page.locator('[data-project=b]')
  const bHeader=b.locator('[data-row-key="workspace:b"]')
  const row=(project,name)=>project.locator('.dc-open').filter({hasText:name})
  await chatSwitch(page).click()
  await editor.fill('前端尚未发送')
  await a.getByRole('button',{name:'在 文档项目 新建对话'}).click()
  await chatSwitch(page).click()
  await page.waitForFunction(()=>document.querySelector('iframe').contentDocument.querySelector('textarea').value==='')
  await editor.fill('文档尚未发送')
  await b.getByRole('button',{name:'在 前端项目 新建对话'}).click()
  await chatSwitch(page).click()
  await page.waitForFunction(()=>document.querySelector('iframe').contentDocument.querySelector('textarea').value==='前端尚未发送')
  await send('排查表格渲染')
  await answer.filter({hasText:'收到 1'}).waitFor()
  await page.evaluate(()=>host.release())
  await answer.filter({hasText:'已完成'}).waitFor()
  await row(b,'排查表格渲染').waitFor()
  assert.deepEqual(await b.locator('[data-row-key^="session:"],.dc-open').allTextContents(),
    ['置顶 · 发布计划','排查表格渲染','组件库升级'])
  assert.equal(await a.locator('.dc-open').count(),0)
  assert.equal(await page.locator('.dc-sidebar-head').count(),0)
  await bHeader.click()
  await row(b,'排查表格渲染').waitFor({state:'detached'})
  await bHeader.click()
  await row(b,'排查表格渲染').waitFor()
  await a.getByRole('button',{name:'在 文档项目 新建对话'}).click()
  await chatSwitch(page).click()
  await answer.waitFor({state:'detached'})
  assert.equal(await editor.inputValue(),'文档尚未发送')
  await send('梳理需求文档')
  await answer.filter({hasText:'已完成'}).waitFor()
  await row(a,'梳理需求文档').waitFor()
  assert.equal(await page.locator('.dc-open').count(),2)
  assert.equal(await page.evaluate(()=>host.requests.some(m=>'workspaceId' in m)),false)
  if(process.env.DSH_SHOTS) await page.screenshot({path:process.env.DSH_SHOTS+'/workspaces.png'})
  await b.locator('[data-row-key="session:b1"]').click()
  await mode('conversation')
  await row(b,'排查表格渲染').click()
  await answer.filter({hasText:'收到 1'}).waitFor()
  await b.getByLabel('管理对话：排查表格渲染').click()
  await b.getByText('移动到',{exact:true}).click()
  await b.getByRole('button',{name:'文档项目',exact:true}).click()
  await row(a,'排查表格渲染').waitFor()
  assert.equal(await b.locator('.dc-open').count(),0)
  await page.waitForFunction(async()=>{
    const db=await new Promise(resolve=>{const r=indexedDB.open('dsh-chat-demo');r.onsuccess=()=>resolve(r.result)})
    const all=await new Promise(resolve=>{const r=db.transaction('sessionSummaries').objectStore('sessionSummaries').getAll();r.onsuccess=()=>resolve(r.result)})
    db.close()
    return all.length===2&&all.every(s=>s.workspaceId==='a')
  })
  await page.evaluate(()=>host.dispose())
  assert.equal(await page.locator('[data-dc-mount]').count(),0)
  await page.evaluate(desktop,{fallback:false})
  await row(a,'排查表格渲染').waitFor()
  assert.equal(await a.locator('.dc-open').count(),2)
  await row(a,'排查表格渲染').click()
  await answer.filter({hasText:'收到 1'}).waitFor()
  assert.equal(await page.evaluate(()=>host.requests.length),0)
})

test('unbound P5 and missing-workspace entries stay recoverable, move into native groups and follow view changes',async t=>{
  const {page}=await setup(t)
  await page.waitForFunction(async()=> (await indexedDB.databases()).some(d=>d.name==='dsh-chat-demo'))
  await page.evaluate(async()=>{
    const db=await new Promise(resolve=>{const req=indexedDB.open('dsh-chat-demo');req.onsuccess=()=>resolve(req.result)})
    const tx=db.transaction(['sessions','sessionSummaries'],'readwrite')
    for(const row of [{id:'legacy',title:'旧记录'},{id:'gone',title:'失去归属',workspaceId:'removed'}]){
      const summary={...row,createdAt:100,updatedAt:100}
      tx.objectStore('sessions').put({...summary,messages:[],rootMessageId:null})
      tx.objectStore('sessionSummaries').put({...summary,fileIds:[]})
    }
    await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=reject})
    db.close()
    host.dispose()
  })
  await page.evaluate(desktop,{fallback:false})
  const loose=page.locator('.dc-unassigned')
  await loose.waitFor()
  assert.equal(await page.locator('[data-project] .dc-open').count(),0)
  assert.equal(await page.locator('.dc-open').count(),2)
  await page.getByLabel('管理对话：旧记录').click()
  await page.getByText('移动到',{exact:true}).click()
  await page.getByRole('button',{name:'前端项目',exact:true}).click()
  const b=page.locator('[data-project=b] .dc-open')
  await b.waitFor()
  assert.equal(await b.innerText(),'旧记录')
  await page.evaluate(()=>host.view({groupBy:'flat'}))
  await page.locator('[data-project]').first().waitFor({state:'detached'})
  await page.waitForFunction(()=>document.querySelectorAll('[role=tree] .dc-open').length===2)
  await page.evaluate(()=>host.view({archivedFilter:'only'}))
  await page.locator('.dc-open').first().waitFor({state:'detached'})
  await page.evaluate(()=>host.view({groupBy:'workspace',archivedFilter:'default'}))
  await b.waitFor()
  await loose.waitFor()
  assert.equal(await page.locator('.dc-open').count(),2)
  assert.equal(await page.evaluate(()=>host.requests.length),0)
})

test('only native creation and the mode switch remain on desktop and narrow screens',async t=>{
  const {page,frame,mode,editor,send,answer}=await setup(t)
  const native=page.getByRole('button',{name:'新建对话',exact:true})
  const group=page.getByRole('radiogroup',{name:'对话模式'})
  const noExtra=async()=>{
    assert.equal(await page.locator('[data-slot="sidebar.footer.action"] button,.dc-new,.dc-workspace-add').count(),0)
    assert.equal(await page.getByRole('button',{name:/新建 Chat/}).count(),0)
    assert.equal(await page.locator('.native-create').count(),2)
    assert.equal(await native.count(),1)
  }
  await native.click()
  await noExtra()
  assert.deepEqual(await group.getByRole('radio').allTextContents(),['Chat','Work'])
  await chatSwitch(page).click()
  await mode('dsh-chat')
  await editor.waitFor()
  assert.equal(await chatSwitch(page).getAttribute('aria-checked'),'true')
  await noExtra()
  if(process.env.DSH_SHOTS) await page.screenshot({path:process.env.DSH_SHOTS+'/switch.png'})
  await page.setViewportSize({width:630,height:780})
  await send('窄屏对话')
  await answer.filter({hasText:'收到 1'}).waitFor()
  await page.evaluate(()=>host.release())
  await answer.filter({hasText:'已完成'}).waitFor()
  await frame.getByRole('button',{name:'打开边栏'}).waitFor()
  assert.equal(await frame.getByRole('button',{name:/开启新对话|新建对话|新建 Chat/}).count(),0)
  await page.locator('[data-project=b] .dc-open').filter({hasText:'窄屏对话'}).waitFor()
  await noExtra()
  await native.click()
  await mode('conversation')
  assert.equal(await group.getByRole('radio',{name:'Work'}).getAttribute('aria-checked'),'true')
})

test('release only the native blank on first send and on reopening the currently selected Chat',async t=>{
  const {page,mode,editor,send,intact}=await setup(t,false,true)
  const create=page.getByRole('button',{name:'在 前端项目 新建对话'})
  const blank=page.locator('[data-row-key="session:draft"]')
  const saved=page.locator('[data-row-key="session:a1"]')
  await create.click()
  await blank.waitFor()
  await chatSwitch(page).click()
  await editor.fill('未发送')
  assert.equal(await blank.isVisible(),true)
  assert.equal(await page.evaluate(()=>host.clears),0)
  await send('第一条')
  await page.waitForFunction(()=>!!host.release)
  // Streaming is still suspended. Assert removal from the tree, not a CSS mask.
  assert.equal(await blank.count(),0)
  assert.equal(await page.evaluate(()=>host.clears),1)
  await mode('dsh-chat')
  await page.evaluate(()=>host.release())
  await create.click()
  await blank.waitFor()
  await page.locator('[data-project=b] .dc-open').click()
  await mode('dsh-chat')
  assert.equal(await blank.count(),0)
  assert.equal(await page.evaluate(()=>host.clears),2)
  assert.equal(await saved.isVisible(),true)
  assert.equal(await saved.textContent(),'新会话')
  await page.getByRole('button',{name:'在 文档项目 新建对话'}).click()
  await page.locator('.dc-open').click()
  await mode('dsh-chat')
  assert.equal(await page.evaluate(()=>host.clears),2)
  assert.equal(await saved.isVisible(),true)
  await intact()
})

test('legacy host without clearMain hides only the current blank while viewing a Chat',async t=>{
  const {page,mode,editor,send}=await setup(t,false,'legacy')
  const blank=page.locator('[data-row-key="session:draft"]')
  await page.getByRole('button',{name:'在 前端项目 新建对话'}).click()
  await chatSwitch(page).click()
  await editor.waitFor()
  assert.equal(await blank.isVisible(),true)
  await send('兼容')
  await page.waitForFunction(()=>!!host.release)
  await blank.waitFor({state:'hidden'})
  assert.equal(await blank.count(),1)
  assert.equal(await page.locator('[data-row-key="session:a1"]').isVisible(),true)
  await page.evaluate(()=>host.release())
  await page.locator('#native-new').click()
  await mode('conversation')
  await blank.waitFor()
  await page.locator('.dc-open').click()
  await mode('dsh-chat')
  await blank.waitFor({state:'hidden'})
})


test('same surface + sliding switch, typed titles and aligned cards in both directions',async t=>{
  const {page,editor,intact}=await setup(t,false,false,true)
  // Record the real animation start/end ordering in BOTH documents.
  await page.evaluate(()=>{
    window.events=[]
    window.originalOutline=document.querySelector('[data-dc-outline]')
    window.originalGroup=document.querySelector('.dc-group')
    window.faces=[...document.querySelectorAll('[data-dc-move]')]
    window.originalSurface=document.querySelector('[data-dc-surface]')
    for (const win of [window,document.querySelector('iframe').contentWindow]) {
      const animate=win.Element.prototype.animate
      win.Element.prototype.animate=function(...args) {
        const a=animate.apply(this,args)
        const [first,last]=a.effect.getKeyframes()
        if (this.hasAttribute('data-dc-shell')) {
          const aligned=['width','left'].every(k=>!(k in first) && !(k in last)) && this===originalOutline
          events.push(!this.childElementCount && aligned?'box':'invalid')
          a.finished.then(()=>events.push('arrived'))
        } else if (this.dataset.dcMove) {
          if (first.transform && last.transform && !first.opacity && !last.opacity)
            events.push('move:'+this.dataset.dcMove)
        } else if (this.matches('.dc-thumb')) {
          if(first.transform!==last.transform && a.effect.getKeyframes().length===3) events.push('slide')
        } else if(first.clipPath && this.matches('h2,[data-dc-title]')) {
          const frames=a.effect.getKeyframes()
          if (frames.length!==Array.from(this.textContent).length+1) events.push('bad-title')
          const phase=first.clipPath.includes('100%')?'in':'out'
          events.push(phase+':title')
          a.finished.then(()=>events.push(phase+'-done'))
        } else if (first.opacity && last.opacity) {
          const role=this.matches('textarea') || this.querySelector('textarea')?'editor':
            this.matches('button') || this.querySelector('button')?'control':null
          if(role){
            const phase=last.opacity==='0'?'out':'in'
            events.push(phase+':'+role)
            a.finished.then(()=>events.push(phase+'-done'))
          }
        }
        return a
      }
    }
  })
  await page.getByPlaceholder('标准输入').fill('Work 草稿')
  for (const name of ['Chat','Work']) {
    await page.getByRole('radio',{name}).click()
    await page.getByRole('radio',{name,checked:true}).waitFor()
    await page.waitForFunction(()=>!document.querySelector('[data-dc-motion],[data-dc-shell]'))
    const events=await page.evaluate(()=>window.events.splice(0))
    assert.ok(await page.evaluate(()=>originalOutline && originalOutline===document.querySelector('[data-dc-outline]') &&
      originalGroup===document.querySelector('.dc-group') &&
      originalSurface===document.querySelector('[data-dc-surface]')))
    assert.equal(events.filter(e=>e==='slide').length,1)
    assert.ok(!events.includes('bad-title'))
    assert.ok(events.indexOf('box')>events.lastIndexOf('out-done') && events.includes('arrived'),JSON.stringify(events))
    assert.equal(events.includes('out:editor')||events.includes('in:editor'),false)
    assert.deepEqual(events.filter(e=>e.startsWith('move:')).sort(),['move:send','move:text','move:voice'])
    assert.ok(await page.evaluate(()=>faces.length===2 && faces.every(el=>el.isConnected && getComputedStyle(el).transform==='none')))
    for(const part of ['title','control']) {
      assert.ok(events.includes('out:'+part))
      assert.ok(events.indexOf('in:'+part)>events.indexOf('arrived'))
    }
    if(name==='Chat') {
      assert.equal(await editor.inputValue(),'Work 草稿')
      await editor.fill('草稿保留')
    } else assert.equal(await page.getByPlaceholder('标准输入').inputValue(),'草稿保留')
  }
  await page.emulateMedia({reducedMotion:'reduce'})
  await chatSwitch(page).click()
  await editor.waitFor()
  assert.equal(await editor.inputValue(),'草稿保留')
  assert.deepEqual(await page.evaluate(()=>events),[])
  await intact()
})

test('interrupting a narrow-screen morph restores the panel and removes the empty shell',async t=>{
  const {page,editor,mode,intact}=await setup(t,false,false,true)
  await page.setViewportSize({width:640,height:730})
  await chatSwitch(page).click()
  await page.locator('[data-dc-shell]').waitFor()
  await page.evaluate(()=>document.getElementById('native-new').click())
  await mode('conversation')
  await page.waitForFunction(()=>!document.querySelector('[data-dc-motion],[data-dc-shell]'))
  await chatSwitch(page).click()
  await editor.waitFor()
  await page.waitForFunction(()=>!document.querySelector('[data-dc-motion],[data-dc-shell]'))
  assert.equal(await page.locator('iframe').evaluate(el=>getComputedStyle(el).opacity),'1')
  await intact()
})

test('attachment cards round-trip without adding a Work picker, flattening the draft or sending',async t=>{
  const {page,frame,editor}=await setup(t,false,false,true)
  const native=page.getByPlaceholder('标准输入')
  const settle=()=>page.waitForFunction(()=>!document.querySelector('[data-dc-motion]'))
  await native.fill('测试附件')
  await chatSwitch(page).click()
  await editor.waitFor()
  await settle()
  const png=await page.evaluate(()=>document.createElement('canvas').toDataURL().split(',')[1])
  await frame.locator('input[type=file]').setInputFiles([
    {name:'note.txt',mimeType:'text/plain',buffer:Buffer.from('第一份')},
    {name:'sample.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')}
  ])
  await frame.locator('[data-dc-file] img').waitFor()
  assert.equal(await frame.getByRole('button',{name:'发送'}).isDisabled(),false)
  await page.getByRole('radio',{name:'Work'}).click()
  await native.waitFor()
  await settle()
  assert.equal(await native.inputValue(),'测试附件')
  assert.equal(await page.locator('[data-dc-work-tool=attach]').count(),0)
  assert.equal(await page.locator('[data-dc-file]').count(),2)
  assert.equal(await page.locator('[data-dc-file] img').count(),1)
  await page.getByRole('button',{name:'移除附件：sample.png',exact:true}).click()
  await chatSwitch(page).click()
  await editor.waitFor()
  await settle()
  assert.equal(await frame.locator('[data-dc-file]').count(),1)
  assert.equal(await editor.inputValue(),'测试附件')
  assert.equal(await page.evaluate(()=>host.requests.length),0)
  await frame.getByRole('button',{name:'发送'}).click()
  await page.waitForFunction(()=>!!host.release)
  const req=await page.evaluate(()=>host.requests[0])
  assert.ok(req.messages[0].content.startsWith('测试附件\n\n[note.txt](attach://'+req.scope.locations[0]))
  assert.ok(!JSON.stringify(req).includes('第一份'))
  await page.evaluate(()=>host.release())
})

test('three consecutive same-name photo pastes survive instant Work switch, removal and Chat submit',async t=>{
  const {page,editor,frame}=await setup(t,false,false,true)
  await page.emulateMedia({reducedMotion:'reduce'})
  await chatSwitch(page).click()
  await editor.waitFor()
  const encoded=await editor.evaluate(el=>{
    const urls=[]
    for(const color of ['blue','gold','red']){
      const c=document.createElement('canvas')
      const g=c.getContext('2d')
      g.fillStyle=color;g.fillRect(0,0,300,150)
      const data=c.toDataURL().split(',')[1]
      urls.push(data)
      const clip=new DataTransfer()
      clip.items.add(new File([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],'image.png',{type:'image/png',lastModified:1}))
      el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:clip}))
    }
    parent.document.querySelector('.dc-group button:last-child').click()
    return urls
  })
  await page.getByPlaceholder('标准输入').waitFor()
  const photos=page.locator('[data-dc-photo]')
  await photos.nth(2).waitFor()
  assert.deepEqual(await photos.evaluateAll(nodes=>nodes.map(n=>[n.offsetWidth,n.offsetHeight])),[[64,64],[64,64],[64,64]])
  await photos.nth(1).hover()
  await photos.nth(1).locator('[data-dc-remove]').click()
  await chatSwitch(page).click()
  await editor.waitFor()
  assert.equal(await frame.locator('[data-dc-photo]').count(),2)
  await frame.getByRole('button',{name:'发送',exact:true}).click()
  await page.waitForFunction(()=>!!host.release)
  assert.deepEqual(await page.evaluate(()=>host.pool.filter(q=>q.op==='put').map(q=>q.data)),[encoded[0],encoded[2]])
  const req=await page.evaluate(()=>host.requests[0])
  assert.equal(req.scope.locations.length,2)
  assert.ok(!req.messages[0].images&&req.scope.locations.every(loc=>req.messages[0].content.includes('attach://'+loc)))
  await page.evaluate(()=>host.release())
})

test('P16 | temporary @, no pre-send copy, persistent re-selection, Work provider',async t=>{
 const {page,frame,editor}=await setup(t,false,false,true)
 await page.emulateMedia({reducedMotion:'reduce'})
 await chatSwitch(page).click()
 await editor.waitFor()
 await frame.locator('input[type=file]').setInputFiles({name:'预算 1.txt',mimeType:'text/plain',buffer:Buffer.from('第一版')})
 await frame.locator('[data-dc-file]').waitFor()
 await editor.fill('查看 @预算')
 const candidate=frame.getByRole('option').filter({hasText:'预算 1.txt'})
 await candidate.waitFor()
 assert.equal(await page.evaluate(()=>host.pool.filter(q=>q.op==='put').length),0)
 if(process.env.DSH_SHOTS)await page.screenshot({path:process.env.DSH_SHOTS+'/P16-menu.png'})
 await editor.press('Enter')
 assert.equal(await editor.inputValue(),'查看 预算 1.txt ')
 assert.equal(await frame.locator('[data-dc-editor] [data-dc-ref=attach]').innerText(),'预算 1.txt')
 await editor.pressSequentially('!')
 await frame.getByRole('button',{name:'发送'}).click()
 await page.waitForFunction(()=>host.release&&host.doc)
 await frame.locator('[data-dc-ref=attach]').waitFor()
 const {doc,text,ops}=await page.evaluate(()=>({doc:host.doc,text:host.requests[0].messages[0].content,ops:host.pool.map(q=>q.op)}))
 assert.ok(text.includes('attach://'+doc.location),text+' '+doc.id)
 assert.ok(!text.includes('第一版'))
 assert.equal(text.split('attach://').length,2)
 assert.ok(!text.includes('memory%3A')&&!text.includes('attach://workspace/')&&!text.includes('attach://draft/'))
 assert.deepEqual(ops,['list','put'])
 await page.evaluate(()=>host.release())
 await page.waitForTimeout(200)
 await editor.fill('@预算')
 await candidate.filter({hasText:'工作区'}).click()
 await frame.locator('[data-dc-file]').waitFor()
 assert.equal(await editor.inputValue(),'预算 1.txt ')
 const work=await page.evaluate(async()=>{
   const session={sessionId:'b1'}
   const [candidate]=await host.provider.candidates(session,{query:'预算'})
   const {insert}=host.provider.onPick({session,candidate})
   return [candidate.section,insert.clipboardText,await host.provider.codec.serialize(insert.ref)]
 })
 assert.deepEqual(work,['附件','[预算 1.txt](attach://'+doc.location+' "预算 1.txt")','@".dsh/attachments/v1/'+doc.location+'"'])
})

test('P16 | Work real File capture, third-party chips and skill round trip, archive only on accepted send',async t=>{
 const {page,frame,editor}=await setup(t,false,false,'references')
 await page.emulateMedia({reducedMotion:'reduce'})
 await page.locator('input[type=file]').setInputFiles({name:'计划.txt',mimeType:'text/plain',buffer:Buffer.from('计划内容')})
 await page.evaluate(()=>{
   const rows=[]
   let draft='/explain '
   for(const [source,ref,label,appearance] of [['reference','@计划.txt','计划.txt','file'],['issue','bug:7','问题七']]){
     rows.push({source,ref,label,appearance,clipboardText:ref,offset:draft.length,length:ref.length})
     draft+=ref+' '
   }
   host.input.update({draft,occurrences:rows})
 })
 await page.locator('[data-dc-document]').waitFor()
 await chatSwitch(page).click()
 await frame.locator('[data-dc-document]').waitFor()
 assert.equal(await editor.inputValue(),'/explain 计划.txt 问题七 ')
 await editor.press('End')
 await editor.pressSequentially('OK')
 await page.getByRole('radio',{name:'Work'}).click()
 await page.getByPlaceholder('标准输入').waitFor()
 const state=await page.evaluate(()=>host.input.state.getSnapshot())
 assert.equal(state.draft,'/explain @计划.txt bug:7 OK')
 assert.deepEqual(state.occurrences.map(o=>o.source),['reference','issue'])
 await page.evaluate(()=>{
   host.input.update({phase:'sending'})
   host.input.update({phase:'plain'})
 })
 assert.equal(await page.evaluate(()=>host.pool.length),0)
 await page.evaluate(()=>{
   host.input.update({phase:'sending'})
   host.input.update({phase:'plain',draft:'',occurrences:[]})
 })
 await page.waitForFunction(()=>!!host.doc)
 assert.equal(await page.evaluate(()=>host.pool[0].workspace),'b')
})

test('P18 | Chat normalizes legacy Markdown on paste and copies the readable form, without opening a file',async t=>{
 const {page,editor,frame}=await setup(t,false,false,true)
 await page.emulateMedia({reducedMotion:'reduce'})
 await chatSwitch(page).click()
 await editor.fill('前文 后文')
 const name='实习报告本A（电子-电工） .pdf'
 const link='['+name+'](attach:///G:/Downloads/'+encodeURIComponent(name)+' "PDF")'
 await editor.evaluate((el,link)=>{
  el.setSelectionRange(3,3)
  const clipboardData=new DataTransfer()
  clipboardData.setData('text/plain',link)
  el.dispatchEvent(new ClipboardEvent('paste',{clipboardData,bubbles:true,cancelable:true}))
 },link)
 await frame.locator('[data-dc-ref=attach]').waitFor()
 assert.equal(await editor.inputValue(),'前文 '+name+'后文')
 const copied=await editor.evaluate(el=>{
   el.select()
   const clipboardData=new DataTransfer()
   el.dispatchEvent(new ClipboardEvent('copy',{clipboardData,bubbles:true,cancelable:true}))
   return [clipboardData.getData('text/markdown'),clipboardData.getData('text/plain')]
 })
 assert.equal(copied[0],'前文 ['+name+'](<attach:///G:/Downloads/'+name+'> "PDF")后文')
 assert.equal(copied[0],copied[1])
 assert.equal(await frame.locator('[data-dc-document]').count(),0)
 assert.deepEqual(await page.evaluate(()=>[host.requests.length,host.pool.length]),[0,0])
})

test('P19 | shared ink and mixed cards, editor composition fallback, text edits preserve preview',async t=>{
  const {page,frame,editor}=await setup(t,false,false,true)
  await page.emulateMedia({reducedMotion:'reduce'})
  const native=page.getByPlaceholder('标准输入')
  const text='中文ABC 123，全角。'
  await native.fill(text)
  const workInk=page.locator('[data-composer-card] [data-dc-ink]')
  assert.equal(await workInk.textContent(),text+'\n')
  await native.dispatchEvent('compositionstart')
  assert.equal(await workInk.isHidden(),true)
  await native.dispatchEvent('compositionend')
  assert.equal(await workInk.isVisible(),true)
  await chatSwitch(page).click()
  await editor.waitFor()
  const png=await page.evaluate(()=>document.createElement('canvas').toDataURL().split(',')[1])
  const photo={name:'同名.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')}
  await frame.locator('input[type=file]').setInputFiles([photo,{name:'中间.txt',mimeType:'text/plain',buffer:Buffer.from('test')},photo])
  const order=surface=>surface.locator('[data-dc-files] [data-dc-file]').evaluateAll(items=>items.map(n=>n.querySelector('img')?.alt??n.title.split(' · ')[0]))
  const images=frame.locator('[data-dc-file] img')
  await images.nth(1).waitFor()
  const src=await images.first().getAttribute('src')
  await editor.fill(text+'修改')
  assert.equal(await images.first().getAttribute('src'),src)
  const ink=await frame.locator('[data-dc-ink]').textContent()
  assert.equal(ink,text+'修改\n')
  const expected=['同名.png','中间.txt','同名.png']
  assert.deepEqual(await order(frame),expected)
  await page.getByRole('radio',{name:'Work'}).click()
  await native.waitFor()
  await workInk.waitFor()
  assert.equal(await workInk.textContent(),ink)
  assert.deepEqual(await order(page),expected)
  assert.equal(await page.evaluate(()=>host.requests.length),0)
})

test('P21 | bidirectional atomic Markdown selection, copy, deletion and native preview',async t=>{
  const {page,frame,editor}=await setup(t,false,false,'references')
  await page.emulateMedia({reducedMotion:'reduce'})
  await chatSwitch(page).click()
  await editor.waitFor()
  const md='[测试abc](file://workspace/doc.txt "文件")'
  await editor.evaluate((el,md)=>{
    const data=new DataTransfer()
    data.setData('text/markdown','左'+md+'右')
    el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}))
  },md)
  const chip=frame.locator('[data-dc-ink] [data-dc-ref]')
  await chip.waitFor()
  await editor.evaluate(el=>el.setSelectionRange(2,4,'backward'))
  await frame.locator('[data-dc-ref][data-dc-selected]').waitFor()
  const range=()=>editor.evaluate(el=>[el.selectionStart,el.selectionEnd,el.selectionDirection])
  assert.deepEqual(await range(),[1,6,'backward'])
  assert.equal(await editor.evaluate(el=>{
    const clipboardData=new DataTransfer()
    el.dispatchEvent(new ClipboardEvent('copy',{clipboardData,bubbles:true,cancelable:true}))
    return clipboardData.getData('text/markdown')
  }),md)
  await editor.press('ArrowLeft')
  await editor.press('Shift+ArrowRight')
  assert.deepEqual((await range()).slice(0,2),[1,6])
  await editor.press('ArrowRight')
  await editor.press('Backspace')
  assert.equal(await editor.inputValue(),'左右')
  assert.equal(await chip.count(),0)
  assert.deepEqual(await page.evaluate(()=>[host.pool.length,host.requests.length]),[0,0])
})

async function withPath(t){
 const app=await setup(t,false,false,'references')
 const {page}=app
 await page.emulateMedia({reducedMotion:'reduce'})
 await page.locator('input[type=file]').setInputFiles({name:'计划.txt',mimeType:'text/plain',buffer:Buffer.from('NEVER_INLINE')})
 await page.evaluate(()=>{
   const ref='@计划.txt'
   host.input.update({draft:ref,occurrences:[{source:'reference',appearance:'file',label:'计划.txt',
     ref,clipboardText:ref,offset:0,length:ref.length}]})
 })
 await page.locator('[data-dc-document]').waitFor()
 return app
}

test('P22 | deleting the last Work mention keeps its file until explicit removal or acceptance',async t=>{
 const {page}=await withPath(t)
 const card=page.locator('[data-dc-document]')
 const sent=await page.evaluate(async()=>{
   const send=(sessionId)=>host.conversation.sendSession({sessionId},'仅文字',[],'queue',new AbortController().signal,()=>{})
   const unchanged=send('b1')
   host.input.update({phase:'sending'})
   const first=await unchanged
   host.input.update({phase:'plain',draft:'仅文字',occurrences:[]})
   const detached=send('b1')
   host.input.update({phase:'sending'})
   const other=await send('a1')
   const second=await detached
   host.input.update({phase:'plain'})
   return [first,second,other,host.input.state.getSnapshot().draft,host.pool.length]
 })
 assert.deepEqual(sent,['仅文字','仅文字\n\n@计划.txt','仅文字','仅文字',0])
 assert.equal(await card.count(),1)
 await page.evaluate(()=>{
   host.input.update({phase:'sending'})
   host.input.update({phase:'plain',draft:''})
 })
 await page.waitForFunction(()=>!!host.doc)
 assert.equal(await card.count(),0)
 assert.equal(await page.evaluate(()=>host.pool.filter(q=>q.op==='put').length),1)
})

test('P22 | Backspace in Chat removes only the chip; Work round trip and address-only send',async t=>{
 const {page,frame,editor}=await withPath(t)
 await chatSwitch(page).click()
 await editor.waitFor()
 assert.equal(await editor.inputValue(),'计划.txt')
 await editor.press('End')
 await editor.press('Backspace')
 assert.equal(await editor.inputValue(),'')
 assert.equal(await frame.locator('[data-dc-document]').count(),1)
 await page.getByRole('radio',{name:'Work'}).click()
 await page.getByPlaceholder('标准输入').waitFor()
 assert.equal(await page.evaluate(()=>host.input.state.getSnapshot().draft),'')
 assert.equal(await page.locator('[data-dc-document]').count(),1)
 await chatSwitch(page).click()
 await editor.waitFor()
 assert.equal(await editor.inputValue(),'')
 assert.equal(await frame.locator('[data-dc-document]').count(),1)
 await editor.fill('仅文本')
 await frame.getByRole('button',{name:'发送',exact:true}).click()
 await page.waitForFunction(()=>!!host.release)
 const req=await page.evaluate(()=>host.requests[0])
 assert.equal(req.scope.locations.length,1)
 const body=req.messages[0].content
 assert.ok(body.includes('仅文本') && body.includes('attach://'+req.scope.locations[0]))
 assert.equal(body.split('attach://').length,2)
 assert.ok(!body.includes('NEVER_INLINE'))
 await page.evaluate(()=>host.release())
})

test('P22 | pool attachment survives deleting all references; Chat × really removes it in Work',async t=>{
 const {page,frame,editor}=await setup(t,false,false,'references')
 await page.emulateMedia({reducedMotion:'reduce'})
 await page.evaluate(async()=>{
   const id='a'.repeat(64),session={sessionId:'b1'}
   host.doc={id,location:id+'/content.txt',name:'既存.txt',size:3,data:btoa('abc')}
   const [candidate]=await host.provider.candidates(session,{query:'既存'})
   const {insert}=host.provider.onPick({session,candidate})
   const ref=insert.ref
   host.input.update({draft:ref+' '+ref,occurrences:[0,ref.length+1].map(offset=>({...insert,offset,length:ref.length}))})
 })
 assert.equal(await page.locator('[data-dc-document]').count(),1)
 await page.evaluate(()=>host.input.update({draft:'',occurrences:[]}))
 assert.equal(await page.locator('[data-dc-document]').count(),1)
 await chatSwitch(page).click()
 await editor.waitFor()
 const doc=frame.locator('[data-dc-document]')
 await doc.waitFor()
 await doc.hover()
 await doc.locator('button').click()
 await doc.waitFor({state:'detached'})
 await page.getByRole('radio',{name:'Work'}).click()
 await page.getByPlaceholder('标准输入').waitFor()
 assert.equal(await page.locator('[data-dc-document]').count(),0)
 await chatSwitch(page).click()
 await editor.waitFor()
 assert.equal(await doc.count(),0)
 assert.deepEqual(await page.evaluate(()=>host.pool.map(item=>item.op)),['list','get'])
})

test('P22 | two distinct paths with one name: delete text, remove one card, then reselect the other',async t=>{
 const {page,frame,editor}=await withPath(t)
 await page.evaluate(()=>{window.__DSH_HOST_PATHS__.pathFor=()=> 'F:/project/sub/计划.txt'})
 await page.locator('input[type=file]').setInputFiles({name:'计划.txt',mimeType:'text/plain',buffer:Buffer.from('SECOND')})
 await page.evaluate(()=>{
   const ref='@sub/计划.txt'
   host.input.update({draft:ref,occurrences:[{source:'reference',appearance:'file',label:'计划.txt',
     ref,clipboardText:ref,offset:0,length:ref.length}]})
   host.input.update({draft:'',occurrences:[]})
 })
 const cards=page.locator('[data-dc-document]')
 assert.equal(await cards.count(),2)
 await cards.first().locator('button').click()
 assert.equal(await cards.count(),1)
 const options=await page.evaluate(()=>host.provider.candidates({sessionId:'b1'},{query:'计划'}))
 assert.equal(options.length,1)
 assert.ok(options[0].value.includes('/sub/计划.txt'))
 await chatSwitch(page).click()
 await editor.waitFor()
 assert.equal(await frame.locator('[data-dc-document]').count(),1)
 await frame.locator('[data-dc-document] button').click()
 await page.getByRole('radio',{name:'Work'}).click()
 await page.getByPlaceholder('标准输入').waitFor()
 assert.equal(await cards.count(),0)
})

async function menus(t){
  const app=await setup(t,false,false,'references',true)
  await app.page.emulateMedia({reducedMotion:'reduce'})
  await chatSwitch(app.page).click()
  await app.editor.waitFor()
  return {...app,menu:app.page.locator('[data-trigger-menu]')}
}

test('P23 | Work and Chat use the same installed @ menu, sources and order; plugin selection is isolated',async t=>{
  const {page,frame,editor,menu}=await menus(t)
  const expected=await page.evaluate(async()=>{
    const ctrl=host.live
    ctrl.track('@',1,{tier:'plain'},1)
    await new Promise(resolve=>{
      const ready=()=>ctrl.menu.getSnapshot().groups.every(g=>g.status==='ready')
      if(ready())return resolve()
      const off=ctrl.menu.subscribe(()=>{if(ready()){off();resolve()}})
    })
    const names=ctrl.menu.getSnapshot().groups.flatMap(g=>g.items.map(item=>item.label??item.name))
    ctrl.dismiss()
    return names
  })
  await editor.fill('@')
  await menu.getByRole('option').filter({hasText:'开发日志'}).waitFor()
  const rows=await menu.getByRole('option').allTextContents()
  assert.equal(rows.length,expected.length)
  assert.ok(expected.every((name,i)=>rows[i].includes(name)),JSON.stringify(rows))
  assert.equal(await frame.locator('[data-dc-references]').count(),0)
  const box=await menu.boundingBox()
  const card=await frame.locator('[data-dc-input]').boundingBox()
  assert.ok(box.width>400&&box.y+box.height<=card.y+2)
  await editor.fill('前文 @issue')
  await menu.getByRole('option').filter({hasText:'问题七'}).click()
  assert.equal(await editor.inputValue(),'前文 问题七 ')
  assert.match(await editor.getAttribute('title'),/plugin:\/\/tasks\/issue%3A7/)
  assert.deepEqual(await page.evaluate(()=>[host.picked,host.live.menu.getSnapshot().open,host.input.state.getSnapshot().draft,host.requests.length]),
    [['7','b1','pick'],false,'',0])
  await page.getByRole('radio',{name:'Work'}).click()
  await page.getByPlaceholder('标准输入').waitFor()
  assert.deepEqual(await page.evaluate(()=>host.input.state.getSnapshot().occurrences.map(o=>[o.source,o.ref])),[['tasks','issue:7']])
})

test('P23 | real Work directory Tab, crumb, quoted path, native session and keyboard selection',async t=>{
  const {page,editor,menu}=await menus(t)
  await editor.fill('@docs')
  await menu.getByRole('option').filter({hasText:'docs/'}).first().waitFor()
  await editor.press('Tab')
  await menu.locator('nav').waitFor()
  assert.equal(await editor.inputValue(),'@docs/')
  await menu.locator('nav button').first().click()
  await menu.getByRole('option').filter({hasText:'开发日志'}).waitFor()
  assert.equal(await editor.inputValue(),'@')
  await editor.fill('请读 @"docs/read m')
  await menu.getByRole('option').filter({hasText:'read me.md'}).waitFor()
  await page.waitForFunction(()=>host.calls.some(([_,q])=>q==='docs/read m'))
  await editor.press('Enter')
  assert.equal(await editor.inputValue(),'请读 read me.md ')
  assert.match(await editor.getAttribute('title'),/file:\/\/workspace\/docs\/read me.md/)
  await editor.fill('@')
  await menu.getByRole('option').filter({hasText:'开发日志'}).waitFor()
  // Work retains the highlight of the first source to resolve.
  for(let i=0;i<5;i++){
    await editor.press('ArrowDown')
    if((await menu.locator('[aria-selected=true]').innerText()).includes('开发日志'))break
  }
  await editor.press('Enter')
  assert.equal(await editor.inputValue(),'开发日志 ')
  assert.match(await editor.getAttribute('title'),/session:\/\/prev/)
  assert.equal(await page.evaluate(()=>host.requests.length),0)
})

test('P23 | cancellation, no stray submit on pending query, existing session released on Escape',async t=>{
  const {page,editor,menu}=await menus(t)
  await page.evaluate(()=>host.detachWork())
  await editor.fill('name@example.org')
  assert.equal(await menu.count(),0)
  await editor.fill('@late')
  await page.waitForFunction(()=>host.calls.some(([_,q])=>q==='late'))
  await editor.press('Enter')
  await editor.fill('@issue')
  await menu.getByRole('option').filter({hasText:'问题七'}).waitFor()
  await page.evaluate(()=>host.releaseSearch())
  await page.waitForFunction(()=>host.aborted)
  assert.equal(await menu.getByRole('option').count(),1)
  await editor.press('Escape')
  await menu.waitFor({state:'detached'})
  assert.deepEqual(await page.evaluate(()=>[host.retained,host.released,host.requests.length,host.standards.length]),
    [['b1','referenceCandidates'],true,0,0])
})

test('P23 | Work attachment group uses this Chat draft; picking a saved file and removing its reference keeps its card',async t=>{
  const {page,editor,menu,frame}=await menus(t)
  await frame.locator('input[type=file]').setInputFiles({name:'本地.txt',mimeType:'text/plain',buffer:Buffer.from('local')})
  await frame.locator('[data-dc-document]').waitFor()
  await page.evaluate(()=>{
    const id='b'.repeat(64)
    host.doc={name:'归档.txt',size:3,location:id+'/content.txt',data:btoa('abc'),id}
  })
  await editor.fill('@')
  await menu.getByRole('option').filter({hasText:'本地.txt'}).waitFor()
  await menu.getByRole('option').filter({hasText:'归档.txt'}).click()
  await frame.locator('[data-dc-document]').nth(1).waitFor()
  assert.equal(await editor.inputValue(),'归档.txt ')
  await editor.fill('')
  assert.equal(await frame.locator('[data-dc-document]').count(),2)
  assert.equal(await page.evaluate(()=>host.pool.some(q=>q.op==='put')),false)
})

test('P24 | one native session, same moving composer, Work width, stop, second turn, no Demo DB',async t=>{
  const app=await setup(t,false,false,'references','native')
  const {page,frame,editor}=app
  const result=await runNative(app)
  assert.deepEqual(result.native,[['b1','你好',[],'queue','dsh-chat']])
  assert.equal(result.demo,0)
  assert.equal(result.notice,'')
  assert.deepEqual(result.services,['remote.agentPresets','remote.session'])
  assert.equal(result.modelSession,'b1')
  assert.equal(result.log,'')
  assert.equal(result.nativeBodies,0)
  assert.equal(result.chatBodies,1)
  assert.equal(result.inFlow,true)
  assert.equal(result.visible,true)
  assert.equal(result.covered,false)
  assert.equal(result.icons,1)
  assert.equal(result.markdown,'分布式')
  assert.equal(await page.locator('[data-dc-chat-icon]').count(),1)
  assert.ok(result.same&&result.aligned&&result.moved,JSON.stringify(result))
  assert.equal(result.rows,1)
  assert.deepEqual(result.db,[])
  assert.equal(result.draft,'')
  await frame.locator('[data-dc-stop]').click()
  await editor.fill('第二问')
  await editor.press('Enter')
  await page.waitForFunction(()=>host.native.length===2)
  assert.deepEqual(await page.evaluate(()=>host.native[1]),['b1','第二问',[],'queue','dsh-chat'])
  await page.setViewportSize({width:980,height:700})
  await page.waitForFunction(()=>Math.abs(document.querySelector('[data-composer-card]').getBoundingClientRect().width-
    document.querySelector('iframe').contentDocument.querySelector('[data-dc-input]').getBoundingClientRect().width)<1)
  for(const name of ['轨迹','统计']){
    await page.getByRole('button',{name}).click()
    await page.locator('[data-dc-messages]').waitFor({state:'hidden'})
    await page.locator('[data-inspect]').click({trial:true})
    assert.equal(await page.locator('[data-inspect]').textContent(),name)
  }
  await page.getByRole('button',{name:'会话'}).click()
  await page.locator('[data-dc-messages]').waitFor()
  await frame.locator('[data-dc-stop]').click({trial:true})
  assert.equal(await page.locator('.dc-sidebar,[data-dc-workspace-row]').count(),0)
})
test('P26 | native deltas, settlement, restored history and native row icon',async t=>{
  const app=await setup(t,false,false,'references','native')
  const {page,frame}=app
  const result=await runNative(app,false,'什么是分布式存储')
  assert.ok(result.visible)
  await page.getByText('正在分析存储结构',{exact:false}).first().waitFor()
  const main=page.locator('.ds-assistant-message-main-content')
  await page.evaluate(()=>host.publish([host.question,
    host.chunk('reasoning-delta',0,'先分析存储结构'),
    host.chunk('text-delta',1,'**分布式**'),host.chunk('text-delta',1,'存储的概念')]))
  await page.getByText('存储的概念',{exact:false}).first().waitFor()
  await page.evaluate(()=>{
    host.publish([host.question,{type:'assistant/message',data:{turn:1,step:1,message:{
      content:[{type:'reasoning',text:'检查节点'},{type:'text',text:'**最终回复**'}]}}}])
    host.update({running:false})
  })
  await main.getByText('最终回复',{exact:true}).first().waitFor()
  assert.equal(await main.count(),1)
  await page.evaluate(()=>host.update({projectionValues:{agentPreset:'standard'}}))
  await page.locator('[data-dc-chat-icon]').waitFor({state:'detached'})
  await page.getByPlaceholder('标准输入').click({trial:true})
  await page.evaluate(()=>host.update({projectionValues:{agentPreset:'dsh-chat'}}))
  await main.waitFor()
  assert.equal(await main.innerText(),'最终回复')
  assert.equal(await page.locator('[data-dc-chat-icon]').count(),1)
  assert.deepEqual(await page.evaluate(()=>[host.native.length,host.requests.length]),[1,0])
})

test('P24 | rejection keeps the draft, restores preset, no duplicate row or fallback',async t=>{
  const app=await setup(t,false,false,'references','native')
  await app.page.emulateMedia({reducedMotion:'reduce'})
  const result=await runNative(app,true)
  assert.equal(result.draft,'你好')
  assert.deepEqual(result.db,[])
  assert.equal(result.demo,0)
  assert.equal(result.rows,1)
  assert.equal(await app.page.evaluate(()=>host.restored),'standard')
  await app.page.evaluate(()=>host.reject=false)
  await app.editor.press('Enter')
  await app.page.waitForFunction(()=>host.native.length===1)
})

test('P24 | selected files enter a native turn as addresses, reduced motion and re-open use the native record',async t=>{
 const {page,editor,frame}=await setup(t,false,false,'references','native')
 await page.emulateMedia({reducedMotion:'reduce'})
 await chatSwitch(page).click()
 await editor.waitFor()
 await frame.locator('input[type=file]').setInputFiles({name:'预算.txt',mimeType:'text/plain',buffer:Buffer.from('DO_NOT_INLINE')})
 await frame.locator('[data-dc-document]').waitFor()
 await editor.fill('看一下')
 await editor.press('Enter')
 await page.waitForFunction(()=>host.native.length===1)
 const data=await page.evaluate(()=>[host.granted,host.native,host.requests])
 assert.equal(data[0].locations.length,1)
 assert.ok(data[1][0][1].includes('attach://'+data[0].locations[0]))
 assert.equal(data[0].text,data[1][0][1])
 assert.ok(!JSON.stringify(data).includes('DO_NOT_INLINE'))
 assert.equal(data[2].length,0)
 await page.evaluate(()=>host.update({projectionValues:{agentPreset:'standard'},running:false}))
 await editor.waitFor({state:'hidden'})
 await page.getByPlaceholder('标准输入').waitFor()
 await page.evaluate(()=>host.update({projectionValues:{agentPreset:'dsh-chat'}}))
 await editor.waitFor()
 assert.equal(await editor.inputValue(),'')
 assert.equal(await page.locator('[data-native-log]').count(),0)
 assert.deepEqual(await page.evaluate(()=>host.standards),[])
})

test('P27 | native footer, edit, switch, topology, branch cut, continuation and re-open',async t=>{
  const app=await setup(t,false,false,'references','native')
  const {page,frame,editor}=app
  const result=await runNative(app,false,'第一问')
  assert.ok(result.edit&&result.stats&&result.tree)
  await page.locator('[data-composer-dock] button').click()
  assert.ok(await page.evaluate(()=>host.meter))
  const settle=async text=>{
    await page.evaluate(text=>host.settle(text),text)
    await page.getByText(text,{exact:true}).first().waitFor()
  }
  await settle('原始回答')
  const edit=page.locator('[data-dc-edit]')
  await edit.click()
  const input=page.locator('[data-dc-messages] textarea')
  await input.fill('改写第一问')
  await input.press('Enter')
  await page.waitForFunction(()=>host.native.length===2)
  await settle('修改后回答')
  const versions=page.locator('[data-message-version]')
  assert.equal(await versions.innerText(),'2 / 2')
  await versions.getByRole('button').first().click()
  await page.getByText('原始回答',{exact:true}).first().waitFor()
  assert.equal(await versions.innerText(),'1 / 2')
  await versions.getByRole('button').last().click()
  await page.getByText('修改后回答',{exact:true}).first().waitFor()
  const send=async(text,count,reply)=>{
    await editor.fill(text)
    await editor.press('Enter')
    await page.waitForFunction(n=>host.native.length===n,count)
    await settle(reply)
  }
  await send('第二问',3,'第二答')
  const tree=page.getByRole('button',{name:'分支',exact:true})
  await tree.click()
  await page.locator('[data-dc-tree]').waitFor()
  assert.equal(await page.locator('[data-dc-node]').count(),6)
  assert.equal(await page.locator('[data-on-path=yes]').count(),4)
  assert.equal(await page.locator('[data-dc-node][aria-current=step] span').innerText(),'第二答')
  await page.locator('[data-dc-node="a:2:1"]').click()
  await page.getByText('修改后回答',{exact:true}).first().waitFor()
  await page.getByText('第二答',{exact:true}).waitFor({state:'detached'})
  await send('另一条路线',4,'新回答')
  await tree.click()
  await page.locator('[data-dc-node="a:3:1"]').click()
  await page.getByText('第二答',{exact:true}).first().waitFor()
  await page.evaluate(()=>host.update({projectionValues:{agentPreset:'standard'}}))
  await editor.waitFor({state:'hidden'})
  await page.evaluate(()=>host.update({projectionValues:{agentPreset:'dsh-chat'}}))
  await editor.waitFor()
  await page.getByText('第二答',{exact:true}).first().waitFor()
  assert.equal(await page.getByText('新回答',{exact:true}).count(),0)
  assert.equal(await page.locator('[data-row-key="session:b1"]').count(),1)
  assert.deepEqual(await page.evaluate(()=>[host.native.length,host.requests.length]),[4,0])
})

test('P28 | a single resident transcript through streaming, tab switches and Work restore',async t=>{
  const app=await setup(t,false,false,'references','native')
  const {page,frame}=app
  const result=await runNative(app,false,'只应该显示一次')
  assert.equal(result.nativeBodies,0)
  assert.equal(result.inFlow,true)
  const body=page.locator('[data-conversation-scroll]')
  await page.evaluate(()=>host.settle('只显示这一份回答'))
  await page.getByText('只显示这一份回答',{exact:true}).first().waitFor()
  for(const name of ['轨迹','统计','分支','统计']){
    await page.getByRole('button',{name,exact:true}).click()
    await page.locator('[data-dc-messages]').waitFor({state:'hidden'})
    await body.locator(name==='分支'?'[data-dc-tree]':'[data-inspect]').waitFor()
    await page.getByRole('button',{name:'会话',exact:true}).click()
    await page.locator('[data-dc-messages]').waitFor()
    assert.equal(await body.locator('[data-native-log],[data-chat-flow],[data-inspect],[data-dc-tree]').count(),0)
    assert.equal(await page.getByText('只显示这一份回答',{exact:true}).count(),1)
    assert.equal(await page.evaluate(()=>host.card===document.querySelector('iframe').contentDocument.querySelector('[data-dc-input]')),true)
  }
  await page.evaluate(()=>host.update({projectionValues:{agentPreset:'standard'}}))
  await body.locator('[data-native-log]').waitFor()
  assert.equal(await body.locator('[data-dc-dock]').count(),0)
  assert.equal(await body.locator('[data-native-log]').innerText(),'只应该显示一次')
  await page.evaluate(()=>host.update({projectionValues:{agentPreset:'dsh-chat'}}))
  await page.getByText('只显示这一份回答',{exact:true}).first().waitFor()
  assert.equal(await body.locator('[data-native-log]').count(),0)
  assert.equal(await page.evaluate(()=>host.native.length),1)
})

test('P29 | Work scrollport spans the column; inspectors retain native fade, input and dock',async t=>{
 const app=await setup(t,false,false,'references','native')
 await runNative(app)
 const states=await geometry(app.page)
 const scroll=app.page.locator('[data-conversation-scroll]')
 await app.page.waitForFunction(()=>{
   const el=document.querySelector('[data-conversation-scroll]')
   return Math.abs(el.scrollHeight-el.clientHeight-el.scrollTop)<2
 })
 const middle=await scroll.evaluate(el=>el.scrollTop=Math.floor((el.scrollHeight-el.clientHeight)/2))
 await app.page.waitForTimeout(100)
 for(const name of ['轨迹','统计','会话']){
   await app.page.getByRole('button',{name,exact:true}).click()
   await app.page.waitForTimeout(100)
 }
 assert.equal(await scroll.evaluate(el=>el.scrollTop),middle)
 await scroll.evaluate(el=>el.scrollTop=0)
 await app.page.locator('[data-dc-edit]').click({trial:true})
 await app.frame.locator('[data-chat-model] button').first().click()
 await app.frame.getByRole('option').first().click({trial:true})
 await app.page.keyboard.press('Escape')
 const initial=await app.frame.locator('[data-dc-input]').boundingBox()
 await app.editor.fill('多行草稿\n'.repeat(5))
 await app.page.waitForTimeout(160)
 const dock=await app.page.locator('[data-composer-dock]').boundingBox()
 const input=await app.frame.locator('[data-dc-input]').boundingBox()
 assert.ok(input.height>initial.height+20)
 assert.ok(Math.abs(dock.y-input.y-input.height)<2)
 assert.equal(await scroll.evaluate(el=>el.scrollTop),0)
 for(const [tab,state] of Object.entries(states)){
   assert.deepEqual(state,{inSeat:true,clear:true,fade:true,bottom:true,fullTrack:['long','会话'].includes(tab)},tab)
 }
})

test('P30 | turn rail: preview, native jump, tab and current branch',async t=>{
 const app=await setup(t,false,false,'references','native')
 await runNative(app)
 assert.deepEqual(await railProbe(app.page),{single:0,count:13,last:'13',preview:true,jump:'4',reached:true,hidden:true,restored:'4',branch:5})
 assert.equal(await app.page.evaluate(()=>host.native.length),1)
})
test('P30 | turn rail: earlier outline, keyboard, independent scrolling and narrow layout',async t=>{
 const app=await setup(t,false,false,'references','native')
 const {page}=app
 await page.emulateMedia({reducedMotion:'reduce'})
 await runNative(app)
 await publishTurns(page,13,0,9)
 const nav=page.locator('[data-dc-turn-rail]')
 const mark=n=>nav.locator('[data-turn="'+n+'"]')
 assert.equal(await nav.locator('[data-older]').count(),8)
 await mark(2).click()
 await page.waitForFunction(()=>host.pages===2)
 await page.waitForTimeout(400)
 assert.equal(await mark(2).getAttribute('aria-current'),'true')
 assert.equal(await nav.locator('[data-older]').count(),0)
 await mark(2).focus()
 await page.keyboard.press('ArrowDown')
 await page.keyboard.press('Enter')
 await page.waitForTimeout(180)
 assert.equal(await mark(3).getAttribute('aria-current'),'true')
 await page.mouse.move(30,30)
 await publishTurns(page,80)
 assert.ok(await nav.locator('button').count()<60)
 await mark(80).focus()
 await page.keyboard.press('Home')
 await page.keyboard.press('Enter')
 await page.waitForTimeout(180)
 assert.equal(await mark(1).getAttribute('aria-current'),'true')
 await page.keyboard.press('End')
 await page.keyboard.press('Enter')
 await page.waitForTimeout(180)
 assert.equal(await mark(80).getAttribute('aria-current'),'true')
 const scroller=nav.locator('[data-dc-turn-scroll]')
 assert.ok(await scroller.evaluate(el=>el.scrollHeight>el.clientHeight&&el.clientHeight===420))
 const port=page.locator('[data-conversation-scroll]')
 const top=await port.evaluate(el=>el.scrollTop)
 await scroller.hover()
 await page.mouse.wheel(0,-180)
 await page.waitForTimeout(250)
 assert.equal(await port.evaluate(el=>el.scrollTop),top)
 await page.mouse.move(30,30)
 await port.evaluate(el=>el.scrollTop=0)
 await page.waitForTimeout(180)
 assert.equal(await mark(1).getAttribute('aria-current'),'true')
 await page.setViewportSize({width:1000,height:690})
 await nav.waitFor({state:'hidden'})
 await page.setViewportSize({width:1380,height:780})
 await nav.waitFor()
 assert.equal(await page.evaluate(()=>host.native.length),1)
})

test('P31 | Chat 设置: native section, import, readonly builtins, save, reset and remove',async t=>{
  const fs=await import('node:fs/promises')
  const {join}=await import('node:path')
  const {tmpdir}=await import('node:os')
  const {chatSettings}=await import('../src/settings.mjs')
  const root=await fs.mkdtemp(join(tmpdir(),'settings-'))
  t.after(()=>fs.rm(root,{recursive:true,force:true}))
  const config=chatSettings({get:()=>({initializeDefault:async()=>({path:root})})},root)
  const {page}=await setup(t,false,false,'references','native')
  await page.exposeFunction('preferences',q=>config.request(q))
  await page.evaluate(()=>host.showSettings())
  const panel=page.locator('[data-dc-settings]')
  await panel.waitFor()
  assert.equal(await panel.locator('[data-skill]').count(),2)
  assert.equal(await panel.locator('[data-skill] button').count(),0)
  const click=name=>panel.getByRole('button',{name,exact:true}).click()
  await click('＋ 添加 Skill')
  await panel.locator('input[type=file]').setInputFiles({name:'SKILL.md',mimeType:'text/markdown',buffer:Buffer.from('---\nname: brief\n---\n简短总结。')})
  await click('添加')
  await panel.getByText('简短总结。').waitFor()
  const dir=panel.getByLabel('临时文件处理目录')
  await dir.fill(join(root,'scratch'))
  await click('保存')
  await panel.getByText('目录已保存').waitFor()
  await click('恢复默认')
  await panel.getByText('已恢复默认目录').waitFor()
  assert.equal(await dir.inputValue(),'')
  await click('移除')
  await click('确认移除')
  await panel.locator('[data-skill=brief]').waitFor({state:'detached'})
})

test('P32 | stale settings host explains restart, then recovers on manual retry',async t=>{
 const {page}=await setup(t,false,false,'references','native')
 let requests=0
 await page.exposeFunction('preferences',async()=>{
   if(++requests<=3)throw Error('no active Remote method exports this endpoint')
   return {path:'',skills:[{id:'explain',text:'仅测试',builtin:true}]}
 })
 await page.evaluate(()=>host.showSettings())
 const panel=page.locator('#settings-test')
 await panel.getByRole('alert').waitFor()
 assert.match(await panel.innerText(),/接口尚未加载.*完全退出/)
 assert.doesNotMatch(await panel.innerText(),/所有者权限/)
 assert.equal(requests,3)
 await panel.getByRole('button',{name:'重试'}).click()
 await panel.locator('[data-skill=explain]').waitFor()
 assert.equal(requests,4)
 assert.equal(await page.evaluate(()=>host.native.length),0)
})

test('P34 | second turn sends an attachment from an existing native Chat, not a new draft',async t=>{
 const app=await setup(t,false,false,'references','native')
 const {page,frame,editor}=app
 await runNative(app,false,'第一问')
 await page.evaluate(()=>host.settle('第一答'))
 await page.getByText('第一答',{exact:true}).first().waitFor()
 await frame.locator('input[type=file]').setInputFiles({name:'报告.pdf',mimeType:'application/pdf',buffer:Buffer.from('NEVER_INLINE')})
 await frame.locator('[data-dc-document]').waitFor()
 await editor.fill('读这份报告')
 await editor.press('Enter')
 await page.waitForFunction(()=>host.native.length===2)
 const [puts,grant,sent]=await page.evaluate(()=>[host.pool.filter(q=>q.op==='put'),host.granted,host.native[1]])
 assert.equal(puts.length,1)
 assert.equal(puts[0].draft,false)
 assert.equal(puts[0].workspace,'b')
 assert.equal(grant.sessionId,'b1')
 assert.equal(grant.workspace,puts[0].workspace)
 assert.equal(sent[1],grant.text)
 assert.ok(sent[1].includes('attach://'+grant.locations[0]))
 assert.ok(!sent[1].includes('NEVER_INLINE'))
 const row=page.locator('[data-dc-turn-id="u:u2"]')
 await row.locator('[data-dc-sent-file]').waitFor()
 assert.equal(await row.locator('[data-dc-ref]').count(),0)
 assert.equal(await row.locator('[data-dc-sent-file] button').count(),0)
 assert.equal(await row.getByText('读这份报告',{exact:true}).textContent(),'读这份报告')
 await page.evaluate(()=>host.settle('已完成'))
 await page.evaluate(()=>host.update({projectionValues:{agentPreset:'standard'}}))
 await editor.waitFor({state:'hidden'})
 await page.evaluate(()=>host.update({projectionValues:{agentPreset:'dsh-chat'}}))
 await row.locator('[data-dc-sent-file]').waitFor()
 assert.equal(await row.locator('[data-dc-sent-file]').count(),1)
})

test('P35 | file drop mask spans Chat hero and frame, exits cleanly and never captures Work',async t=>{
 const {page,editor,frame}=await setup(t,false,false,'references','native')
 const mask=page.locator('[data-dc-drop-mask]')
 const drag=(el,type,files=true)=>el.evaluate((node,{type,files})=>{
  const data=new DataTransfer()
  if(files)data.items.add(new File(['test'],'示例.txt',{type:'text/plain'}))
  else data.setData('text/plain','example')
  const event=new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer:data,clientX:90,clientY:60})
  node.dispatchEvent(event)
  return event.defaultPrevented
 },{type,files})
 const body=page.locator('body')
 await chatSwitch(page).click()
 await editor.waitFor()
 assert.equal(await drag(body,'dragenter',false),false)
 assert.equal(await mask.count(),0)
 assert.equal(await drag(body,'dragenter'),true)
 await mask.waitFor()
 await drag(editor,'dragenter')
 await drag(body,'dragleave')
 await drag(editor,'dragover')
 assert.equal(await mask.count(),1)
 await drag(editor,'drop')
 await mask.waitFor({state:'detached'})
 await frame.locator('[data-dc-file]').waitFor()
 assert.equal(await frame.locator('[data-dc-file]').count(),1)
 assert.equal(await page.evaluate(()=>host.pool.some(q=>q.op==='put')),false)
 await drag(body,'dragenter')
 await drag(body,'dragleave')
 await mask.waitFor({state:'detached'})
 await drag(body,'dragenter')
 await page.keyboard.press('Escape')
 await mask.waitFor({state:'detached'})
 await page.getByRole('radio',{name:'Work',exact:true}).click()
 await editor.waitFor({state:'hidden'})
 await drag(body,'dragenter')
 assert.equal(await mask.count(),0)
})
