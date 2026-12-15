import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import * as plugin from '../src/host.mjs'

// Two real DSH contexts joined by an in-memory carrier. No saved profile,
// network adapter, startup credentials or user-selected model is accessed.
const root = resolve(process.env.DSH_DEMO_TEST_ROOT || process.env.DSH_TEST_ROOT || '.')
const req = createRequire(join(root,'package.json'))
const runtime = name => import(pathToFileURL(req.resolve('@deepseek-ai/'+name)))
const {Context} = await runtime('cordis')
const {default:Registry} = await runtime('dsh-typert-registry')
const {default:Gateway} = await runtime('dsh-api-gateway')
const Client = await runtime('dsh-api-gateway/client')
const {default:Llm,LlmAdapter} = await runtime('dsh-llm')
const source = await readFile(new URL('../client/demo-rpc.js',import.meta.url),'utf8')
const mountDemoRPC = Function(source+'\nreturn mountDemoRPC')()
const secret = 'test-only-secret-never-return'
const base = {provider:'subscription',model:'first',reasoningEffort:'high'}
const params = {...base,messages:[{role:'user',content:'hello'}]}
const consume = stream => Array.fromAsync(stream)

class Fake extends LlmAdapter {
  requests = []
  async listModels(provider) {
    return [{provider,id:'first',name:'First',description:secret}]
  }
  async resolveModel(provider,id) {
    return {provider,id,name:'First',description:secret,inputModalities:provider==='subscription'?['text','image']:['text'],
      reasoning:{efforts:[{id:'high',name:'High',description:secret},
        ...(provider==='third-party' ? [{id:'off',name:'Off'}] : [])]}}
  }
  async *stream(options) {
    this.requests.push(options)
    const value = options.messages.at(-1).content[0].text
    if (value === 'fail') throw Error(secret)
    if (value === 'tool') {
      yield {type:'block-start',blockType:'tool-call',index:0}
      throw Error('unexpected continuation')
    }
    if (value === 'cancel') {
      this.waiting.resolve()
      await new Promise(resolve => options.signal.addEventListener('abort', resolve, {once:true}))
      return
    }
    if (value === 'hello' && options.reasoningEffort !== 'off') {
      yield {type:'block-start',blockType:'reasoning',index:0}
      yield {type:'reasoning-delta',index:0,text:'think',signature:secret}
      yield {type:'block-end',index:0,block:{type:'reasoning',text:'think',signature:secret}}
    }
    yield {type:'block-start',blockType:'text',index:1}
    yield {type:'text-delta',index:1,text:'a'}
    yield {type:'text-delta',index:1,text:'b'}
    yield {type:'block-end',index:1,block:{type:'text',text:'abc'}}
    yield {type:'finish',reason:{kind:'stop'},replayState:{secret}}
  }
}

async function setup(t) {
  const host = new Context()
  const client = new Context()
  t.after(async () => { await client.fiber.dispose(); await host.fiber.dispose() })
  await host.plugin(Registry)
  await host.plugin(Llm)
  host.provide('remoteAccess',{decide:()=>({kind:'allow'})})
  await host.plugin(Gateway)
  const adapter = new Fake()
  host.llm.registerAdapter(['subscription','third-party'],adapter)
  host.provide('agentDefaultModel',{currentSelection:()=>({...base,key:secret})})
  for (const key of plugin.inject) if(!host.get(key)) host.provide(key,{})
  await host.plugin(plugin)
  assert.ok(host.get('dshChatDemo'))
  const peer = {signal:new AbortController().signal,principal:{kind:'owner'}}
  const envelope = (endpoint,payload,signal) => {
    const [namespace,method] = endpoint.split('/')
    return {namespace,method,args:structuredClone(payload.args),peer,signal}
  }
  await client.plugin(Registry)
  client.provide('connection',{interactions:'none', rpc:{
    async call(path,endpoint,payload,signal) {
      assert.equal(path,'/api')
      return {ok:true,value:await host.typertGateway.invoke(envelope(endpoint,payload,signal))}
    },
    async *open(path,endpoint,payload,signal) {
      assert.equal(path,'/api')
      yield* await host.typertGateway.stream(envelope(endpoint,payload,signal))
    },
  }})
  await client.plugin(Client)
  let rpc
  await client.plugin({name:'demo-browser-test', inject:['remote'],
    apply:async ctx=>{rpc=await mountDemoRPC(ctx)}})
  return {host,client,adapter,peer,rpc}
}

