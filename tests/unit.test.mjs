import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chatStream, promptFor, restorePrompt, splitInput } from '../src/policy.mjs'
import { lookup } from '../src/skills.mjs'
import { apply } from '../src/preset.mjs'
import { retryBody } from '../src/history.mjs'

const user = text => ({ id:'q1', role:'user', source:{kind:'user'}, content:[{type:'text',text}] })
const prompt = text => ({ role:'system', source:{kind:'system-prompt'}, content:[{type:'text',text}] })
const binding = { sessionId:'chat', userId:'q1', body:'question', system:promptFor('off') }
const request = { sessionId:'chat', messages:[prompt(binding.system),user('question')] }
const end = {type:'finish',reason:{kind:'stop'}}
const collect = stream => Array.fromAsync(stream)

test('Selection is explicit and cannot resolve paths, unknown IDs, or host skills',()=>{
  assert.deepEqual(splitInput(user('#chat:explain\r\n问题')), {body:'问题', system:promptFor('explain')})
  assert.equal(splitInput(user('quote\n#chat:translate')).system,undefined)
  for (const id of ['../explain','file:///foo','external','constructor','__proto__','*','']) {
    assert.throws(()=>splitInput(user('#chat:' + id + '\nquestion')),/DSH_CHAT/)
  }
  assert.throws(()=>splitInput(user('#chat:explain')), /DSH_CHAT/)
  assert.throws(()=>splitInput({...user('x'),content:[{type:'file'}]}), /DSH_CHAT/)
  assert.ok(Object.isFrozen(lookup('explain')))
})

test('Restore rejects unknown or changed skill versions',()=>{
  const session = value => ({snapshotEvents:()=>[{type:'system/message',data:{message:prompt(value)}}]})
  const system = promptFor('translate')
  assert.equal(restorePrompt(session(system)), system)
  assert.throws(()=>restorePrompt(session(system+'changed')), /DSH_CHAT/)
  const active = promptFor('off')
  assert.equal(restorePrompt({
    snapshotEvents:()=>[
      {type:'system/message',data:{message:prompt(active)}},
      {type:'system/message',data:{message:prompt(system)}},
      {type:'system/message',data:{message:{...prompt(''), content:[]}}},
    ],
    surface:{nodes:[0,2]},
  }), active)
})

test('Retry cannot introduce text, reuse a hidden turn, or consume a foreign source',()=>{
  const retry = { role:'user', source:{kind:'retry'}, content:[] }
  const log = [
    {type:'turn/start',data:{turn:1}},
    {type:'user/message',data:user('original'),seq:1,surfaceOp:'append'},
    {type:'assistant/attempt',data:{turn:1}},
    {type:'turn/end',data:{turn:1,reason:{kind:'error',error:{code:'SERVER'}}}},
  ]
  const session = { snapshotEvents:()=>log, surface:{nodes:[1]} }
  assert.equal(retryBody(session,retry),'original')
  assert.throws(()=>retryBody(session,{...retry,content:user('extra').content}),/DSH_CHAT/)
  assert.throws(()=>retryBody({...session,surface:{nodes:[]}},retry),/DSH_CHAT/)
  log[1].data.source.kind = 'runtime-context'
  assert.throws(()=>retryBody(session,retry),/DSH_CHAT/)
})

test('Unexpected input never reaches the provider', async ()=>{
  let calls = 0
  const add = (role,type) => ({messages:[request.messages[0],{role,content:[{type}]},user('question')]})
  for (const patch of [
    {tools:[{name:'deepseek_read_url'}]}, {toolHistory:{tools:[],updates:[{}]}},
    {sessionId:'work'}, {system:'work'}, add('user','file'), add('developer','text'),
    add('tool','text'), add('assistant','tool-call'), {messages:[prompt('arbitrary'),user('question')]},
    {messages:[prompt(binding.system),user('changed')]},
  ]) await assert.rejects(collect(chatStream({...request,...patch},binding,()=>{calls++;return [end]})),/DSH_CHAT/)
  assert.equal(calls,0)
})

