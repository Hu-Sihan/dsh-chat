import { useSyncExternalStore } from 'react'
import { useSettings } from './services/settings.js'
import { getDraft, setDraftText, setDraftFiles, type DraftFile } from './services/chat/drafts.js'
import { draftKey, newWorkspaceChat, moveSession, selectSession, renameSession, removeSession, useChatStore } from './services/chat/store.js'

export type Choice = {provider:string; model:string; reasoningEffort?:string}
export type Model = Choice & { name:string; images?:boolean; efforts:Array<{id:string;name:string}> }
type Catalog = { current:Choice|null; models:Model[]; loading:boolean; error:string }
type Event = {type:'text'|'reasoning'; text:string}|{type:'finish';reason:'stop'|'max-tokens'}|{type:'error';message:string}
let catalog:Catalog={current:null,models:[],loading:true,error:''}
let channel:MessagePort|undefined
let counter=0
const listeners=new Set<()=>void>()
const receive=new Map<number,(event:Event)=>void>()
const subscribe=(fn:()=>void)=>{listeners.add(fn);return ()=>{listeners.delete(fn)}}
const get=()=>catalog
export const nativeHost=typeof window!=='undefined'&&window.frameElement?.hasAttribute?.('data-dc-native')
type Session={id:string;workspace:string;docked:boolean;running:boolean;selection?:Choice;rootMessageId?:string|null;messages?:import('./services/chat/types.js').Message[];earlierTurns?:{seq:number;prompt:string;response:string}[];hasMore?:boolean;loadingOlder?:boolean}
let native:Session|undefined
export const useNative=()=>useSyncExternalStore(subscribe,()=>native)
export function dispatchNative(request:Record<string,unknown>){
  const detail={...request,task:undefined as Promise<unknown>|undefined}
  window.frameElement?.dispatchEvent(new CustomEvent('dc-native',{detail}))
  if(!detail.task)throw Error('DSH 会话未连接')
  return detail.task
}
export async function editNative(id:string,edit:string,text:string,locations:string[]){
  if(native?.id!==id||!catalog.current)throw Error('当前会话或模型不可用')
  await dispatchNative({op:'send',id,edit,text,locations,webSearch:useSettings.getState().search,workspace:native.workspace,
    model:nativeModel()})
}
export const useCatalog=()=>useSyncExternalStore(subscribe,get)
const publish=(next:Catalog)=>{
  catalog=next
  listeners.forEach(fn=>fn())
}
// The iframe survives navigation. Never use the previous tab as a default.
type Controls = {thinking:boolean; search:boolean; choice?:Choice}
const sessions = new Map<string,Controls>()
const controlKey = (id:string) => 'dsh-chat:controls:v1:'+id
let fallback:Choice|null = null

function restoreControls(session:Session,models:Model[]){
  let saved=sessions.get(session.id)
  if(!saved){
    try{ saved=JSON.parse(localStorage.getItem(controlKey(session.id))??'null') }catch{}
  }
  const choice=[saved?.choice,session.selection,fallback,models[0]].find(c=>
    c && models.some(m=>m.provider===c.provider&&m.model===c.model))
  const model=models.find(m=>m.provider===choice?.provider&&m.model===choice.model)
  useSettings.setState({
    thinking:typeof saved?.thinking==='boolean'?saved.thinking:choice?.reasoningEffort!=='off',
    search:saved?.search===true,
  })
  if(!model)return null
  const effort=model.efforts.find(e=>e.id!=='off'&&e.id===choice?.reasoningEffort)
  return {provider:model.provider,model:model.model,...(effort?{reasoningEffort:effort.id}:{})}
}

export function changeControls(patch:Partial<Pick<Controls,'thinking'|'search'>>,choice?:Choice){
  if(!native)return
  const {thinking,search}=useSettings.getState()
  const current=choice??catalog.current
  const next={thinking,search,...patch,choice:current??undefined}
  sessions.set(native.id,next)
  try{localStorage.setItem(controlKey(native.id),JSON.stringify(next))}catch{}
  useSettings.setState(patch)
  if(choice)selectModel(choice)
}

export function nativeModel(){
  if(!catalog.current)throw Error('请选择模型')
  const {provider,model,reasoningEffort}=catalog.current
  const selected=catalog.models.find(m=>m.provider===provider&&m.model===model)
  const effort=thinkingEnabled()?reasoningEffort:selected?.efforts.find(e=>e.id==='off')?.id
  return {provider,model,...(effort?{reasoningEffort:effort}:{})}
}

export const canThink = (model?: Model) =>
  !model?.efforts.length || model.efforts.some(e=>e.id!=='off')
export const thinkingEnabled = () => useSettings.getState().thinking &&
  canThink(catalog.models.find(m=>m.provider===catalog.current?.provider && m.model===catalog.current.model))

export function selectModel(choice:Choice){
  if (!catalog.models.some(m=>m.provider===choice.provider&&m.model===choice.model)) return
  publish({...catalog,current:choice,error:''})
}
export function toStandard(){
  channel?.postMessage({type:'standard'})
}
export function openSidebar(){
  channel?.postMessage({type:'sidebar'})
}