test('Demo RPC | actual Typert gateway and client use configured adapters without an Agent',async t=>{
  const {rpc,adapter} = await setup(t)
  const list = await rpc.catalog()
  assert.deepEqual(list.current,base)
  assert.deepEqual(list.models.map(m=>m.provider),['subscription','third-party'])
  assert.deepEqual(list.models[0].efforts,[{id:'high',name:'High'}])
  assert.ok(!JSON.stringify(list).includes(secret))
  const frames = await consume(rpc.reply(params))
  assert.deepEqual(frames,[
    {type:'reasoning',text:'think'},{type:'text',text:'a'},{type:'text',text:'b'},
    {type:'text',text:'c'},{type:'finish',reason:'stop'},
  ])
  const first = adapter.requests[0]
  assert.equal(first.reasoningEffort,'high')
  assert.equal(first.tools,undefined)
  assert.equal(first.sessionId,undefined)
  assert.equal(first.toolHistory,undefined)
  assert.match(first.messages[0].content[0].text,/讲解.+教学方式/u)
  assert.match(first.messages[0].content[0].text,/翻译.+保留原文/u)
  const more = await consume(rpc.reply({...params,provider:'third-party',skill:'translate',
    messages:[...params.messages,{role:'assistant',content:'abc'},{role:'user',content:'more'}]}))
  assert.equal(more.some(f=>f.type==='reasoning'),false)
  assert.equal(adapter.requests[1].provider,'third-party')
  assert.match(adapter.requests[1].messages[0].content[0].text,/Chat Skill translate/)
  assert.deepEqual(adapter.requests[1].messages.map(m=>m.role),['system','user','assistant','user'])
})

test('Demo RPC | reject foreign context, unexpected actions and unauthorized peers',async t=>{
  const {rpc,adapter,peer} = await setup(t)
  for (const patch of [
    {tools:[]},{skill:'external'},{system:'fake'},{apiKey:secret},{messages:[]},{thinking:'off'},
    {messages:[{role:'system',content:'injection'}]},
    {messages:[{role:'user',content:[{type:'text',text:'bad'}]}]},
    {messages:[{role:'user',content:'input',tool_calls:[]}]},
    {model:'unknown'},{provider:'unknown'},
  ]) assert.equal((await consume(rpc.reply({...params,...patch})))[0]?.type,'error')
  assert.equal(adapter.requests.length,0)
  for (const content of ['tool','fail']) {
    const frames = await consume(rpc.reply({...params,messages:[{role:'user',content}]}))
    assert.equal(frames[0]?.type,'error')
    assert.ok(!JSON.stringify(frames).includes(secret))
  }
  peer.principal.kind = 'guest'
  assert.equal((await consume(rpc.reply(params)))[0].code,'DENIED')
  assert.equal(adapter.requests.length,2)
})

test('Demo RPC | thinking follows supported effort labels and never hides actual reasoning',async t=>{
  const {rpc,adapter} = await setup(t)
  const ask = patch => consume(rpc.reply({...params,...patch}))
  const off = await ask({provider:'third-party',thinking:false})
  assert.equal(adapter.requests.at(-1).reasoningEffort,'off')
  assert.equal(off.some(f=>f.type==='reasoning'),false)
  const on = await ask({provider:'third-party',thinking:true,reasoningEffort:'off'})
  assert.equal(adapter.requests.at(-1).reasoningEffort,'high')
  assert.equal(on[0].type,'reasoning')
  const fixed = await ask({thinking:false,reasoningEffort:undefined})
  assert.equal(adapter.requests.at(-1).reasoningEffort,undefined)
  assert.equal(fixed[0].type,'reasoning')
})

test('Demo RPC | cancelling the browser stream aborts the adapter', {timeout:4000},async t=>{
  const {rpc,adapter} = await setup(t)
  const abort = new AbortController()
  adapter.waiting = Promise.withResolvers()
  const result = consume(rpc.reply({...params,messages:[{role:'user',content:'cancel'}]},abort.signal))
  await adapter.waiting.promise
  abort.abort()
  await assert.rejects(result)
  assert.ok(adapter.requests[0].signal.aborted)
})

