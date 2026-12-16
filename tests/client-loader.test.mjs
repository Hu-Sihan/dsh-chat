/** Run against a separate DSH installation with the packed plugin installed.
 * The scanner, module bridge, Cordis and SlotRegistry are the shipped code.
 * No live profile, HTTP server, model, or real workspace is needed.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createContext, runInContext } from 'node:vm'

const root = resolve(process.env.DSH_CLIENT_TEST_ROOT || process.env.DSH_TEST_ROOT || '.')
const req = createRequire(join(root, 'package.json'))
const runtime = name => import(pathToFileURL(req.resolve('@deepseek-ai/' + name)))
const modulesId = '@deepseek-ai/dsh-client-modules'
const rendererId = '@deepseek-ai/dsh-client-ui-renderer'
const key = 'dsh-chat'
const slots = {
  'settings.section': {kind:'list',scope:'root'},
  'settings.section.icon': {kind:'list',scope:'root',inline:true},
  'sidebar.session.row.leading': {kind:'list',scope:'root',inline:true},
  'conversation.hero.frame': { kind:'hoc', scope:'root' },
  'main': {kind:'keyed',scope:'root'},
  'sidebar.footer.action': {kind:'list',scope:'root'},
}

async function bootstrap(t) {
  const cordis = await runtime('cordis')
  const { default: Loader } = await runtime('cordis-plugin-loader')
  const { bootInjections } = await runtime('dsh-client-modules')
  const pkg = req(key + '/package.json')
  const patchFile = join(dirname(req.resolve(key + '/package.json')), pkg.dsh.bundle.patch)
  const patch = req('js-yaml').load(await readFile(patchFile, 'utf8'))
  const hostEntry = patch.flatMap(p => p.insert ?? []).find(e => e.name === key)
  assert.ok(hostEntry, 'No host entry to trigger client discovery')

  const host = new cordis.Context()
  t.after(() => host.fiber.dispose())
  host.baseUrl = pathToFileURL(root + '/').href
  await host.plugin(Loader)
  // Only the client discovery path is under test. The AgentLoop in
  // host.test.mjs supplies the full host-side dependency graph.
  const framework = [{ name:modulesId, id:'modules' }, { name:rendererId, id:'renderer' }]
  async function enable(enabled) {
    await host.loader.root.update(enabled ? [...framework, hostEntry] : [...framework])
    await host.loader.await()
  }
  await enable(true)
  const registry = host.clientModules
  const graph = registry.graph()
  const row = graph.entries.find(e => e.id === key)
  assert.ok(row, 'Missing plugin in the DSH boot graph')
  assert.deepEqual(row.inject, pkg.dsh.client.inject)
  assert.equal(registry.clientPath(key), req.resolve(key + '/client'))
  const node = () => ({style:{},dataset:{},appendChild(){},remove(){},setAttribute(){}})
  const sandbox = createContext({ console, queueMicrotask, setTimeout, clearTimeout,
    addEventListener(){},removeEventListener(){},MutationObserver:class{observe(){} disconnect(){}},
    document:{querySelectorAll:()=>[],createElement:node,body:node(),documentElement:node()} })
  sandbox.window = sandbox
  const loadBundle = async path => {
    const response = await registry.fetchBundle(new Request(new URL(path, 'http://dsh.invalid/')))
    assert.equal(response.status, 200)
    runInContext(await response.text(), sandbox, { filename:path })
  }
  for (const injection of bootInjections(graph)) {
    if (injection.kind === 'script') runInContext(injection.text, sandbox)
    if (injection.kind === 'script-src') await loadBundle(injection.src)
    if (injection.kind === 'global') sandbox[injection.name] = injection.value
  }
  const modules = sandbox.__ModuleLoader__.create({
    boot:sandbox.__DSH_BOOT__, loadBundle,
    staticModules:{
      '@deepseek-ai/cordis':cordis,
      '@deepseek-ai/dsh-client-ui-slots':await runtime('dsh-client-ui-slots'),
      react:req('react'), 'react/jsx-runtime':req('react/jsx-runtime'),
      // Rendering is covered separately by Chromium. Neither ReactDOM
      // method is invoked while the real SlotRegistry is mounted.
      'react-dom':{}, 'react-dom/client':{},
    },
  })
  const plugin = await modules.import(key)
  assert.equal(typeof plugin.apply, 'function')
  assert.equal(plugin, await modules.import(key + '/client'))

  const client = new cordis.Context()
  t.after(() => client.fiber.dispose())
  client.baseUrl = host.baseUrl
  await client.plugin(Loader)
  client.loader.internal = modules
  for (const name of ['layout','remote','remote.agentPresets','remote.session','conversation','uiWorkspace','sessions','workspaces']) client.provide(name, {})
  await modules.entries.start(client.loader, modules.manifest)
  const sync = async enabled => {
    await enable(enabled)
    const graph = registry.graph()
    assert.equal(graph.entries.some(entry => entry.id === key), enabled)
    await modules.entries.sync(graph)
    const { failures } = modules.entries.state.getSnapshot()
    assert.equal(failures.length, 0, JSON.stringify(failures))
  }
  return { client, sync }
}

test('DSH client | packaged bootstrap, slot injection, declaration renewal and unload', async t => {
  const { client, sync } = await bootstrap(t)
  const declare = () => client.slots.register({ name:'root', children:slots }, () => null)
  const count = n => {
    for (const name of Object.keys(slots)) {
      const entries = client.slots.entriesOfSlot(name)
      const expected=name.startsWith('settings.section')||name==='conversation.hero.frame'||name==='sidebar.session.row.leading'?n:0
      assert.equal(entries.length, expected, name)
      if (expected) assert.equal(typeof entries[0].component, 'function', name)
    }
  }
  const remove = declare()
  count(1)
  remove()
  count(0)
  declare()
  count(1)
  await sync(false)
  count(0)
  await sync(true)
  count(1)
  await sync(false)
  count(0)
})

test('P28 | session header reuses DSH view store and releases the observer on unload',async t=>{
  const {client,sync}=await bootstrap(t)
  const slot='conversation.session.header.actions'
  const store={create(){throw Error('do not allocate a parallel store')}}
  client.slots.register({name:'root',children:{'conversation.session.header':{kind:'single',scope:'session'}}},()=>null)
  const declare=()=>client.slots.register({name:'conversation.session.header',store,
    children:{[slot]:{kind:'list',scope:'session'}}},()=>null)
  const first=declare()
  assert.equal(client.slots.entriesOfSlot(slot)[0]?.store,store)
  first()
  assert.equal(client.slots.entriesOfSlot(slot).length,0)
  declare()
  assert.equal(client.slots.entriesOfSlot(slot)[0]?.store,store)
  await sync(false)
  assert.equal(client.slots.entriesOfSlot(slot).length,0)
})

test('P45 | native Work user text renderer attaches and unloads',async t=>{
 const {client,sync}=await bootstrap(t)
 const slot='conversation.user.text.node'
 const rules=new Map()
 client.provide('uiConversation',{userText:{register(rule){
   rules.set(rule.id,rule)
   return ()=>rules.delete(rule.id)
 }}})
 client.slots.register({name:'root',children:{[slot]:{kind:'keyed',scope:'session',inline:true}}},()=>null)
 const entries=()=>client.slots.entriesOfSlot(slot).filter(e=>e.options.key==='dsh-attachment')
 await client.loader.await()
 assert.equal(entries().length,1)
 const match=rules.get('dsh-attachment').match
 const location='a'.repeat(64)+'/content.docx'
 const md='[原名.docx](attach://'+location+' "原名.docx")'
 const old='@".dsh/attachments/v1/'+location+'"'
 assert.equal(match('文件 '+md,0).data.name,'原名.docx')
 assert.equal(match(old,0).data.location,location)
 assert.equal(match('@原名.docx',0),undefined)
 assert.equal(match(md,1),undefined)
 await sync(false)
 assert.equal(entries().length,0)
 assert.equal(rules.size,0)
})

test('Chat registers native stats nodes for actual local loads only',async t=>{
 const {client}=await bootstrap(t)
 const defs=[]
 client.provide('uiConversation',{events:{register:d=>defs.push(d)}})
 await client.loader.await()
 const rows=defs.filter(d=>d.target==='stats')
 assert.equal(rows.length,1)
 const d=rows[0]
 const event={type:'plugin:dsh-chat/skill',ignorable:true,seq:82,data:{v:1,turn:5,step:1,name:'chat-summary',chars:71}}
 for(const type of ['tool/call','tool/result','assistant/message','system/message'])
   assert.equal(d.match({...event,type}),null)
 const match=d.match(event)
 const node=d.buildViewNode({kind:d.kind,id:match.id,key:'local',start:{event,location:{kind:'unresolved'}}})
 assert.equal(node.data.calls[0].name,'skill')
 assert.equal(node.data.calls[0].hint,'chat-summary')
 assert.equal(node.data.turn,5)
 assert.equal(node.data.step,1)
})

test('Chat | native inspectors attach once, keep IDs and restore on unload',async t=>{
 const {client,sync}=await bootstrap(t)
 const name='conversation.view'
 client.slots.register({name:'root',children:{[name]:{kind:'list',scope:'session'}}},()=>null)
 const Stats=()=>null,Trajectory=()=>null
 client.slots.register({name,id:'stats'},Stats)
 client.slots.register({name,id:'trajectory',children:{'conversation.trajectory.images':{kind:'single',scope:'session'}}},Trajectory)
 await new Promise(resolve=>queueMicrotask(resolve))
 const entries=client.slots.entriesOfSlot(name)
 assert.equal(entries.length,2)
 assert.notEqual(entries[0].component,Stats)
 assert.notEqual(entries[1].component,Trajectory)
 await sync(false)
 assert.equal(entries[0].component,Stats)
 assert.equal(entries[1].component,Trajectory)
})
