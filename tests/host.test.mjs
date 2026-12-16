import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { dirname, join, resolve } from 'node:path'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'

// Point to a disposable test project with DSH's published modules and the
// packed plugin installed. No production profile, API key or network required.
const base = resolve(process.env.DSH_TEST_ROOT || '.')
const req = createRequire(join(base, 'package.json'))
const mod = name => import(pathToFileURL(req.resolve('@deepseek-ai/' + name)))
const { Context } = await mod('cordis')
const { default: Loader, EntryTree } = await mod('cordis-plugin-loader')
const { default: Group } = await mod('cordis-plugin-group')
const { default: Llm, LlmAdapter, createUserMessage } = await mod('dsh-llm')
const { default: Preset } = await mod('dsh-agent-preset')
const { default: Registry, auditRows } = await mod('dsh-agent-preset-registry')
const { default: Loop } = await mod('dsh-agent-loop')
const { default: Sessions } = await mod('dsh-session')
const { buildForkSeed } = await mod('dsh-session/fork')
const { default: Projections } = await mod('dsh-session-projection')
const { default: Prompt } = await mod('dsh-system-prompt')
const { default: Tools } = await mod('dsh-tools')
const { default: Agents, installModelSelection } = await mod('dsh-agent')
const { default: Skills } = await mod('dsh-skill')
const Native = await mod('dsh-tool-executor-native')
const { default: WorkingDirectory } = await mod('dsh-working-directory')
const { default: Permissions } = await mod('dsh-permission-presets')
const { default: Approval } = await mod('dsh-user-approval')
const Jsonl = await mod('dsh-session-persistence-jsonl')
const { load } = req('js-yaml')
const { bundlePatchPaths } = await mod('dsh-app-boot')
const manifest = req('dsh-chat/package.json')
const [patchPath] = bundlePatchPaths(dirname(req.resolve('dsh-chat/package.json')), manifest.dsh.bundle)
const patch = load(await readFile(patchPath, 'utf8'))
const CHAT = 'dsh-chat'

class Fake extends LlmAdapter {
  requests = []
  async resolveModel(provider, id) {
    return { provider, id, name: id, ...(this.inHistory ? {systemPromptUpdate:'in-history'} : {}) }
  }
  async *stream(o) {
    this.requests.push(o)
    const mode = this.nextAnswer
    this.nextAnswer = undefined
    const last = o.messages.findLast(m => m.source.kind !== 'runtime-context')
    const user = last.content[0]?.text
    if (user === 'tool' && last.role === 'user') {
      yield { type:'block-start', index:0, blockType:'tool-call' }
      yield { type:'tool-call-delta', index:0, id:'sample', name:'probe', argumentsDelta:'{}' }
      yield { type:'block-end', index:0, block:{ type:'tool-call', id:'sample', name:'probe', arguments:'{}' } }
      yield { type:'finish', reason:{ kind:'tool-calls' } }
      return
    }
    if (mode === 'empty') {
      yield {type:'finish', reason:{kind:'stop'}}
      return
    }
    if (mode === 'reasoning' || mode === 'thought-only') {
      yield {type:'block-start', index:0, blockType:'reasoning'}
      yield {type:'reasoning-delta', index:0, text:'private thought'}
      yield {type:'block-end', index:0, block:{type:'reasoning', text:'private thought'}}
      if (mode === 'thought-only') {
        yield {type:'finish', reason:{kind:'stop'}}
        return
      }
    }
    const index = mode === 'reasoning' ? 1 : 0
    yield { type:'block-start', index, blockType:'text' }
    if (mode !== 'stop-empty') yield { type:'text-delta', index, text:mode === 'partial' ? 'partial failure' : 'ok' }
    if (mode === 'partial') {
      yield { type:'finish', reason:{kind:'error', failure:{code:'SERVER', message:'upstream error'}} }
      return
    }
    if (user === 'stop' || mode === 'stop-empty') {
      this.started.resolve()
      await new Promise(resolve => o.signal.addEventListener('abort', resolve, { once: true }))
      return
    }
    yield { type:'block-end', index, block:{ type:'text', text:'ok' } }
    if(mode==='metered')yield {type:'usage',usage:{inputTokens:17,outputTokens:4}}
    yield { type:'finish', reason:{ kind:mode === 'limit' ? 'max-tokens' : 'stop' } }
  }
}

async function harness(root,withGateway=false) {
  const ctx = new Context()
  ctx.baseUrl = pathToFileURL(base + '/').href
  await ctx.plugin(Loader)
  ctx.loader.builtins.group = Group
  for (const plugin of [Llm, Sessions, Projections, Prompt, Tools, Native, Agents, Skills]) await ctx.plugin(plugin)
  if (root) await ctx.plugin(Jsonl, { root, compression: 'none' })
  await ctx.plugin(Loop, { agents: [] })
  ctx.provide('fs', {
    async resolve(p) { return p },
    async stat() { return {type:'directory'} },
    processPath(p){ return p },
  })
  await ctx.plugin(WorkingDirectory, { defaultDirectory:join(base,'private-workspace') })
  await ctx.plugin(Approval, { policy:'ask' })
  ctx.provide('shell', { sandboxMode:'workspace-write', run(){ throw Error('shell forbidden') } })
  await ctx.plugin(Permissions, {
    presets: { 'read-only': { sandbox:'read-only', approval:'ask' },
      'workspace-write': { sandbox:'workspace-write', approval:'ask' } },
    defaultPreset:'workspace-write',
  })
  await ctx.plugin(Registry, { default: 'standard' })
  await ctx.plugin(Preset, { id:'standard', plugins:[] })
  const adapter = new Fake()
  ctx.llm.registerAdapter(['mock'], adapter)
  const handles = []
  let calls = 0
  const tool = {
    name:'probe', description:'No-op integration probe',
    parameters:{type:'object', properties:{}, additionalProperties:false},
    output:{schema:{type:'string'},render:(_,v)=>[{type:'text', text:v}]},
    async execute(){ calls++; return 'probe-done' },
  }
  ctx.tools.register(tool)
  ctx.skills.register({ name:'external', source:'test', description:'external-only', content:'external-secret' })
  ctx.systemPrompt.section({ name:'test:external', order:100, text:'external-only' })
  class Tree extends EntryTree { commit() {} }
  if(withGateway)ctx.provide("typert",{register(){}})
  const tree = new Tree(ctx)
  ctx.effect(() => () => tree.root.stop())
  await tree.root.update(patch.flatMap(row => row.insert))
  assert.deepEqual(await auditRows(tree), {failed:[], pending:[]})
  assert.ok(ctx.get('dshChatPolicy'), 'Host plugin did not activate')
  const agentOptions = { provider:'mock', model:'mock' }
  async function open(sessionId, preset = CHAT, resume = false, forkArgs = {}) {
    const setup = async (agentCtx, agent) => {
      installModelSelection(agentCtx)
      const target = ctx.agentPresets.presetForSession(agent.session)
      await ctx.agentPresets.mount(agentCtx, target)
    }
    const handle = resume
      ? await ctx.agents.resume({ resumeSessionId:sessionId, agentOptions, setup })
      : await ctx.agents.create({ sessionId, meta:{agentPreset:preset}, ...forkArgs, agentOptions, setup })
    handles.push(handle)
    return handle.agent
  }
  async function send(agent, text, source = {kind:'user'}) {
    const done = new Promise(resolve => {
      const off = ctx.on('agent/status', e => {
        if (e.agent === agent && e.status === 'idle') { off(); resolve() }
      })
    })
    agent.followup(createUserMessage({content:text === null ? [] : [{type:'text',text}],source}))
    await done
    const event = agent.session.snapshotEvents().findLast(e=>e.type==='turn/end')
    return event.data.reason
  }
  return {ctx, adapter, open, send, tool, calls:()=>calls, close:async () => { for (const h of handles) await h.dispose(); await ctx.fiber.dispose() }}
}

