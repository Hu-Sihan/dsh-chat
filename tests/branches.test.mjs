import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {runInNewContext} from 'node:vm'

const source = await readFile(new URL('../client/branches.js', import.meta.url),'utf8')
const first = {turn:1,seq:4,inboxSeq:3,text:'hello',raw:'#chat:translate\nhello'}
const second = {turn:2,seq:18,beforeSeq:16,inboxSeq:17,text:'bye',raw:'#chat:explain\nbye'}
const third = {turn:3,seq:30,beforeSeq:28,inboxSeq:29,text:'next'}
function setup() {
  const db = new Map()
  const window = {localStorage:{getItem:k=>db.get(k), setItem:(k,v)=>db.set(k,v)}}
  const make = runInNewContext(source + '\ncreateBranches', {window})
  const byId = {}
  const bindings = {}
  const traces = {create:[],fork:[],send:[],open:[],abandon:[],model:[]}
  const options = {preset:'dsh-chat'}
  let seq = 0
  function add(id,blank) {
    byId[id]={id,blank,projectionValues:{agentPreset:options.preset}}
    bindings[id]={session:{
      getSnapshot:()=>({blank:byId[id].blank,openState:'open',running:!!byId[id].running}),
      beginSubmission({text,mode,attachments}){
        assert.equal(mode,'queue')
        assert.equal(attachments.length,0)
        return {requestId:id+'-rpc',abandon:()=>traces.abandon.push(id)}
      },
      async prompt(content,mode,signal,requestId) {
        assert.equal(requestId,id+'-rpc')
        assert.equal(mode,'queue')
        assert.equal(content[0].type,'text')
        traces.send.push({id,text:content[0].text})
        if (options.reject) return {ok:false,error:{message:'拒绝'}}
        byId[id].blank=false
        return {ok:true,value:{accepted:true}}
      },
    }}
    return id
  }
  add('root',false)
  const ctx = {
    sessions:{
      binding:id=>bindings[id],
      list:{getSnapshot:()=>({byId})},
      async create(opts){traces.create.push({...opts});return add('s'+(++seq),true)},
      async fork(opts){traces.fork.push({...opts});return add('s'+(++seq),false)},
      async using(id,opts,callback){
        assert.equal(opts.source,'controllerOperation')
        if (options.leave) delete bindings.root
        return callback({binding:bindings[id]})
      },
    },
    workspaces:{list:{getSnapshot:()=>({items:[{workspaceId:'workspace',sessionIds:Object.keys(byId)}]})}},
    uiWorkspace:{openSession:id=>traces.open.push(id)},
    modelDirectories:{directoryFor:id=>({
      store:{getSnapshot:()=>({current:id==='root'?{provider:'ds',model:'m',reasoningEffort:'max'}:undefined})},
      async select(current){traces.model.push({id,...current});return {ok:true}},
    })},
  }
  return {options,traces,db,byId,bindings,branches:make(ctx),restart:()=>make(ctx)}
}
const versions = (b,id,turn) => JSON.parse(JSON.stringify(b.versions(id,turn)))

test('first-turn edit uses a blank Chat, inherits skill and model, persists no user text',async()=>{
  const {branches,traces,db,restart} = setup()
  let notifications=0
  const stop = branches.subscribe(()=>notifications++)
  const id = await branches.edit('root',first,'new secret')
  stop()
  assert.equal(notifications,1)
  assert.equal(branches.getSnapshot(),1)
  assert.deepEqual(traces.create,[{workspaceId:'workspace',agentPreset:'dsh-chat'}])
  assert.deepEqual(traces.model,[{id,provider:'ds',model:'m',reasoningEffort:'max'}])
  assert.deepEqual(traces.send,[{id,text:'#chat:translate\nnew secret'}])
  assert.deepEqual(traces.open,[id])
  assert.doesNotMatch([...db.values()].join(''),/secret|translate|hello|workspace|model/)
  assert.deepEqual(versions(restart(),id,first),{ids:['root',id],index:1})
})

test('regeneration stops before inbox admission, nested versions resume the active descendant',async()=>{
  const {branches:b,restart,traces} = setup()
  const a=await b.regenerate('root',second)
  assert.deepEqual(traces.fork,[{sessionId:'root',atSeq:16}])
  assert.deepEqual(traces.send,[{id:a,text:second.raw}])
  const b2=await b.edit(a,second,'updated')
  const c=await b.regenerate(a,third)
  assert.deepEqual(versions(b,c,second),{ids:['root',c,b2],index:1})
  assert.deepEqual(versions(b,c,third),{ids:[a,c],index:1})
  assert.deepEqual(versions(b,b2,third),{ids:[b2],index:0})
  await b.switchTo(c,'root')
  const loaded=restart()
  assert.deepEqual(versions(loaded,'root',second),{ids:['root',c,b2],index:0})
  await loaded.switchTo('root',c)
  assert.equal(traces.open.at(-1),c)
  assert.equal(traces.send.length,3)
})

test('guard stale, busy, unrelated, non-Chat or failed submissions without moving the user',async()=>{
  for (const reason of ['busy','leave','preset','reject','wrongCut','unrelated','empty']) {
    const {branches:b,options,traces,byId} = setup()
    if (reason==='busy') byId.root.running=true
    if (reason==='leave') options.leave=true
    if (reason==='preset') options.preset='standard'
    if (reason==='reject') options.reject=true
    await assert.rejects(reason==='unrelated' ? b.switchTo('root','random')
      :reason==='empty' ? b.edit('root',first,'  ')
      :b.regenerate('root',reason==='wrongCut'?{...second,beforeSeq:17}:second))
    assert.equal(traces.send.length,reason==='reject'?1:0)
    assert.equal(traces.abandon.length,reason==='reject'?1:0)
    assert.equal(traces.open.length,0)
    assert.deepEqual(versions(b,'root',second),{ids:['root'],index:0})
  }
})

