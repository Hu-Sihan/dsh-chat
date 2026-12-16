import {guideRequest} from './expression.mjs'
import {chatSettings} from './settings.mjs'
import {branchHost,branchOptions} from './branch-host.mjs'
import { nativeFiles, outputScope, recordSkillLoad } from './native-files.mjs'
import { mountDemoHost } from './demo-host.mjs'
import { PRESET, refreshPrompts, currentPrompt, chatStream, checkHistory, restorePrompt, splitInput } from './policy.mjs'
import { chatDialogue, prepareHistory, retryBody } from './history.mjs'
import {referenceKit} from '../demo/src/services/chat/references.js'

// Only the Work adapter needs filesystem destinations. Keep the native
// user message (and therefore replay and Copy) byte-for-byte Markdown.
const workKit=referenceKit()
function workRequest(options){
  let changed=false
  const messages=options.messages.map(message=>{
    if(message.role!=='user'||message.source?.kind!=='user')return message
    let edited=false
    const content=message.content.map(block=>{
      if(block.type!=='text'||!block.text.includes('attach://'))return block
      const links=workKit.workLinks(block.text)
      if(!links.length)return block
      let text=block.text
      for(const t of links.reverse()){
        text=text.slice(0,t.start)+t.raw.replace(']('+t.url,'](.dsh/attachments/v1/'+t.location)+text.slice(t.end)
      }
      edited=true
      changed=true
      return {...block,text}
    })
    return edited?{...message,content}:message
  })
  return changed?{...options,messages}:options
}

export const name = 'dsh-chat'
export const inject = ['agentPresets', 'agents', 'sessions', 'llm', 'permissionPresets']