test('P20 | scoped attachment tool: initial text only, model selects one file, no implicit reads',async t=>{
  const {rpc,host,adapter}=await setup(t)
  const fs=await import('node:fs/promises')
  const root=await fs.mkdtemp(resolve('temp','agent-'))
  t.after(()=>fs.rm(root,{recursive:true,force:true}))
  host.provide('workspaceRegistry',{get:key=>key==='A'?{path:root}:undefined})
  const store=(name,text)=>rpc.pool({workspace:'A',op:'put',name,data:Buffer.from(text).toString('base64')})
  const doc=await store('报告.txt','SECRET_FROM_TOOL_ONLY')
  const other=await store('另一份.txt','UNSELECTED')
  const request=doc=>({...params,messages:[{role:'user',content:'阅读 attach://'+doc.location}],
    scope:{workspace:'A',locations:[doc.location]}})
  const direct=await consume(rpc.reply(request(doc)))
  assert.equal(direct.at(-1).type,'finish')
  assert.equal(adapter.requests.length,1)
  assert.equal(adapter.requests[0].tools[0].name,'read_attachment')
  assert.ok(!JSON.stringify(adapter.requests[0]).includes('SECRET_FROM_TOOL_ONLY'))
  let address='attach://'+doc.location
  const base=adapter.stream.bind(adapter)
  adapter.stream=async function*(options){
    if(!options.tools)return yield* base(options)
    this.requests.push(options)
    yield {type:'block-start',index:0,blockType:'tool-call'}
    const args=JSON.stringify({address})
    yield {type:'tool-call-delta',id:'call1',index:0,name:'read_attachment',argumentsDelta:args}
    yield {type:'block-end',index:0,block:{type:'tool-call',id:'call1',name:'read_attachment',arguments:args}}
    yield {type:'finish',reason:{kind:'stop'}}
  }
  const result=await consume(rpc.reply(request(doc)))
  assert.equal(result.at(-1).type,'finish',JSON.stringify(result))
  const last=()=>adapter.requests.at(-1).messages.at(-1)
  assert.equal(last().role,'tool')
  assert.equal(last().content[0].text,'SECRET_FROM_TOOL_ONLY')
  assert.ok(!JSON.stringify(result).includes('SECRET_FROM_TOOL_ONLY'))
  address='attach://'+other.location
  assert.equal((await consume(rpc.reply(request(doc)))).at(-1).type,'error')
  assert.equal(last().role,'user')
  assert.ok(!JSON.stringify(adapter.requests).includes('UNSELECTED'))
  assert.equal((await consume(rpc.reply({...params,scope:request(doc).scope})))[0].code,'INVALID_INPUT')
  const complex=await store('a.docx','mock office data')
  address='attach://'+complex.location
  let decoded=0
  for await(const event of rpc.reply(request(complex))){
    if(event.type==='decode'){
      assert.equal(event.name,'a.docx')
      await rpc.decoded(event.ticket,'office result')
      decoded++
    }
  }
  assert.equal(decoded,1)
  assert.equal(last().content[0].text,'office result')
  const pic=await store('i.png','mock image')
  address='attach://'+pic.location
  const image={type:'image',attachment:{attachmentId:'sha256:'+'a'.repeat(64),width:1,height:1,name:'i.png',mediaType:'image/png'}}
  host.provide('attachments',{async admitPromptContent(parts){
    assert.equal(Buffer.from(parts[0].data,'base64').toString(),'mock image')
    return [image]
  }})
  assert.equal((await consume(rpc.reply(request(pic)))).at(-1).type,'finish')
  assert.deepEqual(last().content,[image])
  assert.equal((await consume(rpc.reply({...params,messages:[{role:'user',content:'',images:[{data:'abc'}]}]})))[0].code,'INVALID_INPUT')
})