test('double clicks are serialized and older-history fallback finds only a completed previous turn', async()=>{
  const {branches:b,traces,bindings}=setup()
  const old=bindings.root
  old.eventSource={getSnapshot:()=>({entries:[{event:{type:'turn/end',seq:16,data:{turn:1}}}]})}
  old.session.loadThrough=async seq=>assert.equal(seq,16)
  const result=await Promise.allSettled([b.regenerate('root',{...second,beforeSeq:undefined}),b.regenerate('root',second)])
  assert.equal(result[0].status,'fulfilled')
  assert.equal(result[1].status,'rejected')
  assert.equal(traces.send.length,1)
  assert.deepEqual(traces.fork,[{sessionId:'root',atSeq:16}])
})

test('paged history restores the original skill from the matching inbox entry',async()=>{
  const {branches,bindings,traces}=setup()
  const root=bindings.root
  const get=root.session.getSnapshot
  root.session.getSnapshot=()=>({...get(),hasMore:true})
  root.session.loadOlder=async()=>{
    root.eventSource={getSnapshot:()=>({entries:[{event:{
      type:'agent/inbox/spliced',seq:3,data:{inserted:[
        {id:'other',source:{kind:'user'},content:[{type:'text',text:'#chat:off\\nhello'}]},
        {id:'m',source:{kind:'user'},content:[{type:'text',text:first.raw}]},
      ]},
    }}]})}
  }
  await branches.edit('root',{...first,userId:'m',inboxSeq:undefined,raw:'hello'},'edit')
  assert.equal(traces.send[0].text,'#chat:translate\nedit')
})

test('Inspection | active live step, inactive calls, partial history and branch totals',async()=>{
 const {branchGraph}=await import('../src/branch-model.mjs')
 const src=await readFile(new URL('../client/native-messages.js',import.meta.url),'utf8')
 const inspect=Function('branchGraph',src+';return branchInspection')(branchGraph)
 const path=tip=>({type:'plugin:dsh-chat/path',ignorable:true,data:{v:1,tip}})
 const ask=(turn,id)=>[{type:'step/start',data:{turn,step:1}},
   {type:'user/message',surfaceOp:'append',data:{id,source:{kind:'user'}}}]
 const answer=turn=>({type:'assistant/message',surfaceOp:'append',data:{turn,message:{id:'r'+turn,content:[]}}})
 const history=[...ask(1,'x'),answer(1),...ask(2,'y'),answer(2)]
 assert.equal(inspect(history),null)
 const events=[...history,path('a:1:1'),...ask(3,'z')].map((e,seq)=>({...e,seq}))
 const f=inspect(events.map(event=>({event})))
 const turns=[1,2,3].map(turn=>({turn,steps:Array(turn).fill({})}))
 const stats=f.stats({turns,stepCount:6})
 assert.deepEqual(stats.turns,[turns[0],turns[2]])
 assert.equal(stats.stepCount,4)
 const input={requests:turns,eventNodes:[{kind:'user',seq:1},{kind:'user',seq:4},{seq:5,callId:'old'}],
   runningCalls:[{turn:2,callId:'old'},{turn:3,callId:'new'}],callSchemas:new Map([['old',1],['new',2]]),
   eventLocations:new Map([[1,'a'],[4,'b']]),partial:{turn:2},systemPrompts:[{seq:5}]}
 const timeline=f.trajectory(input)
 assert.deepEqual([...timeline.callSchemas.keys()],['new'])
 assert.deepEqual([...timeline.eventLocations.keys()],[1])
 assert.equal(timeline.runningCalls.length,1)
 assert.equal(timeline.partial,null)
 assert.equal(timeline.systemPrompts.length,0)
 assert.equal(input.callSchemas.size,2)
 assert.deepEqual(inspect(events.slice(6)).stats({turns}).turns,[])
})

test('Branch ordinal | scoped labels only, retry deduplication, cursor at question',async()=>{
 const {branchGraph}=await import('../src/branch-model.mjs')
 const src=await readFile(new URL('../client/native-messages.js',import.meta.url),'utf8')
 const inspect=Function('branchGraph',src+';return branchInspection')(branchGraph)
 const path=tip=>({type:'plugin:dsh-chat/path',ignorable:true,data:{v:1,tip}})
 const events=[path(null),{type:'step/start',data:{turn:4,step:1}},{type:'user/message',surfaceOp:'append',data:{id:'q',source:{kind:'user'}}},
   {type:'step/start',data:{turn:4,step:1}},{type:'step/start',data:{turn:4,step:2}},
   {type:'assistant/message',surfaceOp:'append',data:{turn:4,step:2,message:{id:'r',content:[]}}}]
 const f=inspect(events)
 const label=f.label((name,p)=>p)
 const raw={turn:4,step:2}
 assert.deepEqual(label('turn.toggle.aria',raw),{turn:1,step:2})
 assert.deepEqual(label('turn.label',raw),{turn:1,step:2})
 assert.strictEqual(label('step.label',raw),raw)
 assert.equal(raw.turn,4)
 assert.deepEqual(f.activity({turns:4,steps:7,llmMs:97}),{turns:1,steps:2,llmMs:97})
 const stop=inspect([...events,path('u:q')])
 assert.deepEqual(stop.activity({turns:4,steps:7}),{turns:0,steps:0})
 assert.equal(stop.label((k,p)=>p.turn)('turn.label',raw),1)
})
