import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {test} from 'node:test'

const source = await readFile(new URL('../client/transcript.js',import.meta.url),'utf8')
const make = Function('requestAnimationFrame','cancelAnimationFrame',source+
  '\nreturn {createChatTranscript,createChatTurnsStore}')
const {createChatTranscript} = make()
const entry = (seq,type,data,surfaceOp)=>({
  type:type==='assistant/live-chunk'?'transient':'event',
  event:{seq,type,data,surfaceOp},
})
const user = (id,text)=>({id,role:'user',content:[{type:'text',text}],source:{kind:'user',rpcId:id}})
const question = [
  entry(3,'agent/inbox/spliced',{target:'next-turn',start:0,inserted:[user('u1','#chat:explain\n问题')]}),
  entry(4,'turn/start',{turn:1}),
  entry(5,'agent/inbox/spliced',{target:'next-turn',start:0,removedCount:1,inserted:[]}),
  entry(11,'user/message',user('u1','问题'),'append'),
]
const chunk = (seq,c,attemptId='a')=>entry(seq,'assistant/live-chunk',{turn:1,step:1,attemptId,chunk:c})
const live = [
  chunk(11.01,{type:'block-start',index:0,blockType:'reasoning'}),
  chunk(11.02,{type:'reasoning-delta',index:0,text:'分析'}),
  chunk(11.03,{type:'block-end',index:0,block:{type:'reasoning',text:'分析'}}),
  chunk(11.04,{type:'text-delta',index:1,text:'部分'}),
]
const settled = entry(14,'assistant/message',{turn:1,step:1,message:{
  content:[{type:'reasoning',text:'分析'},{type:'text',text:'结果'}],
}},'append')
const end = (kind='completed')=>entry(16,'turn/end',{turn:1,reason:{kind}})
const session = {pendingSubmissions:[{placement:'transcript',requestId:'u1',text:'#chat:explain\n问题'}]}
function project(entries) {
  const model=createChatTranscript()
  model.update({entries,revision:1})
  return model.read({})
}

test('transcript | local echo, inbox and user message keep one identity and one raw control line',()=>{
  const model=createChatTranscript()
  const initial=model.read(session)[0]
  assert.equal(initial.status,'pending')
  assert.equal(initial.text,'问题')
  model.update({entries:question,revision:1})
  const rows=model.read(session)
  assert.equal(rows.length,1)
  assert.equal(rows[0].id,initial.id)
  assert.equal(rows[0].raw,'#chat:explain\n问题')
  assert.equal(rows[0].userSeq,11)
  assert.equal(rows[0].inboxSeq,3)
  assert.equal(rows[0].turn,1)
  assert.equal(rows[0].seq,4)
})

test('transcript | live reasoning closes on first text, settlement and reconnect are authoritative',()=>{
  const model=createChatTranscript()
  model.update({entries:[...question,...live.slice(0,-1)],revision:1})
  assert.equal(model.read({})[0].reasoningOpen,true)
  model.update({revision:2,change:{kind:'append',entries:live.slice(-1)},
    get entries(){throw Error('must not read full window for appends')}})
  const [partial]=model.read({})
  assert.equal(partial.reasoningOpen,false)
  assert.equal(partial.reasoning,'分析')
  assert.equal(partial.answer,'部分')
  const entries=[...question,settled,end()]
  model.update({revision:3,entries,change:{kind:'settle-assistant',attemptId:'a'}})
  const [complete]=model.read({})
  assert.equal(complete.answer,'结果')
  assert.equal(complete.status,'done')
  assert.equal(partial.answer,'部分')
  model.update({revision:9,entries,change:{kind:'replace',entries}})
  assert.deepEqual(model.read(session),[complete])
})

test('transcript | no invented boundary on partial history, prepend preserves previous end and hides replacement records',()=>{
  const model=createChatTranscript()
  const last=[entry(21,'user/message',user('u2','第二题'),'append'),entry(24,'turn/end',{turn:2,reason:{kind:'blocked'}})]
  model.update({revision:1,entries:last})
  assert.equal(model.read({})[0].seq,undefined)
  assert.equal(model.read({})[0].turn,undefined)
  const prefix=[...question,settled,end(),entry(18,'turn/start',{turn:2}),
    entry(19,'user/message',user('fake','隐藏'),{replace:[11]}),
    entry(20,'assistant/message',settled.event.data,{replace:[14]})]
  model.update({revision:2,change:{kind:'prepend',entries:prefix},entries:[...prefix,...last]})
  const rows=model.read({})
  assert.equal(rows.length,2)
  assert.equal(rows[1].beforeSeq,16)
  assert.equal(rows[1].seq,18)
  assert.equal(rows[1].answer,'')
  assert.equal(rows[1].status,'error')
})

test('transcript | aborted and failed partial text remains visible, compact runs reconstruct after restart',()=>{
  const interrupted=entry(14,'assistant/message',{...settled.event.data,interrupted:true},'append')
  const [stopped]=project([...question,interrupted,end('aborted')])
  assert.equal(stopped.status,'stopped')
  assert.equal(stopped.answer,'结果')
  const [failed]=project([...question,entry(14,'assistant/attempt',{turn:1,step:1,stream:[
    {type:'reasoning-chunks',index:0,texts:['保留','分析']},
    {type:'chunk',chunk:{type:'block-start',index:1,blockType:'text'}},
    {type:'text-chunks',index:1,texts:['部','分']},
  ]}),entry(16,'turn/end',{turn:1,reason:{kind:'error',error:{message:'连接错误'}}})])
  assert.equal(failed.error,'连接错误')
  assert.equal(failed.answer,'部分')
  assert.equal(failed.reasoning,'保留分析')
  assert.equal(failed.status,'error')
  assert.equal(project([...question,end()])[0].status,'error')
  assert.equal(project([...question,settled,end('max-tokens')])[0].status,'length')
  assert.equal(project([...question,end('interrupted')])[0].status,'stopped')
})

test('transcript | frame coalescing, cancellation, pagination and unmount',async()=>{
  const frames=new Map()
  let id=0, cancellations=0, pages=0
  const {createChatTurnsStore}=make(fn=>{frames.set(++id,fn);return id},ticket=>frames.delete(ticket))
  function observable(value) {
    const listeners=new Set()
    return {
      getSnapshot:()=>value,
      subscribe(fn){listeners.add(fn);return ()=>listeners.delete(fn)},
      emit(next){value=next; for(const fn of listeners) fn()},
      listeners,
    }
  }
  const session=observable({running:true,openState:'open',hasMore:true})
  session.cancel=async()=>++cancellations
  session.loadOlder=async()=>++pages
  const eventSource=observable({entries:question,revision:1})
  const store=createChatTurnsStore({session,eventSource})
  let renders=0
  const stop=store.subscribe(()=>renders++)
  for (const [index,event] of live.entries()) {
    eventSource.emit({revision:index+2,change:{kind:'append',entries:[event]},
      get entries(){throw Error('unexpected history access')}})
  }
  assert.equal(frames.size,1)
  for (const [key,fn] of frames) {frames.delete(key);fn()}
  assert.equal(renders,1)
  assert.equal(store.getSnapshot().turns[0].answer,'部分')
  assert.equal(await store.getSnapshot().cancel(),1)
  assert.equal(await store.getSnapshot().loadOlder(),1)
  session.emit({running:false})
  stop()
  assert.equal(frames.size,0)
  assert.equal(session.listeners.size,0)
  assert.equal(eventSource.listeners.size,0)
})