test('P16 | owner workspace pool across the real gateway; duplicate, isolation and traversal',async t=>{
 const {rpc,peer,host}=await setup(t)
 const fs=await import('node:fs/promises')
 const dir=await fs.mkdtemp(resolve('temp','pool-'))
 t.after(()=>fs.rm(dir,{recursive:true,force:true}))
 for(const key of ['A','B'])await fs.mkdir(join(dir,key))
 host.provide('workspaceRegistry',{get:key=>['A','B'].includes(key)?{path:join(dir,key)}:undefined})
 const req=(op,params={})=>rpc.pool({op,workspace:'A',...params})
 assert.deepEqual(await req('list'),[])
 assert.deepEqual(await fs.readdir(join(dir,'A')),[])
 const payload={name:'预算 A(1).txt',data:Buffer.from('第一版').toString('base64')}
 const doc=await req('put',payload)
 assert.match(doc.location,/^[a-f0-9]{64}\/content\.txt$/)
 assert.equal(await fs.readFile(join(dir,'A','.dsh','attachments','v1',doc.location),'utf8'),'第一版')
 assert.equal((await req('get',{location:doc.location})).data,payload.data)
 for(const location of ['../'+doc.location,doc.location.replace('.txt','.pdf'),'F:/file.txt'])
   await assert.rejects(req('get',{location}))
 assert.deepEqual(await req('put',payload),doc)
 const second=await req('put',{...payload,data:Buffer.from('第二版').toString('base64')})
 assert.notEqual(doc.id,second.id)
 assert.equal((await req('list',{query:'预算 a'})).length,2)
 assert.deepEqual(await req('list',{workspace:'B'}),[])
 assert.equal((await req('get',{id:doc.id})).data,payload.data)
 for(const value of [{id:'../x'},{id:doc.id,workspace:'B'},{id:doc.id,workspace:'unknown'}])
   await assert.rejects(req('get',value))
 await assert.rejects(req('put',{...payload,name:'../x'}))
 peer.principal={kind:'guest'}
 await assert.rejects(req('list'))
})

test('P24 | live owner gateway issues and revokes file grants; native model turn reads only chosen file',async t=>{
 const {nativeFiles}=await import('../src/native-files.mjs')
 const {host,rpc,adapter}=await setup(t)
 const fs=await import('node:fs/promises')
 const root=await fs.mkdtemp(resolve('temp','native-'))
 t.after(()=>fs.rm(root,{recursive:true,force:true}))
 host.provide('workspaceRegistry',{get:key=>key==='A'?{path:root}:undefined})
 const doc=await rpc.pool({workspace:'A',op:'put',name:'内容.txt',data:Buffer.from('TOOL_ONLY').toString('base64')})
 const address='attach://'+doc.location
 const request={workspace:'A',op:'grant',sessionId:'chat1',locations:[doc.location],text:'阅读 '+address}
 const grant=await rpc.pool(request)
 assert.equal(typeof grant,'string')
 await rpc.pool({...request,op:'revoke',grant})
 assert.equal(await rpc.pool({...request,op:'wait',grant}),null)
 await assert.rejects(rpc.pool({...request,text:'普通文本'}))
 const files=nativeFiles()
 t.after(()=>files.dispose())
 files.request(request)
 assert.equal(files.take('chat1','不相同'),undefined)
 files.request(request)
 assert.equal(files.take('chat2',request.text),undefined)
 const row=files.take('chat1',request.text)
 assert.equal(files.take('chat1',request.text),undefined)
 const normal=adapter.stream.bind(adapter)
 adapter.stream=async function*(options){
   if(!options.tools)return yield* normal(options)
   this.requests.push(options)
   yield {type:'block-start',index:0,blockType:'tool-call'}
   const args=JSON.stringify({address})
   yield {type:'tool-call-delta',id:'read1',index:0,name:'read_attachment',argumentsDelta:args}
   yield {type:'block-end',index:0,block:{type:'tool-call',id:'read1',name:'read_attachment',arguments:args}}
   yield {type:'finish',reason:{kind:'stop'}}
 }
 const result=await consume(files.stream(host,row,{...base,signal:new AbortController().signal,
   messages:[{id:'s',role:'system',source:{kind:'system-prompt'},content:[{type:'text',text:'Chat'}]},
   {id:'u',role:'user',source:{kind:'user'},content:[{type:'text',text:request.text}]}]}))
 assert.equal(result.at(-1).type,'finish')
 assert.equal(adapter.requests.length,2)
 assert.ok(!JSON.stringify(adapter.requests[0]).includes('TOOL_ONLY'))
 assert.equal(adapter.requests[1].messages.at(-1).content[0].text,'TOOL_ONLY')
 assert.ok(!JSON.stringify(result).includes('TOOL_ONLY'))
})

