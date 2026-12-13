import {registerHooks,stripTypeScriptTypes} from 'node:module'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'

import assert from 'node:assert/strict'
import {test} from 'node:test'
const base=new URL('../demo/src/services/',import.meta.url)
const stubs={
  'zustand': 'export const create=globalThis.create',
  '../../utils/id.js': 'export const createId=()=>crypto.randomUUID()',
  '../../bridge.js':'export const thinkingEnabled=()=>true,streamReply=(...args)=>globalThis.bridge(...args)',
  '../settings.js':'export const useSettings={getState:()=>({thinking:true})}',
  './db.js':'export const loadFile=async()=>undefined,saveSession=async s=>saved.push(s),loadSessionSummaries=async()=>[],reportStorageError=()=>console.error',
}
registerHooks({
  resolve(spec,ctx,next){
    if(Object.hasOwn(stubs,spec)) return {url:'data:text/javascript,'+encodeURIComponent(stubs[spec]),shortCircuit:true}
    if(spec==='./references.js')return next(spec,ctx)
    if(ctx.parentURL?.startsWith(base.href) && spec.endsWith('.js')) return {url:new URL(spec.slice(0,-3)+'.ts',ctx.parentURL).href,shortCircuit:true}
    return next(spec,ctx)
  },
  load(url,ctx,next){
    if(url.startsWith(base.href)&&url.endsWith('.ts'))return {format:'module',shortCircuit:true,source:stripTypeScriptTypes(readFileSync(fileURLToPath(url),'utf8'))}
    return next(url,ctx)
  }
})
globalThis.document={visibilityState:'visible'}
globalThis.requestAnimationFrame=f=>setTimeout(f,1)
globalThis.cancelAnimationFrame=clearTimeout
globalThis.create=init=>{
 let state=init()
 const listeners=new Set()
 return {getState:()=>state,setState:next=>{state={...state,...(typeof next==='function'?next(state):next)};listeners.forEach(fn=>fn(state))},subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)}}
}
globalThis.saved=[]
const store=await import(new URL('chat/store.ts',base))
const {getDraft,setDraftText}=await import(new URL('chat/drafts.ts',base))
const {getVisibleMessages}=await import(new URL('chat/branches.ts',base))
const {canContinueReply}=await import(new URL('chat/reply.ts',base))
await store.initChat()
const wait=async pred=>{for(let i=0;i<500;i++){if(pred())return;await new Promise(r=>setTimeout(r,2))}throw Error('timeout')}
const state=store.useChatStore.getState
const active=()=>state().activeId
const current=()=>state().sessionCache[active()]
const path=()=>getVisibleMessages(current())
const latest=()=>path().at(-1)
const idle=()=>wait(()=>!state().streaming[active()])
const send=q=>{const id=active();setDraftText(id,q);assert.ok(store.sendMessage(id));assert.equal(getDraft(id).text,'')}
const requests=[]
globalThis.bridge=async function*(messages,signal,thinking){
  requests.push({messages,signal,thinking})
  const q=messages.at(-1).content
  yield {type:'reasoning',text:'推理'}
  if(q==='先思考')await new Promise(r=>setTimeout(r,30))
  if(q!=='空')yield {type:'text',text:'回复'+q}
  if(q==='停止'){await new Promise(r=>signal.addEventListener('abort',r,{once:true}));return}
  if(q==='错误'){yield {type:'error',message:'模型错误'};return}
  if(q==='断流')return
  yield {type:'finish',reason:q==='过长'?'max-tokens':'stop'}
}
test('live thinking before answer, no metadata or title request',async()=>{
 send('先思考')
 await wait(()=>latest().blocks[0]?.thinking==='推理')
 assert.equal(latest().blocks.length,1)
 assert.equal(latest().status,'streaming')
 await idle()
 assert.equal(latest().blocks[1].text,'回复先思考')
 assert.ok(latest().blocks[0].endedAt)
 assert.deepEqual(requests[0].messages,[{role:'user',content:'先思考'}])
 assert.equal(current().title,'先思考')
 assert.equal(requests.length,1)
 assert.equal(requests[0].thinking,true)
 assert.equal(saved.at(-1).messages.at(-1).status,'done')
})
test('errors, truncation, stopped prefix and valid history',async()=>{
 for(const q of ['错误','断流','空']) {send(q);await idle();assert.equal(latest().status,'error')}
 send('停止')
 await wait(()=>latest().blocks[1]?.text==='回复停止')
 store.stopReply(active())
 await idle()
 assert.equal(latest().status,'stopped')
 assert.ok(requests.at(-1).signal.aborted)
 send('过长')
 await idle()
 assert.equal(latest().status,'done')
 assert.equal(latest().stopReason,'max_tokens')
 assert.equal(canContinueReply(latest()),false)
 assert.deepEqual(requests.at(-1).messages.map(x=>x.content),['先思考','回复先思考','停止','回复停止','过长'])
})
test('branch edit/regeneration retains prior descendants and restores selected version',async()=>{
 const before=path().map(m=>m.id)
 assert.ok(store.editMessage(active(),before[0],'新问题'))
 await idle()
 assert.equal(path().length,2)
 const answer=latest().id
 store.regenerateReply(active(),answer)
 await idle()
 assert.notEqual(latest().id,answer)
 store.selectMessageVersion(active(),answer)
 assert.equal(latest().id,answer)
 store.selectMessageVersion(active(),before[0])
 assert.deepEqual(path().map(m=>m.id),before)
 assert.deepEqual(requests.at(-1).messages,[{role:'user',content:'新问题'}])
})

test('P20 | legacy extracted text and image bodies never replay; pasted addresses grant nothing',async()=>{
 const {toRequestMessages}=await import(new URL('chat/reply.ts',base))
 const user={role:'user',content:'旧消息',files:[{chatText:'old-body',chatImage:true,name:'old.png'}]}
 const reply={role:'assistant',status:'done',blocks:[{type:'text',text:'ok'}]}
 const content='[a](attach://'+'a'.repeat(64)+'/content.txt)'
 assert.deepEqual(await toRequestMessages([user,reply],{role:'user',content,files:[]}),[
  {role:'user',content:'旧消息'},{role:'assistant',content:'ok'},{role:'user',content}])
})
