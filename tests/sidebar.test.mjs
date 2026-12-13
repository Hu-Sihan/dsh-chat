import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { launch } from './browser-fixture/launch.mjs'

// Real Desktop React/ReactDOM with the rc.5 sidebar slot anchors. This
// fixture deliberately has no native sessions, remote, or AgentLoop API.
test('Demo sidebar navigates local chats without replacing DSH workspace rows', async t => {
  const {page, errors, close} = await launch({plugin:null})
  t.after(close)
  page.setDefaultTimeout(3000)
  await page.evaluate(() => fixture.unmount())
  const source = readFileSync(new URL('../client/sidebar.js',import.meta.url),'utf8')
  await page.addScriptTag({ content:`(() => {
    const require = name => window.__fixtureReact[name]
    const React = require('react')
    const {createElement:h,useRef,useState,useLayoutEffect,useSyncExternalStore} = React
    const useStore = (store,pick) => useSyncExternalStore(store?.subscribe ?? (()=>()=>{}),()=>store && pick(store.getSnapshot()))
    ${source}
    window.installSidebar = installChatSidebar
  })()` })
  await page.evaluate(() => {
    const {createElement:h} = window.__fixtureReact.react
    const root = window.__fixtureReact['react-dom/client'].createRoot(document.getElementById('root'))
    function source(snapshot) {
      const watchers = new Set()
      return {
        subscribe(fn) { watchers.add(fn); return () => watchers.delete(fn) },
        getSnapshot:() => snapshot,
        patch(next) { snapshot = {...snapshot,...next}; for (const fn of watchers) fn() },
      }
    }
    const store = source({activeId:'a',sessions:[
      {id:'a',title:'旧对话',updatedAt:1},{id:'b',title:'今天的对话',updatedAt:2},
    ]})
    const panelInfo = source({activePanelId:null})
    let navigation
    const layout = {
      panelInfo,
      beginNavigation() { navigation?.abort(); navigation = new AbortController(); return navigation.signal },
      selectPanel(activePanelId) { navigation?.abort(); panelInfo.patch({activePanelId}) },
    }
    const seats = {}
    const calls = []
    const ctx = {
      slots:{
        inject(name,callback) { return callback() },
        register({name,key,id},View) { seats[name]={View,key,id} },
      },
      layout, uiWorkspace:{startSession(...args) { calls.push(args); layout.selectPanel(null) }},
    }
    let endSelection
    const route = window.installSidebar(ctx,{
      store,Panel:()=>null,create:()=>store.patch({activeId:null}),
      select:id=>id==='delay' ? new Promise(resolve=>{endSelection=resolve}) : store.patch({activeId:id}),
    })
    const render = wide => root.render(h('div',{'data-slot':'sidebar',style:{width:230}},
      h('div',{style:{display:'flex',flexDirection:'column'}},
        h('div',{'data-slot':'sidebar.workspaces'},h('div',{role:'tree'},
        h('button',{id:'native'},'原生工作区')))),
      h('div',{'data-slot':'sidebar.footer.action'},h(seats['sidebar.footer.action'].View,{wide}))))
    render(true)
    window.side={render,route,calls,store,panelInfo,key:seats.main.key,finish:()=>endSelection(),dispose:()=>root.unmount()}
  })
  const group = page.locator('[role=tree]')
  await group.waitFor()
  const first = group.locator('.dc-sidebar-rows button').first()
  await first.waitFor()
  assert.equal(await first.textContent(),'今天的对话')
  assert.equal(await page.locator('.dc-sidebar-head').count(),0)
  await page.evaluate(()=>{window.originalRow=document.getElementById('native')})
  await first.click()
  await group.locator('[aria-current=page]').waitFor()
  assert.equal(await first.getAttribute('aria-current'),'page')
  assert.ok(await page.evaluate(()=>side.panelInfo.getSnapshot().activePanelId===side.key))
  await group.locator('.dc-unassigned').click()
  assert.equal(await group.locator('.dc-sidebar-rows').count(),0)
  await group.locator('.dc-unassigned').click()
  assert.equal(await page.locator('[data-slot="sidebar.footer.action"] button').count(),0)
  assert.equal(await page.evaluate(()=>side.store.getSnapshot().activeId),'b')
  assert.deepEqual(await page.evaluate(()=>side.calls),[])
  await page.evaluate(async()=>{
    const opening=side.route.open('delay')
    side.route.openStandard()
    side.finish()
    await opening
  })
  assert.equal(await page.evaluate(()=>side.panelInfo.getSnapshot().activePanelId),null)
  assert.deepEqual(await page.evaluate(()=>side.calls.map(([,opts])=>opts)),[{agentPreset:'standard'}])
  await page.evaluate(()=>side.render(false))
  assert.equal(await page.getByLabel(/新建 Chat/).count(),0)
  await group.locator('.dc-sidebar-rows').waitFor({state:'detached'})
  assert.ok(await page.evaluate(()=>window.originalRow===document.getElementById('native')))
  await page.evaluate(()=>side.dispose())
  assert.equal(await group.count(),0)
  assert.deepEqual(errors,[])
})

test('installation releases only a fresh, empty auto-restored main reference, once',async()=>{
  const code=readFileSync(new URL('../client/sidebar.js',import.meta.url),'utf8')
  const install=Function('h',code+';return installChatSidebar')(()=>null)
  for(const kind of ['restore','existing','saved','manual','text','file','quote','other panel','busy','missing','unloaded']){
    const nav=new AbortController(),listeners=new Set()
    const state={draft:kind==='text'?'保留草稿':'',attachmentIds:kind==='file'?['asset']:[],phase:'plain'}
    const input={state:{getSnapshot:()=>state},draftSnapshot:{quotes:kind==='quote'?['quote']:[]}}
    const ref={sessionId:'draft'}
    const row={id:'draft',blank:true,retainedBy:{mainView:1},running:kind==='busy'}
    const subscribe=f=>{listeners.add(f);return ()=>listeners.delete(f)}
    let released=0,dispose
    const workspace={
      selection:{subscribe,getSnapshot:()=>kind==='saved'?ref:{}},
      mainReference:kind==='existing'?ref:undefined,
      clearMain(){released++;this.mainReference=undefined},
    }
    const ctx={
      slots:{inject(){}},effect(fn){dispose=fn()},uiWorkspace:workspace,
      layout:{panelInfo:{getSnapshot:()=>({activePanelId:kind==='other panel'?'settings':null})}},
      sessions:{binding:()=>kind==='missing'?undefined:{ctx:{}},list:{subscribe,getSnapshot:()=>({byId:{draft:row}})}},
      conversation:{input:{for:()=>input}}
    }
    install(ctx,{})
    workspace.restorationNavigation=nav.signal
    if(kind==='manual')nav.abort()
    for(const notify of listeners)notify()
    workspace.mainReference=ref
    if(kind==='unloaded')dispose()
    await Promise.resolve()
    assert.equal(released,kind==='restore'?1:0,kind)
    assert.equal(listeners.size,0,kind)
    workspace.mainReference=ref
    for(const notify of listeners)notify()
    await Promise.resolve()
    assert.equal(workspace.mainReference,ref)
    dispose?.()
  }
})