export function connect(){
  let navigationId:number|undefined
  let previous:unknown
  let active:string|null|undefined
  let draft:string|null|undefined
  let queued:{id:string|null;workspaceId:string|null}|undefined
  const sync=()=>{
    const state=useChatStore.getState()
    if(nativeHost||!state.ready||!channel) return
    if(queued!==undefined){
      const {id,workspaceId}=queued
      queued=undefined
      if(id===null) newWorkspaceChat(workspaceId)
      else selectSession(id)
      return
    }
    if(previous===state.sessions && active===state.activeId && draft===state.draftWorkspaceId) return
    previous=state.sessions
    active=state.activeId
    draft=state.draftWorkspaceId
    channel.postMessage({type:'sessions',navigationId,activeId:active,draftWorkspaceId:draft,
      sessions:state.sessions.map(({id,title,updatedAt,workspaceId})=>({id,title,updatedAt,workspaceId:workspaceId??null}))})
  }
  const timeout=setTimeout(()=>{
    if(catalog.loading) publish({...catalog,loading:false,error:'无法获取 DSH 模型，请检查连接'})
  },15000)
  function attach(event:MessageEvent){
    if(event.source!==parent||event.data?.type!=='dsh-chat:connect'||!event.ports[0]||channel) return
    window.removeEventListener('message',attach)
    // The parent and this local srcdoc share an origin. Only exchange an
    // unsent workspace draft during an explicit mode switch, never history.
    // Host-verified bytes, requested only by read_attachment. This codec
    // is deliberately outside the composer, message store and history.
    window.addEventListener('dc-agent-decode',event=>{
      const detail=(event as CustomEvent).detail
      detail.task=import('./services/chat/documents.js').then(({documentText})=>
        documentText(new File([Uint8Array.from(atob(detail.data),c=>c.charCodeAt(0))],detail.name),false))
    })
    window.addEventListener('dc-workspace-draft', event => {
      const detail = (event as CustomEvent<{workspaceId:string|null;write?:string;read?:string;files?:DraftFile[]}>).detail
      const key = draftKey(null,detail.workspaceId)
      if (typeof detail.write === 'string') setDraftText(key,detail.write)
      if (detail.files) setDraftFiles(key,detail.files)
      const {text,attachments} = getDraft(key)
      detail.read=text
      detail.files=attachments
    })
    channel=event.ports[0]
    channel.onmessage=async ({data:m})=>{
      if(m.type==='native'&&nativeHost){
        const switched=m.id!==native?.id
        native=m
        useChatStore.setState({draftWorkspaceId:m.workspace})
        if(switched)publish({...catalog,current:restoreControls(m,catalog.models)})
        else listeners.forEach(fn=>fn())
      }else if(m.type==='catalog'){
        clearTimeout(timeout)
        const models:Model[]=m.models??[]
        fallback=m.current??null
        const last=catalog.current
        const chosen=last&&models.some(x=>x.provider===last.provider&&x.model===last.model)
          ? last : m.current ?? models[0] ?? null
        const current=native?restoreControls(native,models):chosen?.reasoningEffort==='off' ? {provider:chosen.provider,model:chosen.model} : chosen
        publish({models,current,loading:false,error:m.error||(current?'':'请先在 DSH 中配置模型')})
      }else if(m.type==='event'){
        receive.get(m.id)?.(m.event)
      }else if(m.type==='theme'){
        useSettings.setState({themePreference:m.dark?'dark':'light'})
      }else if(m.type==='select'||m.type==='new'){
        navigationId=m.navigationId
        queued={id:m.type==='select'?m.id:null,workspaceId:typeof m.workspaceId==='string'?m.workspaceId:null}
        sync()
      }else if(m.type==='move' && (m.workspaceId===null || typeof m.workspaceId==='string')){
        if(!await moveSession(m.id,m.workspaceId)) channel?.postMessage({type:'moveFailed'})
      }else if(m.type==='rename' || m.type==='delete'){
        if(!useChatStore.getState().sessions.some(s=>s.id===m.id)) return
        if(m.type==='rename' && typeof m.title==='string' && m.title.trim()) renameSession(m.id,m.title.trim())
        if(m.type==='delete' && !await removeSession(m.id)) channel?.postMessage({type:'deleteFailed',id:m.id})
      }else if(m.type==='focus'){
        document.querySelector<HTMLTextAreaElement>('textarea')?.focus()
      }
    }
    if(!nativeHost)useChatStore.subscribe(sync)
    sync()
  }
  window.addEventListener('message',attach)
  parent.postMessage({type:'dsh-chat:ready'},'*')
}

export async function* streamReply(messages:Array<{role:'user'|'assistant';content:string}>,
  signal:AbortSignal,thinking:boolean,scope?:{workspace:string;locations:string[]}):AsyncGenerator<Event>{
  const port=channel
  const model=catalog.current
  if(!port||!model) throw Error('没有可用的模型')
  const id=++counter
  const queue:Event[]=[]
  let wake:(()=>void)|undefined
  const resume=()=>{wake?.();wake=undefined}
  const abort=()=>{port.postMessage({type:'abort',id});resume()}
  signal.throwIfAborted()
  signal.addEventListener('abort',abort,{once:true})
  receive.set(id,event=>{queue.push(event);resume()})
  let complete=false
  try{
    port.postMessage({type:'reply',id,request:{provider:model.provider,model:model.model,
      reasoningEffort:model.reasoningEffort,thinking,messages,...(scope?{scope}:{})}})
    while(true){
      signal.throwIfAborted()
      if(!queue.length) await new Promise<void>(resolve=>{wake=resolve})
      signal.throwIfAborted()
      const event=queue.shift()!
      complete=event.type==='finish'||event.type==='error'
      yield event
      if(complete) return
    }
  } finally {
    if(!complete&&!signal.aborted) abort()
    signal.removeEventListener('abort',abort)
    receive.delete(id)
  }
}