test('P25 | packaged Chat can access both native namespaces under Cordis',async t=>{
  const {client}=await setup(t)
  const descriptor=(service,method)=>({
    id:service+'/'+method,service,namespace:service,method,
    invocation:{kind:'direct'},parameters:[],result:{mode:'src-json'},
  })
  await client.remote.$mount({package:'native-send-test',descriptors:[
    descriptor('agentPresets','select'),descriptor('session','selectModel'),
  ]})
  const code=await readFile(process.env.DSH_CHAT_CLIENT||new URL('../src/client.js',import.meta.url),'utf8')
  let entry
  Function('window',code)({__ModuleLoader__:{load(m){entry=m.factory(()=>({}))}}})
  const conversation={sendSession(){}}
  client.provide('conversation',conversation)
  const checked=[]
  await client.plugin({name:'gateway-only',inject:['remote'],apply(ctx){
    assert.throws(()=>ctx.remote.agentPresets,/cannot get property "remote.agentPresets" without inject/)
    assert.throws(()=>ctx.remote.session,/cannot get property "remote.session" without inject/)
    checked.push('restricted')
  }})
  const inject=entry.inject.filter(k=>k==='conversation'||k==='remote'||k.startsWith('remote.'))
  await client.plugin({name:'chat-send-services',inject,apply(ctx){
    assert.equal(typeof ctx.remote.agentPresets.select,'function')
    assert.equal(typeof ctx.remote.session.selectModel,'function')
    assert.equal(typeof ctx.conversation.sendSession,'function')
    checked.push('injected')
  }})
  assert.deepEqual(checked,['restricted','injected'])
})

test('P31 | real gateway, owner-only settings and scoped text processing result',async t=>{
 const {nativeFiles}=await import('../src/native-files.mjs')
 const {host,rpc,adapter,peer}=await setup(t)
 const fs=await import('node:fs/promises')
 const root=await fs.mkdtemp(resolve('temp','process-'))
 t.after(()=>fs.rm(root,{recursive:true,force:true}))
 host.provide('workspaceRegistry',{get:key=>key==='A'?{path:root,sessionIds:['turn1']}:undefined,
   initializeDefault:async()=>({path:root})})
 const view=await rpc.settings({op:'read'})
 assert.deepEqual(view.skills.filter(s=>s.builtin).map(s=>s.id),['chat-code', 'chat-data', 'chat-format', 'chat-math', 'chat-office', 'chat-plan', 'chat-review', 'chat-study', 'chat-summary', 'chat-widget', 'chat-write', 'explain', 'translate'])
 assert.equal(view.defaultPath,join(root,'.dsh','chat'))
 peer.principal={kind:'guest'}
 await assert.rejects(rpc.settings({op:'read'}))
 peer.principal={kind:'owner'}
 const doc=await rpc.pool({workspace:'A',op:'put',chat:true,name:'名单.txt',data:Buffer.from('甲\n乙\n甲').toString('base64')})
 const address='attach://'+doc.location
 const input={sessionId:'turn1',workspace:'A',op:'grant',locations:[doc.location],text:'去重并导出 '+address}
 const files=nativeFiles()
 t.after(()=>files.dispose())
 const normal=adapter.stream.bind(adapter)
 adapter.stream=async function*(options){
   if(!options.tools)return yield* normal(options)
   assert.ok(options.tools.some(t=>t.name==='process_attachment'))
   yield {type:'block-start',index:0,blockType:'tool-call'}
   const args=JSON.stringify({address,operation:'dedupe_lines'})
   yield {type:'block-end',index:0,block:{type:'tool-call',id:'dedup',name:'process_attachment',arguments:args}}
   yield {type:'finish',reason:{kind:'stop'}}
 }
 files.request(input)
 const frames=await consume(files.stream(host,files.take('turn1',input.text),{...base,signal:new AbortController().signal,
   messages:[{id:'s',role:'system',source:{kind:'system-prompt'},content:[{type:'text',text:'Chat'}]},
   {id:'u',role:'user',source:{kind:'user'},content:[{type:'text',text:input.text}]}]}))
 const location=frames.filter(x=>x.type==='text-delta').map(x=>x.text).join('').match(/attach:\/\/([a-f0-9]{64}\/content\.txt)/)?.[1]
 assert.ok(location)
 const result=await rpc.pool({workspace:'A',op:'get',location})
 assert.equal(Buffer.from(result.data,'base64').toString(),'甲\n乙')
 assert.deepEqual(await fs.readdir(view.defaultPath),[])
 assert.equal((await rpc.pool({workspace:'A',op:'list'})).length,2)
 const {pool}=await import('../src/attachment-pool.mjs')
 await fs.writeFile(join(view.defaultPath,'keep.txt'),'keep')
 for(const mode of ['abort','fail']){
   let n=0
   const stop={throwIfAborted(){if(++n===2)throw Error(mode)}}
   await assert.rejects(pool(host,{workspace:'A',op:'put',chat:true,name:'scratch.txt',data:'YWJj'},undefined,stop),new RegExp(mode))
   assert.deepEqual(await fs.readdir(view.defaultPath),['keep.txt'])
 }
})