const prompt = o => o.messages[0].content[0].text
const dialogue = o => o.messages.filter(m => m.role !== 'system')
  .map(m => m.content.filter(b => b.type === 'text').map(b => b.text).join(''))
const ok = reason => assert.equal(reason.kind, 'completed', JSON.stringify(reason))
test('Loader | parallel standard and Chat sessions, real tool and foreign skill', {timeout:10000}, async t => {
  const h = await harness()
  t.after(h.close)
  const normal = await h.open('work', 'standard')
  const chat = await h.open('switch', 'standard')
  await h.ctx.agentPresets.select(chat, CHAT)
  await h.ctx.agentPresets.select(chat, 'standard')
  await h.ctx.agentPresets.select(chat, CHAT)
  assert.ok((await h.ctx.skills.list()).some(skill => skill.name === 'external'))
  const other = await h.open('chat-b')
  const results = await Promise.all([h.send(chat, '#chat:explain\nquestion'), h.send(normal, 'tool'), h.send(other, 'hello')])
  results.forEach(ok)
  assert.equal(h.ctx.permissionPresets.current(chat.session),'read-only')
  assert.equal(h.ctx.permissionPresets.current(normal.session),'workspace-write')
  assert.equal(h.calls(),1)
  const requests = id => h.adapter.requests.filter(o=>o.sessionId===id)
  const first = requests('switch')[0]
  assert.equal(first.tools, undefined)
  assert.deepEqual(first.toolHistory, {tools:[],updates:[]})
  assert.match(prompt(first), /Chat Skill explain/)
  assert.equal(first.messages.at(-1).content[0].text,'question')
  assert.doesNotMatch(JSON.stringify(first.messages),/external-|#chat:/)
  assert.doesNotMatch(prompt(requests('chat-b')[0]), /Chat Skill/)
  assert.ok(requests('work')[0].tools.some(x=>x.name==='probe'))
  assert.match(prompt(requests('work')[0]), /external-only/)
  assert.match(JSON.stringify(requests('work')[0].messages), /private-workspace/)
  assert.doesNotMatch(JSON.stringify(first.messages), /private-workspace|runtime-context/)
  ok(await h.send(chat, 'follow up'))
  assert.deepEqual(requests('switch')[1].messages.map(m=>m.role),['system','user','assistant','user'])
  assert.match(prompt(requests('switch')[1]), /explain/)
  ok(await h.send(chat, '#chat:off\nplain'))
  assert.doesNotMatch(prompt(requests('switch')[2]), /Chat Skill/)
  await assert.rejects(h.ctx.agentPresets.select(chat, 'standard'), /already started/)
})

test('Defense | forged tool, foreign skill, non-user message and same-scope injection', {timeout:10000}, async t => {
  const h = await harness()
  t.after(h.close)
  const chat = await h.open('reject')
  assert.notEqual((await h.send(chat,'tool')).kind, 'completed')
  assert.equal(h.adapter.requests.length, 1)
  assert.equal(h.calls(), 0)
  assert.ok(!chat.session.snapshotEvents().some(e=>e.type==='tool/result'))
  assert.notEqual((await h.send(chat,'#chat:external\nload')).kind,'completed')
  assert.notEqual((await h.send(chat,'test',{kind:'runtime-context'})).kind,'completed')
  assert.equal(h.adapter.requests.length, 1)
  const hostile = await h.open('local')
  hostile.ctx.tools.register({...h.tool,name:'locally_added'})
  assert.notEqual((await h.send(hostile,'hello')).kind,'completed')
  assert.equal(h.adapter.requests.length, 1)
  assert.equal(h.calls(),0)
  const denial = hostile.ctx.tools.checkGuards({agent:hostile})
  assert.match(denial?.reason ?? denial, /禁止/)
  const fresh = await h.open('after-failure')
  assert.notEqual((await h.send(fresh,'#chat:unknown\nquestion')).kind,'completed')
  ok(await h.send(fresh,'regular question'))
  assert.equal(h.adapter.requests.length,2)
})

test('Model | historical system prompts on skill switches and no reuse outside a turn', {timeout:10000}, async t => {
  const h = await harness()
  t.after(h.close)
  h.adapter.inHistory = true
  const agent = await h.open('history')
  ok(await h.send(agent,'hello'))
  ok(await h.send(agent,'#chat:translate\ntranslate this'))
  ok(await h.send(agent,'#chat:off\nplain'))
  const request = h.adapter.requests.at(-1)
  assert.doesNotMatch(request.messages.findLast(m=>m.role==='system').content[0].text,/Chat Skill/)
  await assert.rejects(async()=>Array.fromAsync(h.ctx.llm.stream(request)), /DSH_CHAT/)
  assert.equal(h.adapter.requests.length,3)
})

test('Cancellation | interrupt streaming, preserve partial answer, send again', {timeout:10000}, async t => {
  const h = await harness()
  t.after(h.close)
  const agent = await h.open('cancel')
  h.adapter.started = Promise.withResolvers()
  const pending = h.send(agent,'stop')
  await h.adapter.started.promise
  agent.cancel({kind:'user'})
  assert.equal((await pending).kind,'aborted')
  ok(await h.send(agent,'next'))
  assert.equal(h.adapter.requests[1].messages.find(m=>m.role==='assistant')?.content[0].text,'ok')
})

test('Persistence | new runtime restores the selected preset and private skill from JSONL', {timeout:15000}, async t => {
  const root = await mkdtemp(join(tmpdir(),'dsh-chat-jsonl-'))
  const h = await harness(root)
  try {
    const chat = await h.open('resume','standard')
    await h.ctx.agentPresets.select(chat, CHAT)
    ok(await h.send(chat,'#chat:translate\nhello'))
  } finally { await h.close() }

  const restored = await harness(root)
  t.after(restored.close)
  const chat = await restored.open('resume', CHAT, true)
  assert.equal(restored.ctx.agentPresets.composedPreset(chat.ctx),CHAT)
  ok(await restored.send(chat,'world'))
  const request = restored.adapter.requests[0]
  assert.match(prompt(request),/Chat Skill translate/)
  assert.equal(request.tools,undefined)
  assert.equal(request.messages.length,4)
})

test('History | only usable rounds survive, with the original transcript intact', {timeout:10000}, async t => {
  const h = await harness()
  t.after(h.close)
  const agent = await h.open('pairs')
  h.adapter.nextAnswer = 'reasoning'
  ok(await h.send(agent,'first'))
  for (const mode of ['empty','partial','thought-only']) {
    h.adapter.nextAnswer = mode
    const reason = await h.send(agent, mode)
    assert.equal(reason.kind,'error')
    assert.equal(reason.error.code,mode === 'partial' ? 'SERVER' : 'EMPTY_RESPONSE')
    assert.deepEqual(dialogue(h.adapter.requests.at(-1)),['first','ok',mode])
  }
  h.adapter.nextAnswer = 'limit'
  assert.equal((await h.send(agent,'limited')).kind,'max-tokens')
  ok(await h.send(agent,'final'))
  assert.deepEqual(dialogue(h.adapter.requests.at(-1)), ['first','ok','limited','ok','final'])
  assert.equal(h.adapter.requests.length,6)
  const transcript = agent.session.snapshotEvents().filter(e => e.surfaceOp === 'append')
  assert.equal(transcript.filter(e => e.type === 'user/message').length,6)
  assert.equal(transcript.find(e => e.type === 'assistant/message').data.message.content[0].type,'reasoning')
  assert.match(JSON.stringify(agent.session.snapshotEvents().filter(e => e.type === 'assistant/attempt')), /partial failure/)
})

test('History | empty cancellation drops its question, disposal is not a user stop', {timeout:10000}, async t => {
  const h = await harness()
  t.after(h.close)
  const agent = await h.open('noanswer')
  for (const [question,cause] of [['empty stop','user'],['stop','disposed']]) {
    h.adapter.started = Promise.withResolvers()
    if (question !== 'stop') h.adapter.nextAnswer = 'stop-empty'
    const pending = h.send(agent,question)
    await h.adapter.started.promise
    agent.cancel({kind:cause})
    assert.equal((await pending).kind,'aborted')
  }
  ok(await h.send(agent,'next'))
  assert.deepEqual(dialogue(h.adapter.requests.at(-1)),['next'])
})

test('History | native retry consumes only the last eligible question, exactly once per request', {timeout:10000}, async t => {
  const h = await harness()
  t.after(h.close)
  const agent = await h.open('retry')
  const retry = () => h.send(agent,null,{kind:'retry', rpcId:'new'})
  assert.equal((await retry()).kind,'error')
  h.adapter.nextAnswer = 'partial'
  assert.equal((await h.send(agent,'#chat:translate\n#chat:explain\nliteral')).kind,'error')
  h.adapter.nextAnswer = 'empty'
  assert.equal((await retry()).kind,'error')
  ok(await retry())
  assert.equal(h.adapter.requests.length,3)
  for (const request of h.adapter.requests) {
    assert.match(prompt(request), /Chat Skill translate/)
    assert.deepEqual(dialogue(request),['#chat:explain\nliteral'])
  }
  assert.equal(h.adapter.requests.at(-1).messages.at(-1).source.rpcId,'new')
  assert.equal((await retry()).kind,'error')
  assert.equal(h.adapter.requests.length,3)
  ok(await h.send(agent,'follow up'))
  assert.deepEqual(dialogue(h.adapter.requests.at(-1)),['#chat:explain\nliteral','ok','follow up'])
})

test('History | JSONL restores replacements and the active skill after an error', {timeout:15000}, async t => {
  const root = await mkdtemp(join(tmpdir(),'dsh-chat-history-'))
  const h = await harness(root)
  try {
    const agent = await h.open('saved')
    h.adapter.inHistory = true
    h.adapter.nextAnswer = 'reasoning'
    ok(await h.send(agent,'first'))
    h.adapter.nextAnswer = 'partial'
    assert.equal((await h.send(agent,'#chat:translate\nfailed')).kind,'error')
    ok(await h.send(agent,'second'))
    h.adapter.nextAnswer = 'empty'
    assert.equal((await h.send(agent,'again')).kind,'error')
  } finally { await h.close() }
  const restored = await harness(root)
  t.after(restored.close)
  const agent = await restored.open('saved',CHAT,true)
  ok(await restored.send(agent,'third'))
  const request = restored.adapter.requests[0]
  assert.match(prompt(request),/Chat Skill translate/)
  assert.deepEqual(dialogue(request),['first','ok','second','ok','third'])
})

test('History | native fork inherits only the selected path and its skill', {timeout:10000}, async t => {
  const h = await harness()
  t.after(h.close)
  const original = await h.open('parent')
  h.adapter.nextAnswer = 'reasoning'
  ok(await h.send(original,'#chat:translate\nhello'))
  ok(await h.send(original,'#chat:explain\nold'))
  const events = original.session.snapshotEvents()
  const cut = events.find(e => e.type === 'turn/end').seq
  const child = await h.open('branch',CHAT,false,{
    seed:buildForkSeed(events,cut), inheritedEventCount:cut+1, meta:{agentPreset:CHAT,isSeeded:true},
  })
  ok(await h.send(child,'revised'))
  assert.deepEqual(dialogue(h.adapter.requests.at(-1)),['hello','ok','revised'])
  assert.match(prompt(h.adapter.requests.at(-1)),/Chat Skill translate/)
  ok(await h.send(original,'parent only'))
  assert.deepEqual(dialogue(h.adapter.requests.at(-1)),['hello','ok','old','ok','parent only'])
  assert.match(prompt(h.adapter.requests.at(-1)),/Chat Skill explain/)
})

test('History | retry after restart persists one accepted question across a second restart', {timeout:15000}, async t => {
  const root = await mkdtemp(join(tmpdir(),'dsh-chat-retry-'))
  for (let phase = 0; phase < 3; phase++) {
    const h = await harness(root)
    try {
      const agent = await h.open('recover',CHAT,phase > 0)
      if (phase === 0) {
        h.adapter.nextAnswer = 'partial'
        assert.equal((await h.send(agent,'#chat:explain\nquestion')).kind,'error')
      } else if (phase === 1) {
        ok(await h.send(agent,null,{kind:'retry',rpcId:'retry-1'}))
      } else {
        ok(await h.send(agent,'next'))
      }
      assert.equal(h.adapter.requests.length,1)
      const request = h.adapter.requests[0]
      assert.match(prompt(request),/Chat Skill explain/)
      assert.deepEqual(dialogue(request),phase === 2 ? ['question','ok','next'] : ['question'])
    } finally { await h.close() }
  }
})

test('P24 | native JSONL replay feeds installed trajectory and stats definitions',async t=>{
  const {project}=await import('./native-views.mjs')
  const llm=await mod('dsh-llm')
  const root=await mkdtemp(join(tmpdir(),'dsh-chat-p24-'))
  const h=await harness(root)
  try{
    const agent=await h.open('native-chat','standard')
    await h.ctx.agentPresets.select(agent,CHAT)
    h.adapter.nextAnswer='metered'
    ok(await h.send(agent,'你好'))
  }finally{await h.close()}
  const replay=await harness(root)
  t.after(replay.close)
  const agent=await replay.open('native-chat',CHAT,true)
  assert.equal(replay.ctx.agentPresets.presetForSession(agent.session),CHAT)
  ok(await replay.send(agent,'第二问'))
  const source=await readFile(new URL('../client/native-messages.js',import.meta.url),'utf8')
  const projectDemo=Function(source+';return nativeMessages()')()
  const messages=projectDemo({entries:agent.session.snapshotEvents().map(event=>({event}))})
  assert.deepEqual(messages.map(m=>m.role==='user'?m.content:m.blocks[0].text),['你好','ok','第二问','ok'])
  const view=project(agent.session.snapshotEvents(),llm)
  console.log('Native view replay',JSON.stringify(view.stats[0].metrics))
  assert.equal(view.trajectory.length,2)
  assert.equal(view.stats.length,2)
  assert.deepEqual(view.trajectory.map(row=>[row.request.status,row.node.blocks[0].text]),[['complete','ok'],['complete','ok']])
  assert.equal(view.stats[0].metrics.context,17)
  assert.equal(view.stats[0].metrics.output,4)
  assert.deepEqual(view.stats.map(row=>row.metrics.turn),[1,2])
})

test('P26 | event window appends, retries and settles without exposing non-display payloads',async()=>{
  const source=await readFile(new URL('../client/native-messages.js',import.meta.url),'utf8')
  const project=Function(source+';return nativeMessages()')()
  const live=(attemptId,text)=>({event:{type:'assistant/live-chunk',time:200,
    data:{turn:1,step:1,attemptId,chunk:{type:'text-delta',index:0,text}}}})
  const entries=[live('first','old')]
  project({revision:1,entries})
  const append=(revision,item)=>project({revision,change:{kind:'append',entries:[item]}})
  append(2,live('new','a'))
  const partial=append(3,live('new','b'))
  assert.equal(partial[0].blocks[0].text,'ab')
  const final=project({revision:4,change:{kind:'settle-assistant'},entries:[{event:{
    type:'assistant/message',surfaceOp:'append',time:800,data:{turn:1,step:1,message:{content:[
      {type:'reasoning',text:'分析',signature:'private'},{type:'tool-call',arguments:'private'},{type:'text',text:'done'}]},
      stream:[{type:'chunk',time:300,chunk:{type:'block-start',index:0}},{type:'chunk',time:500,chunk:{type:'block-end',index:0}}]}}}]})
  assert.deepEqual(final[0].blocks,[{type:'thinking',thinking:'分析',startedAt:300,endedAt:500},{type:'text',text:'done'}])
  assert.equal(final.length,1)
  assert.ok(!JSON.stringify(final).includes('private'))
})

test('P49 | switching models on a branch keeps the active question across replay',async t=>{
  const {branchGraph}=await import('../src/branch-model.mjs')
  const root=await mkdtemp(join(tmpdir(),'dsh-chat-p49-'))
  const sessionId='p49-native'
  let h=await harness(root,true)
  t.after(()=>h.close())
  let a=await h.open(sessionId)
  const graph=()=>branchGraph(a.session.snapshotEvents())
  ok(await h.send(a,'旧分支'))
  await h.ctx.get('dshChatDemo').branch.call({ctx:{invocation:{peer:{principal:{kind:'owner'}}}}},
    {sessionId,expected:graph().tip,op:'edit',target:graph().path[0],text:'新分支'})
  ok(await h.send(a,'新分支'))
  a.model.select({provider:'mock',model:'second'})
  const reason=await h.send(a,'你好')
  const events=a.session.snapshotEvents()
  const request=h.adapter.requests.at(-1)
  const follow=await h.send(a,'继续')
  assert.ok(events.some(e=>e.type==='user/message'&&e.data.source.kind==='model-selection'))
  ok(reason)
  assert.equal(request.model,'second')
  assert.deepEqual(dialogue(request),['新分支','ok','你好'])
  ok(follow)
  assert.deepEqual(dialogue(h.adapter.requests.at(-1)),['新分支','ok','你好','ok','继续'])
  await h.close()
  h=await harness(root,true)
  a=await h.open(sessionId,CHAT,true)
  a.model.select({provider:'mock',model:'mock'})
  ok(await h.send(a,'切回'))
  assert.deepEqual(dialogue(h.adapter.requests.at(-1)),['新分支','ok','你好','ok','继续','ok','切回'])
})

test('P27 | cursor, edit, mid-tree continuation and cold replay isolate model context',async t=>{
  const {branchGraph}=await import('../src/branch-model.mjs')
  const root=await mkdtemp(join(tmpdir(),'dsh-chat-p27-'))
  const sessionId='p27-native'
  let h=await harness(root,true)
  let a=await h.open(sessionId)
  const graph=()=>branchGraph(a.session.snapshotEvents())
  function gateway(){
    const api=h.ctx.get('dshChatDemo')
    return q=>api.branch.call({ctx:{invocation:{peer:{principal:{kind:'owner'}}}}},{sessionId,expected:graph().tip,...q})
  }
  let change=gateway()
  t.after(()=>h.close())
  ok(await h.send(a,'原始问题'))
  const original=graph().path
  ok(await h.send(a,'旧路径'))
  const oldTip=graph().tip
  await change({op:'edit',target:original[0],text:'修改后'})
  ok(await h.send(a,'修改后'))
  assert.deepEqual(dialogue(h.adapter.requests.at(-1)),['修改后'])
  const edited=graph().tip
  assert.equal(graph().children.get(null).length,2)
  await change({op:'select',target:original[1]})
  assert.deepEqual(graph().path,original)
  ok(await h.send(a,'新路径'))
  assert.deepEqual(dialogue(h.adapter.requests.at(-1)),['原始问题','ok','新路径'])
  assert.equal(graph().children.get(original[1]).length,2)
  await assert.rejects(change({op:'select',target:oldTip,expected:edited}))
  await change({op:'select',target:oldTip})
  await h.close()
  h=await harness(root,true)
  a=await h.open(sessionId,CHAT,true)
  assert.equal(graph().tip,oldTip)
  change=gateway()
  ok(await h.send(a,'重开'))
  assert.deepEqual(dialogue(h.adapter.requests.at(-1)),['原始问题','ok','旧路径','ok','重开'])
  await change({op:'select',target:original[0]})
  assert.deepEqual(graph().path,[original[0]])
  ok(await h.send(a,'补充'))
  assert.deepEqual(dialogue(h.adapter.requests.at(-1)),['原始问题','补充'])
  assert.ok(a.session.snapshotEvents().filter(e=>e.type==='plugin:dsh-chat/path').every(e=>e.ignorable===true))
})

test('P31 | custom Skill is active only for Chat, survives reload and retires on deletion',async t=>{
 const fs=await import('node:fs/promises')
 const root=await mkdtemp(join(tmpdir(),'chat-skill-'))
 const previous=process.env.DSH_HOME
 process.env.DSH_HOME=join(root,'home')
 t.after(async()=>{if(previous===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=previous;await fs.rm(root,{recursive:true,force:true})})
 const h=await harness(undefined,true)
 t.after(h.close)
 const api=h.ctx.get('dshChatDemo')
 const call=q=>api.settings.call({ctx:{invocation:{peer:{principal:{kind:'owner'}}}}},q)
 assert.ok((await call({op:'add',id:'translate',text:'拒绝覆盖'})).error)
 assert.ok((await call({op:'remove',id:'explain'})).error)
 assert.ok((await call({op:'directory',path:'../bad'})).error)
 assert.ok((await call({op:'add',id:'brief',text:'压缩为一句话。'})).skills.some(x=>x.id==='brief'))
 const {chatSettings}=await import('../src/settings.mjs')
 assert.equal(chatSettings({}).find('brief').text,'压缩为一句话。')
 const chat=await h.open('custom-skill')
 ok(await h.send(chat,'#chat:brief\n总结这段文字'))
 assert.match(prompt(h.adapter.requests.at(-1)),/压缩为一句话/)
 assert.equal(dialogue(h.adapter.requests.at(-1)).at(-1),'总结这段文字')
 ok(await h.send(chat,'继续'))
 assert.match(prompt(h.adapter.requests.at(-1)),/Chat Skill brief/)
 const work=await h.open('not-chat','standard')
 ok(await h.send(work,'正常'))
 assert.doesNotMatch(prompt(h.adapter.requests.at(-1)),/压缩为一句话/)
 await call({op:'remove',id:'brief'})
 ok(await h.send(chat,'普通问题'))
 assert.doesNotMatch(prompt(h.adapter.requests.at(-1)),/Chat Skill brief/)
})

test('P34 | real Chat JSONL replays scoped attachment cards and file calls, not their arguments or results',async t=>{
 const fs=await import('node:fs/promises')
 const root=await mkdtemp(join(tmpdir(),'chat-p34-'))
 const base=join(root,'session')
 let h=await harness(base,true)
 t.after(async()=>{await h.close();await fs.rm(root,{recursive:true,force:true})})
 const id='file-turn'
 let a=await h.open(id)
 h.ctx.provide('workspaceRegistry',{get:w=>w==='W'?{path:root,sessionIds:[id]}:undefined})
 const api=h.ctx.get('dshChatDemo')
 const pool=q=>api.pool.call({ctx:{invocation:{peer:{principal:{kind:'owner'}}}}},{workspace:'W',...q})
 const put=(name,text)=>pool({op:'put',chat:true,name,data:Buffer.from(text).toString('base64')})
 const docs=[await put('读我.txt','PRIVATE_TEST_CONTENT'),await put('列表.txt','a\na\nb'),await put('错误.json','not-json')]
 const locations=docs.map(d=>d.location)
 const text=['处理附件',...docs.map(d=>'['+d.name+'](attach://'+d.location+' "'+d.name+'")')].join('\n\n')
 const normal=h.adapter.stream.bind(h.adapter)
 let once=false
 h.adapter.stream=async function*(options){
   if(!options.tools||once)return yield* normal(options)
   once=true
   for(const [index,operation] of [null,'dedupe_lines','format_json'].entries()){
     const name=operation?'process_attachment':'read_attachment'
     const args=JSON.stringify({address:'attach://'+locations[index],...operation?{operation}:{}})
     yield {type:'block-start',index,blockType:'tool-call'}
     yield {type:'block-end',index,block:{type:'tool-call',id:'call'+index,name,arguments:args}}
   }
   yield {type:'finish',reason:{kind:'tool-calls'}}
 }
 await pool({op:'grant',sessionId:id,text,locations})
 ok(await h.send(a,text))
 assert.ok(once)
 const source=await readFile(new URL('../client/native-messages.js',import.meta.url),'utf8')
 function check(){
   const events=a.session.snapshotEvents()
   const calls=events.filter(e=>e.type==='tool/call')
   const rows=events.filter(e=>e.type==='tool/result')
   assert.deepEqual(calls.map(e=>e.data.name),['read_attachment','process_attachment','process_attachment'])
   assert.deepEqual(rows.map(e=>e.data.message.isError),[false,false,true])
   assert.ok(rows.every((e,i)=>e.surfaceOp==='append'&&e.sourceEventSeqs[0]===calls[i].seq&&e.data.message.toolCallId===calls[i].data.callId))
   assert.ok(rows[2].data.error.reason===rows[2].data.message.content[0].text)
   assert.equal(events.filter(e=>e.type==='step/start').length,2)
   assert.doesNotMatch(JSON.stringify(events),/PRIVATE_TEST_CONTENT|plugin:dsh-chat\/(tool|skill)/)
   const project=Function(source+';return nativeMessages()')()
   const messages=project({entries:events.map(event=>({event}))})
   assert.deepEqual(messages[0].locations,locations)
   assert.deepEqual(messages[1].calls.map(c=>[c.name,c.status]),[['读我.txt','done'],['列表.txt','done'],['错误.json','failed']])
   assert.equal(messages.length,2)
   assert.equal(messages[1].calls[2].error,rows[2].data.error.reason)
   assert.equal(messages[1].calls[1].operation,'dedupe_lines')
 }
 check()
 await h.close()
 h=await harness(base,true)
 a=await h.open(id,CHAT,true)
 check()
 const {project}=await import('./native-views.mjs')
 const view=project(a.session.snapshotEvents(),await mod('dsh-llm'))
 assert.equal(view.stats[0].metrics.toolErrors,1)
 assert.ok(view.stats[0].metrics.tool>=0)
 assert.equal(view.tools[2].root.isError,true)
 assert.match(view.tools[2].root.error.reason,/无法完整处理/)
 ok(await h.send(a,'谢谢'))
 assert.doesNotMatch(JSON.stringify(h.adapter.requests.at(-1)),/PRIVATE_TEST_CONTENT|toolCallId/)
})

test('P35 | native Chat can export a new file with no input, without modifying the original',async t=>{
 const fs=await import('node:fs/promises')
 const root=await mkdtemp(join(tmpdir(),'chat-p35-'))
 t.after(()=>fs.rm(root,{recursive:true,force:true}))
 const h=await harness(undefined,true)
 t.after(h.close)
 const id='export-text',a=await h.open(id)
 const dir={id:'W',sessionIds:[id],path:root}
 h.ctx.provide('workspaceRegistry',{list:()=>[dir],get:w=>w==='W'?dir:undefined})
 await fs.writeFile(join(root,'摘要.md'),'原件')
 const normal=h.adapter.stream.bind(h.adapter)
 let calls=0
 h.adapter.stream=async function*(options){
   for(const m of options.messages.filter(m=>m.role==='system'))
     assert.doesNotMatch(m.content[0].text,/纯对话助手|无法读取工作区/)
   if(!options.tools)return yield* normal(options)
   assert.deepEqual(options.tools.map(t=>t.name),options.messages.findLast(m=>m.role==='user').content[0].text.includes('摘要.md')?['create_file','skill']:['create_file'])
   assert.match(prompt(options),/create_file/)
   if(!options.messages.at(-1).content[0].text.includes('生成一个 Markdown'))return yield* normal(options)
   calls++
   yield {type:'block-start',index:0,blockType:'tool-call'}
   yield {type:'block-end',index:0,block:{type:'tool-call',id:'create',name:'create_file',arguments:JSON.stringify({name:'摘要.md',content:'# 新内容'})}}
   yield {type:'finish',reason:{kind:'tool-calls'}}
 }
 ok(await h.send(a,'你能做什么？'))
 assert.equal(calls,0)
 ok(await h.send(a,'请生成一个 Markdown 文件，命名为摘要.md'))
 assert.equal(calls,1)
 const events=a.session.snapshotEvents()
 const body=events.findLast(e=>e.type==='assistant/message').data.message.content.map(b=>b.text).join('')
 const location=body.match(/attach:\/\/([a-f0-9]{64}\/content.md)/)?.[1]
 assert.ok(location,body)
 assert.equal(await fs.readFile(join(root,'.dsh','attachments','v1',location),'utf8'),'# 新内容')
 assert.equal(await fs.readFile(join(root,'摘要.md'),'utf8'),'原件')
 assert.deepEqual(await fs.readdir(join(root,'.dsh','chat')),[])
 assert.deepEqual(events.filter(e=>e.type==='tool/call').map(e=>e.data.name),['create_file'])
 assert.deepEqual(events.filter(e=>e.type==='tool/result').map(e=>e.data.message.isError),[false])
 assert.doesNotMatch(JSON.stringify(events),/# 新内容/)
 ok(await h.send(a,'谢谢'))
 assert.equal(calls,1)
})

test('P36 | stable tool list across turns and skills; discovery never stages a file',async t=>{
 const fs=await import('node:fs/promises')
 const root=await mkdtemp(join(tmpdir(),'chat-discovery-'))
 t.after(()=>fs.rm(root,{recursive:true,force:true}))
 const h=await harness(undefined,true)
 t.after(h.close)
 h.adapter.inHistory=true
 const id='tool-visibility',a=await h.open(id)
 const dir={id:'W',sessionIds:[id],path:root}
 h.ctx.provide('workspaceRegistry',{list:()=>[dir],get:w=>w==='W'?dir:undefined})
 const normal=h.adapter.stream.bind(h.adapter)
 let visible=0,denied=0
 h.adapter.stream=async function*(o){
   if(o.messages.at(-1).role==='tool'){
     const reply=o.messages.at(-1)
     assert.ok(reply.isError)
     assert.match(reply.content[0].text,/没有写入/)
     denied++
     return yield* normal(o)
   }
   assert.deepEqual(o.tools?.map(t=>t.name),['create_file'])
   const sys=o.messages.findLast(m=>m.role==='system').content[0].text
   assert.match(sys,/已提供 create_file/)
   if(visible>=queries.findIndex(q=>q.startsWith('#chat:')))assert.match(sys,/教学方式/)
   visible++
   yield {type:'block-start',index:0,blockType:'tool-call'}
   yield {type:'block-end',index:0,block:{type:'tool-call',id:'unexpected',name:'create_file',
     arguments:JSON.stringify({name:'unrequested.md',content:'NOT_AUTHORIZED'})}}
   yield {type:'finish',reason:{kind:'tool-calls'}}
 }
 const queries=['你有哪些工具？','create_file 工具有吗','有文件生成工具吗？','#chat:explain\n可以生成文件吗？','请勿创建文件','怎么创建文件？','Do you have a create_file tool?']
 for(const q of queries)ok(await h.send(a,q))
 assert.equal(visible,queries.length)
 assert.equal(denied,queries.length)
 assert.deepEqual(await fs.readdir(root),[])
 assert.ok(!a.session.snapshotEvents().some(e=>e.type==='plugin:dsh-chat/tool'))
})

test('P37 | multiple outputs survive JSONL replay; a claimed link is not an output',async t=>{
 const fs=await import('node:fs/promises')
 const root=await mkdtemp(join(tmpdir(),'chat-results-'))
 t.after(()=>fs.rm(root,{recursive:true,force:true}))
 const base=join(root,'session')
 let h=await harness(base,true)
 t.after(()=>h.close())
 const id='multi-export'
 let a=await h.open(id)
 const dir={id:'W',sessionIds:[id],path:root}
 h.ctx.provide('workspaceRegistry',{list:()=>[dir],get:()=>dir})
 let invoked=false
 h.adapter.stream=async function*(o){
   if(!invoked){
     invoked=true
     for(const [index,name] of ['报告.txt','记录.md','../invalid.md'].entries()){
       yield {type:'block-start',index,blockType:'tool-call'}
       yield {type:'block-end',index,block:{type:'tool-call',id:'save'+index,name:'create_file',arguments:JSON.stringify({name,content:'sample-'+index})}}
     }
     return yield {type:'finish',reason:{kind:'tool-calls'}}
   }
   const text='[引用](attach://'+'b'.repeat(64)+'/content.md)'
   yield {type:'block-start',index:0,blockType:'text'}
   yield {type:'text-delta',index:0,text}
   yield {type:'block-end',index:0,block:{type:'text',text}}
   yield {type:'finish',reason:{kind:'stop'}}
 }
 ok(await h.send(a,'生成两份文件'))
 const source=await readFile(new URL('../client/native-messages.js',import.meta.url),'utf8')
 function check(){
   const events=a.session.snapshotEvents()
   const project=Function(source+';return nativeMessages()')()
   const answer=project({entries:events.map(event=>({event}))}).at(-1)
   assert.deepEqual(answer.outputs.map(x=>x.name),['报告.txt','记录.md'])
   assert.equal(answer.blocks.length,1)
   assert.match(answer.blocks[0].text,/^\[引用\]/)
   assert.doesNotMatch(JSON.stringify(events),/sample-[012]/)
 }
 check()
 await h.close()
 h=await harness(base,true)
 a=await h.open(id,CHAT,true)
 check()
})

test('P41 | Chat skill calls are scoped and paired in native Work views after reload',async t=>{
 const fs=await import('node:fs/promises')
 const root=await mkdtemp(join(tmpdir(),'chat-p41-'))
 const base=join(root,'sessions'),id='skill-events'
 let h=await harness(base,true)
 t.after(async()=>{await h.close();await fs.rm(root,{recursive:true,force:true})})
 let a=await h.open(id)
 const dir={id:'W',sessionIds:[id],path:root}
 h.ctx.provide('workspaceRegistry',{list:()=>[dir],get:()=>dir})
 const normal=h.adapter.stream.bind(h.adapter)
 let invoked=false
 h.adapter.stream=async function*(o){
   const skill=o.tools?.find(t=>t.name==='skill')
   if(invoked){
     assert.equal(skill,undefined)
     assert.doesNotMatch(JSON.stringify(o),/external-secret/)
     return yield* normal(o)
   }
   assert.deepEqual(skill.parameters.properties.name.enum,['chat-office','chat-summary'])
   assert.doesNotMatch(JSON.stringify(o),/不要猜测身份数据/)
   invoked=true
   for(const [index,name] of ['external','chat-office','chat-summary'].entries()){
     yield {type:'block-start',index,blockType:'tool-call'}
     yield {type:'block-end',index,block:{type:'tool-call',id:'s'+index,name:'skill',arguments:JSON.stringify({name})}}
   }
   yield {type:'finish',reason:{kind:'tool-calls'}}
 }
 ok(await h.send(a,'总结文档'))
 assert.ok(invoked)
 assert.match(JSON.stringify(h.adapter.requests.at(-1)),/不要猜测身份数据/)
 ok(await h.send(a,'谢谢'))
 assert.doesNotMatch(JSON.stringify(h.adapter.requests.at(-1)),/toolCallId|不要猜测身份数据/)
 await h.close()
 h=await harness(base,true)
 a=await h.open(id,CHAT,true)
 const events=a.session.snapshotEvents()
 assert.doesNotMatch(JSON.stringify(events),/skill-invocation|external-secret|plugin:dsh-chat\/skill/)
 const {project}=await import('./native-views.mjs')
 const view=project(events,await mod('dsh-llm'))
 const {tools,toolErrors,calls}=view.stats[0].metrics
 assert.deepEqual(tools,[{name:'skill',count:3}])
 assert.deepEqual(view.turns[0].tools,tools)
 assert.equal(view.turns[0].toolErrors,1)
 assert.equal(toolErrors,1)
 assert.deepEqual(calls.map(c=>c.hint),[null,'chat-office','chat-summary'])
 assert.deepEqual(view.tools.map(t=>[t.root.call.name,t.root.isError]),[['skill',true],['skill',false],['skill',false]])
 assert.match(view.tools[0].root.error.reason,/本轮可用/)
 const source=await readFile(new URL('../client/native-messages.js',import.meta.url),'utf8')
 const reply=Function(source+';return nativeMessages()')()({entries:events.map(event=>({event}))})[1]
 assert.deepEqual(reply.calls.map(c=>[c.skill,c.status]),[[true,'failed'],[true,'done'],[true,'done']])
})

test('P45 | Work keeps the Markdown in its native log, resolves the destination only in model input',async t=>{
  const h=await harness()
  t.after(h.close)
  const work=await h.open('pool-work','standard')
  const loc='a'.repeat(64)+'/content.docx'
  const md='[空表.docx](attach://'+loc+' "空表.docx")'
  const body='@readme.txt '+md+' '+String.fromCharCode(96)+md+String.fromCharCode(96)
  ok(await h.send(work,body))
  const record=work.session.snapshotEvents().find(e=>e.type==='user/message')
  assert.equal(record.data.content[0].text,body)
  const request=h.adapter.requests[0]
  assert.equal(request.messages.find(m=>m.role==='user'&&m.source.kind==='user').content[0].text,body.replace('attach://','.dsh/attachments/v1/'))
  assert.equal(h.adapter.requests.length,1)
  assert.ok(request.tools.some(tool=>tool.name==='probe'))
  ok(await h.send(work,'继续'))
  assert.ok(dialogue(h.adapter.requests[1]).includes(body.replace('attach://','.dsh/attachments/v1/')))
})

test('P49 | web_search is a one-turn opt-in and records native results',async t=>{
  const h=await harness(undefined,true)
  t.after(h.close)
  const id='opt-in',a=await h.open(id)
  const dir={id:'W',sessionIds:[id]}
  h.ctx.provide('workspaceRegistry',{list:()=>[dir],get:w=>w==='W'?dir:undefined})
  const queries=[]
  h.ctx.provide('web',{async search(q,signal){
    signal.throwIfAborted()
    queries.push(q)
    return {sources:[{url:'https://example.org/',title:'Example',snippet:'public result'},{url:'file:///private'}]}
  }})
  const api=h.ctx.get('dshChatDemo')
  const grant=text=>api.pool.call({ctx:{invocation:{peer:{principal:{kind:'owner'}}}}},
    {op:'search',sessionId:id,workspace:'W',text})
  const normal=h.adapter.stream.bind(h.adapter),offered=[]
  let sourced=false
  h.adapter.stream=async function*(o){
    const last=o.messages.at(-1)
    if(last.role==='tool'){
      assert.equal(last.isError,false)
      assert.match(last.content[0].text,/public result/)
      assert.doesNotMatch(last.content[0].text,/file:\/\//)
      sourced=true
    }else{
      const search=o.tools?.some(t=>t.name==='web_search')??false
      offered.push(search)
      if(search){
        assert.doesNotMatch(prompt(o),/运行命令或联网/)
        yield {type:'block-start',index:0,blockType:'tool-call'}
        yield {type:'block-end',index:0,block:{type:'tool-call',id:'s1',name:'web_search',arguments:'{"queries":["DSH NEXT"]}'}}
        yield {type:'finish',reason:{kind:'tool-calls'}}
        return
      }
    }
    yield* normal(o)
  }
  ok(await h.send(a,'查一下'))
  await grant('查一下')
  ok(await h.send(a,'查一下'))
  ok(await h.send(a,'查一下'))
  const log=a.session.snapshotEvents()
  const call=log.find(e=>e.type==='tool/call'&&e.data.name==='web_search')
  assert.ok(call&&log.some(e=>e.type==='tool/result'&&e.data.message.toolCallId===call.data.callId))
  assert.deepEqual(offered,[false,true,false])
  assert.equal(queries.length,1)
  assert.equal(queries[0].query,'DSH NEXT')
  assert.equal(queries[0].llmProvider,'mock')
  assert.ok(sourced)
})

test('Chinese guide: Work unaffected, no workspace fallback, no cross-turn persistence',async t=>{
 const h=await harness()
 t.after(h.close)
 const chat=await h.open('zh-plain')
 const work=await h.open('zh-normal','standard')
 const q='请润色：这项修改缩短了时间和错误率。'
 ok(await h.send(work,q))
 assert.doesNotMatch(prompt(h.adapter.requests.at(-1)),/中文回复直接回应问题|中文表达审校/)
 ok(await h.send(chat,q))
 const request=h.adapter.requests.at(-1)
 assert.match(prompt(request),/中文表达审校/)
 assert.equal(request.messages.at(-1).content[0].text,q)
 assert.equal(request.tools,undefined)
 assert.doesNotMatch(JSON.stringify(chat.session.snapshotEvents().filter(e=>e.type==='system/message')),/中文表达审校/)
 ok(await h.send(chat,'你好'))
 assert.match(prompt(h.adapter.requests.at(-1)),/中文回复直接回应问题/)
 assert.doesNotMatch(prompt(h.adapter.requests.at(-1)),/中文表达审校/)
 ok(await h.send(chat,'#chat:chat-zh-audit\n这段话怎么样'))
 assert.equal(prompt(h.adapter.requests.at(-1)).split('中文表达审校').length,2)
 ok(await h.send(chat,'#chat:off\n你好'))
 assert.doesNotMatch(h.adapter.requests.at(-1).messages.findLast(m=>m.role==='system').content[0].text,/中文表达审校/)
})
test('Chinese audit: native workspace skill can be called once, next turn stays light',async t=>{
 const fs=await import('node:fs/promises')
 const root=await mkdtemp(join(tmpdir(),'chat-zh-'))
 const id='zh-audit'
 const h=await harness(join(root,'sessions'),true)
 t.after(async()=>{await h.close();await fs.rm(root,{recursive:true,force:true})})
 const a=await h.open(id)
 const dir={id:'W',sessionIds:[id],path:root}
 h.ctx.provide('workspaceRegistry',{list:()=>[dir],get:()=>dir})
 const normal=h.adapter.stream.bind(h.adapter)
 let calls=0
 h.adapter.stream=async function*(o){
   const skill=o.tools?.find(t=>t.name==='skill')
   if(!skill)return yield* normal(o)
   assert.deepEqual(skill.parameters.properties.name.enum,['chat-zh-audit'])
   assert.doesNotMatch(prompt(o),/中文表达审校/)
   calls++
   yield {type:'block-start',index:0,blockType:'tool-call'}
   yield {type:'block-end',index:0,block:{type:'tool-call',id:'zh',name:'skill',arguments:JSON.stringify({name:'chat-zh-audit'})}}
   yield {type:'finish',reason:{kind:'tool-calls'}}
 }
 ok(await h.send(a,'帮我去掉 AI 味：这个方案很不错。'))
 assert.equal(calls,1)
 assert.match(h.adapter.requests.at(-1).messages.find(m=>m.role==='tool').content[0].text,/中文表达审校/)
 assert.ok(a.session.snapshotEvents().some(e=>e.type==='tool/call'&&e.data.name==='skill'))
 ok(await h.send(a,'谢谢'))
 assert.equal(calls,1)
 assert.match(prompt(h.adapter.requests.at(-1)),/中文回复直接回应问题/)
 assert.doesNotMatch(JSON.stringify(h.adapter.requests.at(-1)),/中文表达审校|chat-zh-audit/)
})

test('Native stats | only effective Chat loads are counted, survive JSONL, no extra model steps',async t=>{
 const fs=await import('node:fs/promises')
 const root=await mkdtemp(join(tmpdir(),'dsh-chat-stats-'))
 const storage=join(root,'log')
 let h=await harness(storage,true)
 t.after(async()=>{await h.close();await fs.rm(root,{recursive:true,force:true})})
 const {project}=await import('./native-views.mjs')
 const llm=await mod('dsh-llm')
 const w={id:'W',path:root,sessionIds:['stats-w']}
 h.ctx.provide('workspaceRegistry',{list:()=>[w],get:()=>w})
 const a=await h.open('stats-w')
 const b=await h.open('stats-p')
 ok(await h.send(a,'#chat:translate\nhello'))
 ok(await h.send(a,'bye'))
 ok(await h.send(a,'#chat:off\n总结文档'))
 ok(await h.send(b,'请去掉 AI 味：效率得到极大提升。'))
 ok(await h.send(b,'谢谢'))
 assert.equal(h.adapter.requests.length,5)
 function verify(agent,want){
   const events=agent.session.snapshotEvents()
   assert.equal(events.filter(e=>e.type==='tool/call'||e.type==='tool/result').length,0)
   const {turns}=project(events,llm)
   assert.deepEqual(turns.map(t=>t.tools),want.map(s=>s?[{name:'skill',count:1}]:[]))
   assert.deepEqual(turns.map(t=>t.steps.flatMap(s=>s.calls.map(x=>x.hint))),want.map(s=>s?[s]:[]))
 }
 verify(a,['translate','translate',null])
 verify(b,['chat-zh-audit',null])
 await h.close()
 h=await harness(storage,true)
 verify(await h.open('stats-w',CHAT,true),['translate','translate',null])
 verify(await h.open('stats-p',CHAT,true),['chat-zh-audit',null])
})

test('Chat skills | real candidate metadata, no fake call if model answers directly',async t=>{
 const h=await harness(undefined,true)
 t.after(h.close)
 const id='candidate-only',a=await h.open(id)
 const w={id:'W',sessionIds:[id]}
 h.ctx.provide('workspaceRegistry',{list:()=>[w],get:()=>w})
 ok(await h.send(a,'请去掉 AI 味，只给我改稿：我们推出了全新方案。'))
 const request=h.adapter.requests.at(-1)
 const tool=request.tools.find(item=>item.name==='skill')
 assert.deepEqual(tool.parameters.properties.name.enum,['chat-zh-audit'])
 assert.match(tool.description,/去 AI 味/)
 assert.match(prompt(request),/先调用 skill/)
 assert.doesNotMatch(prompt(request),/中文表达审校/)
 assert.equal(a.session.snapshotEvents().filter(e=>e.type==='tool/call'||e.type==='plugin:dsh-chat/skill').length,0)
 ok(await h.send(a,'你好'))
 assert.equal(h.adapter.requests.at(-1).tools.some(t=>t.name==='skill'),false)
})