export function apply(ctx) {
  const settings=chatSettings(ctx)
  const {find}=settings
  const files=nativeFiles()
  const branches=branchHost(ctx,isChat)
  const projected=new WeakSet()
  ctx.effect(()=>()=>files.dispose())
  ctx.inject(['typert'], scope => { mountDemoHost(scope,files,branches,settings) })

  // A preset generation can serve multiple agents. Never store selected skills
  // on the preset instance or key them by the active UI tab.
  const bindings = new WeakMap()
  const pending = new WeakMap()

  function isChat(agent) {
    const live = ctx.agentPresets.composedPreset(agent.ctx) === PRESET
    const saved = ctx.agentPresets.presetForSession(agent.session) === PRESET
    if (live !== saved) throw Error('DSH_CHAT: 会话预设与已加载策略不一致')
    return live
  }

  ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
    // This event precedes system prompt assembly. Validate in the section
    // callback so a bad selection aborts the turn rather than a notification.
    if (ctx.agentPresets.composedPreset(agent.ctx) === PRESET) pending.set(agent, { message, turn })
  })

  ctx.on('agent/status',({agent,status})=>{
    if(status!=='idle')return
    const b=bindings.get(agent)
    b?.cleanup?.()
    if(b){delete b.cleanup;delete b.resume;delete b.batch;delete b.continueStep;delete b.request}
  })
  ctx.provide('dshChatPolicy', {
    execute(input){
      const binding=bindings.get(input.agent)
      if(!binding?.batch||!isChat(input.agent))throw Error('工具未绑定到本轮 Chat')
      const run=binding.batch
      delete binding.batch
      return run(input)
    },
    prompt(agent) {
      if (!agent || !isChat(agent)) throw Error('DSH_CHAT: 预设未绑定')
      const claim = pending.get(agent)
      const previous=()=>bindings.has(agent)?currentPrompt(bindings.get(agent).system,find):restorePrompt(agent.session,find)
      if (!claim) return previous()
      const { body, system } = claim.message.source?.kind === 'retry'
        ? { body:retryBody(agent.session, claim.message) }
        : splitInput(claim.message,find)
      const binding = {
        sessionId: agent.id, userId: claim.message.id, turn: claim.turn, body,
        source: claim.message.source,
        files:files.take(agent.id,claim.message.content.map(b=>b.text).join('')),
        system: system ?? previous(),find,
      }
      bindings.set(agent, binding)
      pending.delete(agent)
      return binding.system
    },
  })

  ctx.on('agent/pre-step', async ({ agent, messages, turn, step }, next) => {
    if (!isChat(agent)) return next()
    const binding = bindings.get(agent)
    if(step>1){
      if(binding?.turn!==turn||!binding.resume||messages.length)return {kind:'reject'}
      const decision=await next()
      if(decision.kind==='reject'||decision.messages.length)return {kind:'reject'}
      binding.continueStep=step
      return decision
    }
    if (step !== 1 || binding?.turn !== turn || messages.length !== 1 ||
        binding.userId !== messages[0].id) return { kind: 'reject' }
    // Change only a locked Chat session, never the default or a blank draft.
    const permissions = ctx.permissionPresets
    const spec = permissions.resolve('read-only')
    if (spec.sandbox !== 'read-only' || spec.approval !== 'ask') throw Error('DSH_CHAT: 仅可查看预设配置不兼容')
    if (permissions.current(agent.session) !== 'read-only') permissions.set(agent.session, 'read-only')
    const decision = await next()
    if (decision.kind === 'reject') return decision
    if (decision.messages.length !== 1 || decision.messages[0].id !== binding.userId) {
      throw Error('DSH_CHAT: 已阻止额外上下文')
    }
    branches.claim(agent.session,messages[0].content.map(b=>b.text).join(''))
    binding.admitted = true
    binding.files??=outputScope(ctx,binding)
    // Preserve the original message identity and RPC receipt. The control
    // line remains in the inbox log but never becomes model input.
    return { ...decision, messages: [
      { ...messages[0], source:{ ...binding.source, kind:'user' },
        content: [{ type: 'text', text: binding.body }] },
    ] }
  })

  // A system replacement must belong to an open step in the v4 JSONL log.
  // The request hook runs between step/start and the frozen request snapshot.
  ctx.on('agent/request', async ({agent, turn, step}, next) => {
    if (!isChat(agent)) return next()
    const binding = bindings.get(agent)
    if(step>1&&binding?.continueStep===step&&binding.turn===turn&&binding.resume){
      const config=await next()
      binding.ready=true
      return config
    }
    if (!binding?.admitted || step !== 1 || binding.turn !== turn) throw Error('DSH_CHAT: 请求轮次不匹配')
    binding.admitted = false
    const config = await next()
    // Never conceal foreign sources, tools or injected context by filtering.
    // DSH reconciles the system prompt after this hook, before checkRequest.
    checkHistory(chatDialogue(agent.session.deriveMessages()).filter(m => m.role !== 'system'))
    prepareHistory(agent.session, turn, step)
    binding.ready = true
    return config
  })

  ctx.on('agent/request-error', async ({ agent }, next) => isChat(agent) ? undefined : next())

  ctx.on('llm/stream', (options, next) => {
    if (options.sessionId === undefined || projected.delete(options)) return next()
    const agent = ctx.agents.get(options.sessionId)
    if (!agent) {
      const session = ctx.sessions.get(options.sessionId)
      if (session && ctx.agentPresets.presetForSession(session) === PRESET) throw Error('DSH_CHAT: 会话尚未就绪')
      return next()
    }
    if (!isChat(agent)) {
      const request=workRequest(options)
      if(request===options)return next()
      projected.add(request)
      return ctx.llm.stream(request)
    }
    const binding = bindings.get(agent)
    if (agent.status !== 'running' || !binding?.ready) throw Error('DSH_CHAT: 缺少本轮授权')
    binding.ready = false
    if(binding.resume){
      const resume=binding.resume
      delete binding.resume
      delete binding.continueStep
      if(options.provider!==binding.request.provider||options.model!==binding.request.model||options.tools?.length)
        throw Error('Chat 续步配置发生变化')
      return chatStream(binding.request,binding,resume)
    }
    const grant=binding.files
    binding.files=undefined
    const messages=chatDialogue(options.messages)
    const selected=branchOptions(agent.session,messages.length===options.messages.length?options:{...options,messages})
    const request=refreshPrompts(selected)
    if(grant){
      binding.native=true
      binding.branch=selected!==options&&messages.length!==request.messages.length
      binding.request=request
      return chatStream(request,binding,()=>files.stream(ctx,grant,request,agent.session,binding))
    }
    if(request!==options)checkHistory(messages,find)
    // AgentLoop's snapshot is immutable. Send a separate filtered request
    // through the same DSH adapter and keep the original turn receipt.
    return chatStream(request,{...binding,branch:selected!==options},async function*(){
      request.signal?.throwIfAborted()
      let loaded
      const guided=guideRequest(request,binding,id=>{
        const skill=find(id)
        if(skill)loaded={id,skill}
        return skill
      })
      if(loaded)await recordSkillLoad(agent.session,binding,loaded.id,loaded.skill)
      if(guided===options)return yield* next()
      projected.add(guided)
      yield* ctx.llm.stream(guided)
    })
  })
}