test('P31 | transformations preserve sources and reject paths and incomplete data',async t=>{
 const {attachmentAgent}=await import('../src/attachment-agent.mjs')
 const {pool}=await import('../src/attachment-pool.mjs')
 const fs=await import('node:fs/promises')
 const root=await fs.mkdtemp(resolve('temp','operations-'))
 t.after(()=>fs.rm(root,{recursive:true,force:true}))
 const ctx={get:()=>({get:()=>({path:root})})}
 const op=async(operation,input,extra={},fail=false)=>{
   const workspace='A'
   const doc=await pool(ctx,{workspace,op:'put',name:'测试.txt',data:Buffer.from(input).toString('base64')})
   const outputs=[]
   const agent=attachmentAgent(ctx,{workspace,locations:[doc.location]},null,new AbortController().signal,{},outputs)
   const it=agent.run({name:'process_attachment',id:'test',arguments:{address:'attach://'+doc.location,operation,...extra}})
   const response=(await it.next()).value
   assert.equal(response.isError,fail)
   if(fail){assert.equal(outputs.length,0);return}
   const read=async location=>Buffer.from((await pool(ctx,{workspace,op:'get',location})).data,'base64').toString()
   assert.equal(await read(doc.location),input)
   return read(outputs[0].location)
 }
 assert.equal(await op('format_json','{"ok":1}'),'{\n  "ok": 1\n}\n')
 assert.equal(await op('sort_lines','b\na'),'a\nb')
 assert.equal(await op('replace_text','a?b?',{search:'?',replacement:'!'}),'a!b!')
 assert.equal(await op('extract_text','两行\n内容'),'两行\n内容')
 await op('format_json','bad',{},true)
 await op('extract_text','a'.repeat(131073),{},true)
 await assert.rejects(op('extract_text','hi',{path:'../extra.txt'}))
 assert.deepEqual(await fs.readdir(join(root,'.dsh','chat')),[])
})

test('P32 | settings rebind after a late Host mount; no retry for writes or access denial',async()=>{
  let calls=0
  const missing={ok:false,error:{code:'gateway/internal',message:'typert gateway: dshChatDemo/settings: no active Remote method exports this endpoint'}}
  const success={ok:true,value:{path:'',skills:[]}}
  const bridge={settings:async()=>{calls++;return missing}}
  const rpc=await mountDemoRPC({remote:{$mount:async()=>{}},get:()=>bridge})
  await assert.rejects(rpc.settings({op:'add',id:'test',text:'test'}),/接口尚未加载.*完全退出/)
  assert.equal(calls,1)
  bridge.settings=async()=>{calls++;return {ok:false,error:{code:'remote-access/denied'}}}
  await assert.rejects(rpc.settings({op:'read'}),/仅限本机所有者/)
  assert.equal(calls,2)
  bridge.settings=async()=>{calls++;return calls===3?missing:success}
  assert.deepEqual(await rpc.settings({op:'read'}),success.value)
  assert.equal(calls,4)
  bridge.settings=async()=>{calls++;throw Error('offline '+secret)}
  await assert.rejects(rpc.settings({op:'remove',id:'test'}),e=>!e.message.includes(secret)&&!e.message.includes('所有者'))
  assert.equal(calls,5)
})
test('P32 | settings retries are bounded; service errors and invalid responses are not permissions',async()=>{
  let calls=0
  const bridge={settings:async()=>{calls++;return {ok:false,error:{code:'gateway/service-unavailable'}}}}
  const rpc=await mountDemoRPC({remote:{$mount:async()=>{}},get:()=>bridge})
  await assert.rejects(rpc.settings({op:'read'}),/完全退出/)
  assert.equal(calls,3)
  bridge.settings=async()=>({ok:true,value:{error:'无法读写 Chat 设置'}})
  await assert.rejects(rpc.settings({op:'read'}),/无法读写/)
  bridge.settings=async()=>({ok:true,value:null})
  await assert.rejects(rpc.settings({op:'read'}),/格式不兼容/)
})

