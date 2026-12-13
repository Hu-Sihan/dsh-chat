import {branchGraph} from './branch-model.mjs'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'

// The record writer must come from the same module as the Session (private
// fields). Never ship a second copy of DSH in the plugin.
export async function recordWriter(session){
  const spec='@deepseek-ai/dsh-session'
  const urls=[]
  if(process.resourcesPath){
    try{urls.push(pathToFileURL(createRequire(join(process.resourcesPath,'app.asar','package.json')).resolve(spec)).href)}catch{}
  }
  // Desktop child processes can be launched from DSH's entry module
  // without Electron's resourcesPath.
  if(process.argv[1]&&/[/\\]app\.asar[/\\]/i.test(process.argv[1])){
    try{urls.push(pathToFileURL(createRequire(process.argv[1]).resolve(spec)).href)}catch{}
  }
  try{urls.push(import.meta.resolve(spec))}catch{}
  for(const url of new Set(urls)){
    const api=await import(url)
    if(api.Session&&session instanceof api.Session&&api.appendPluginRecord)return api.appendPluginRecord
  }
  throw Error('DSH 未提供当前会话的分支记录接口')
}

export function branchHost(ctx,isChat){
  const armed=new WeakMap()
  function get(id){
    const agent=ctx.agents.get(id)
    const session=agent?.session??ctx.sessions.get(id)
    if(!session||session.id!==id||ctx.agentPresets.presetForSession(session)!=='dsh-chat'||
      (agent&&(!isChat(agent)||agent.status!=='idle')))throw Error('Chat 会话未就绪或正在回复')
    return session
  }
  const write=(append,session,tip)=>append(session,'plugin:dsh-chat/path',{v:1,tip})
  return {
    async change(q){
      if(!q||typeof q.sessionId!=='string'||typeof q.target!=='string'||!['select','edit','cancel'].includes(q.op))
        throw Error('无效分支操作')
      const session=get(q.sessionId)
      if(q.op==='cancel'){
        if(armed.get(session)?.token===q.token)armed.delete(session)
        return true
      }
      const append=await recordWriter(session)
      if(get(q.sessionId)!==session)throw Error('会话已变更')
      const graph=branchGraph(session.snapshotEvents())
      const node=graph.nodes.get(q.target)
      if(!node||graph.tip!==q.expected)throw Error('分支已变更，请刷新')
      if(q.op==='edit'){
        if(node.role!=='user'||!graph.path.includes(node.id)||typeof q.text!=='string'||!q.text.trim())throw Error('不可编辑此消息')
        const token=randomUUID()
        armed.set(session,{token,append,expected:q.expected,parent:node.parentId,text:q.text,until:Date.now()+60000})
        return token
      }
      armed.delete(session)
      if(graph.tip!==node.id)write(append,session,node.id)
      return true
    },
    claim(session,text){
      const intent=armed.get(session)
      if(!intent)return
      armed.delete(session)
      if(intent.until<Date.now()||intent.text!==text||branchGraph(session.snapshotEvents()).tip!==intent.expected)
        throw Error('编辑已过期，请重新选择消息')
      write(intent.append,session,intent.parent)
    },
  }
}

// Validate the ordinary DSH surface before selecting anything. The cursor
// never supplies message content or restores failed/removed model messages.
export function branchOptions(session,options){
  const graph=branchGraph(session.snapshotEvents())
  if(!graph.branched)return options
  const ids=new Set(graph.path.map(id=>graph.nodes.get(id).messageId))
  const messages=options.messages.filter(m=>m.role==='system'||ids.has(m.id))
  if(messages.at(-1)!==options.messages.at(-1))throw Error('分支末尾与当前问题不一致')
  return {...options,messages}
}