test('Reject unknown and tool-bearing stream frames at every boundary',async()=>{
  for(const frame of [
    {type:'block-start',blockType:'tool-call'}, {type:'tool-call-delta'},
    {type:'block-end',block:{type:'tool-call'}}, {type:'finish',reason:{kind:'tool-calls'}},
    {type:'new-command'},
  ]) await assert.rejects(collect(chatStream(request,binding,()=>[frame,end])),/DSH_CHAT/)
  await assert.rejects(collect(chatStream(request,binding,()=>[])), /DSH_CHAT/)
  await assert.rejects(collect(chatStream(request,binding,()=>[end,end])), /DSH_CHAT/)
})

test('Pass reasoning, text, usage and stop through without mutating the frames',async()=>{
  const frames = ['reasoning','text'].flatMap((type,index)=>[
    {type:'block-start',blockType:type,index}, {type:type+'-delta',text:'a',index},
    {type:'block-end',block:{type,text:'a'},index}
  ]).concat({type:'usage',usage:{}},end)
  assert.deepEqual(await collect(chatStream(request,binding,()=>frames)),frames)
})

test('A blank or reasoning-only response becomes a recoverable failure, preserving the stream',async()=>{
  for (const frame of [
    {type:'reasoning-delta',index:0,text:'thought'},
    {type:'text-delta',index:0,text:'  '},
  ]) {
    const result = await collect(chatStream(request,binding,()=>[frame,end]))
    assert.equal(result[0],frame)
    assert.equal(result[1].reason.failure.code,'EMPTY_RESPONSE')
    assert.equal(end.reason.kind,'stop')
  }
})

test('Preset requires an empty inherited tool list and installs a final denial guard',()=>{
  const dispose = []
  const stub = ()=>()=>{}
  let guard
  apply({ effect:fn=>dispose.push(fn()), tools:{
    setExecutor(executor){
      assert.deepEqual(executor.describe([]),{schemas:[]})
      assert.throws(()=>executor.describe([{name:'outside'}]),/额外工具/)
      return stub()
    },
    restrict(filter){assert.deepEqual(filter.allow,[]);return stub()},
    guard(fn){guard=fn;return stub()}
  },systemPrompt:{suppressRuntimeContext:stub,context:stub,section:stub,getSectionOrder:()=>0,getContextOrder:()=>0} })
  assert.match(guard({}), /禁止/)
  for (const fn of dispose.reverse()) fn()
})

test('P35 | legacy base and exact skills migrate without accepting changed instructions',async()=>{
  const {currentPrompt,refreshPrompts,checkHistory}=await import('../src/policy.mjs')
  const old='你是一个纯对话助手。根据对话内容回答问题。你无法读取工作区、使用工具、访问网络或执行操作。不要声称已执行这些操作。'
  const active=promptFor('off'),skill=promptFor('translate'),prior=old+skill.slice(active.length)
  assert.match(active,/处理.*附件/)
  assert.doesNotMatch(active,/纯对话助手|无法读取工作区/)
  assert.equal(currentPrompt(prior),skill)
  assert.equal(restorePrompt({snapshotEvents:()=>[{type:'system/message',data:{message:prompt(old)}}]}),active)
  const input={messages:[prompt(old),user(old),prompt(prior)]}
  assert.equal(checkHistory(input.messages),skill)
  assert.deepEqual(refreshPrompts(input).messages.map(m=>m.content[0].text),[active,old,skill])
  assert.equal(input.messages[0].content[0].text,old)
  assert.throws(()=>currentPrompt(prior+'!'),/DSH_CHAT/)
  assert.throws(()=>checkHistory([prompt(old+'!')]),/DSH_CHAT/)
})

test('P49 | model notices are not questions, foreign tails still fail',async()=>{
  const {branchOptions}=await import('../src/branch-host.mjs')
  const {chatDialogue}=await import('../src/history.mjs')
  const question=user('你好'),other={...question,id:'q2'}
  const session={snapshotEvents:()=>[
    {type:'plugin:dsh-chat/path',ignorable:true,data:{v:1,tip:null}},
    {type:'user/message',surfaceOp:'append',data:question}
  ]}
  const notice={...other,source:{kind:'model-selection',form:'notice'}}
  assert.deepEqual(chatDialogue([question,notice]),[question])
  for(const tail of [other,{...other,source:{kind:'model-selection'}},{...other,source:{kind:'runtime-context',form:'notice'}}])
    assert.throws(()=>branchOptions(session,{messages:chatDialogue([question,tail])}),/分支末尾/)
})