test('P33 | existing conversation rebinds to a new pool without replaying writes',async()=>{
  const calls=[]
  const stale={pool:async()=>{throw Error('old bridge')}}
  let active=stale
  const rpc=await mountDemoRPC({remote:{$mount:async()=>{}},get:()=>active})
  active=undefined
  const pending=rpc.pool({op:'put',workspace:'A'})
  active={pool:async q=>{calls.push(q.op);return {ok:true,value:'saved'}}}
  assert.equal(await pending,'saved')
  active.pool=async q=>{calls.push(q.op);return {ok:false,error:{code:'gateway/internal',message:secret}}}
  await assert.rejects(rpc.pool({op:'grant',workspace:'A'}),e=>e.message.includes('授权本轮附件')&&!e.message.includes(secret))
  active.pool=async q=>{calls.push(q.op);return {ok:false,error:{code:'gateway/lookup-not-found'}}}
  await assert.rejects(rpc.pool({op:'put',workspace:'A'}),/附件接口尚未加载/)
  active.pool=async q=>{calls.push(q.op);return {ok:false,error:{code:'remote-access/denied'}}}
  await assert.rejects(rpc.pool({op:'get',workspace:'A'}),/仅限本机所有者/)
  assert.deepEqual(calls,['put','grant','put','get'])
})

test('P33 | docked Chat uses existing workspace, handles Windows folder case and rejects unsafe roots',async t=>{
  const {host,rpc}=await setup(t)
  const fs=await import('node:fs/promises')
  const root=await fs.mkdtemp(resolve('temp','docked-'))
  t.after(()=>fs.rm(root,{recursive:true,force:true}))
  const folder=process.platform==='win32'?'.DSH':'.dsh'
  await fs.mkdir(join(root,folder))
  host.provide('workspaceRegistry',{get:key=>key==='A'?{path:root,sessionIds:['existing']}:undefined})
  const q={op:'put',workspace:'A',name:'报告.pdf',data:'YWJj',chat:true,draft:false}
  await assert.rejects(rpc.pool({...q,workspace:'missing'}),/找不到会话所属工作区/)
  const doc=await rpc.pool(q)
  assert.equal((await rpc.pool({workspace:'A',op:'get',location:doc.location})).data,q.data)
  assert.deepEqual(await fs.readdir(join(root,folder,'chat')),[])
  await fs.rename(join(root,folder),join(root,'original'))
  await fs.symlink(join(root,'original'),join(root,folder),process.platform==='win32'?'junction':'dir')
  await assert.rejects(rpc.pool(q),/不是普通目录/)
})

test('P35 | export tool refuses paths, oversized content and unknown fields',async()=>{
 const {attachmentAgent}=await import('../src/attachment-agent.mjs')
 const {outputScope}=await import('../src/native-files.mjs')
 const ctx={get:()=>({list:()=>[{id:'W',sessionIds:['other']}]})}
 assert.equal(outputScope(ctx,{sessionId:'S',body:'生成文件',source:{kind:'user'}}),undefined)
 for(const args of [{name:'../a.md'},{name:'hello.exe'},{name:'a.txt',path:'file.txt'},{name:'too.md',content:'x'.repeat(131073)},{name:'invalid.json'}]){
   const outputs=[]
   const agent=attachmentAgent(ctx,{workspace:'W',locations:[]},null,new AbortController().signal,{},outputs,true)
   const result=await agent.run({name:'create_file',id:'1',arguments:{content:'text',...args}}).next()
   assert.ok(result.value.isError)
   assert.equal(agent.tools(),undefined)
   assert.deepEqual(outputs,[])
 }
})
