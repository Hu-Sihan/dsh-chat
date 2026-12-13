// The DSH Gateway owns the authenticated carrier and the lifetime of this
// contribution. No endpoint, access token, or model credential enters the UI.
async function mountDemoRPC(ctx) {
  const codec = {mode:'src-json'}
  const requestCodec = {
    mode:'strict', typeSymbol:'dsh-chat#ReplyRequest',
    create:() => ({parse(value) {
      if (!value || typeof value.provider !== 'string' || typeof value.model !== 'string' ||
          !Array.isArray(value.messages)) throw Error('无效的 Chat 请求')
      return value
    }}),
  }
  const requestCodecForDecode={mode:'strict',typeSymbol:'dsh-chat#Decoded',create:()=>({parse(value){
    if(!value||typeof value.ticket!=='string'||typeof value.text!=='string')throw Error('无效的解码结果')
    return value
  }})}
  const poolCodec={mode:'strict',typeSymbol:'dsh-chat#PoolRequest',create:()=>({parse(value){
    if(!value||typeof value.workspace!=='string'||!['put','get','list','grant','revoke','wait'].includes(value.op))throw Error('无效的附件请求')
    return value
  }})}
  const service = 'dshChatDemo'
  const method = (name, fields = {}) => ({
    id:service+'/'+name, service, namespace:service, method:name,
    invocation:{kind:'direct'}, parameters:[], result:codec, ...fields,
  })
  await ctx.remote.$mount({package:'dsh-chat', descriptors:[
    method('catalog'),
    method('settings',{parameters:[{name:'request',wire:'request',source:'json',codec:{mode:'strict',
      typeSymbol:'dsh-chat#Settings',create:()=>({parse(q){
        if(!['read','add','remove','directory'].includes(q?.op))throw Error('无效的 Chat 设置')
        return q
      }})}}]}),
    method('branch',{parameters:[{name:'request',wire:'request',source:'json',codec:{mode:'strict',
      typeSymbol:'dsh-chat#Branch',create:()=>({parse(q){
        if(typeof q?.sessionId!=='string'||typeof q.target!=='string'||!['select','edit','cancel'].includes(q.op))throw Error('无效分支')
        return q
      }})}}]}),
    method('decoded',{parameters:[{name:'request',wire:'request',source:'json',codec:requestCodecForDecode}]}),
    method('pool',{parameters:[{name:'request',wire:'request',source:'json',codec:poolCodec}]}),
    method('reply', {
      mode:'stream', cancellation:{parameter:'signal'},
      parameters:[{name:'request', wire:'request', source:'json', codec:requestCodec}],
    }),
  ]})
  const bridge = ctx.get?.('remote.dshChatDemo') ?? ctx.remote.dshChatDemo
  return {
    async settings(q){
      const result=await bridge.settings(q)
      if(!result.ok)throw Error('无法访问 Chat 设置，请确认本机所有者权限')
      if(result.value?.error)throw Error(result.value.error)
      return result.value
    },
    async branch(q){
      const result=await bridge.branch(q)
      if(!result?.ok||!result.value)throw Error('无法更新分支，请确认会话空闲并重试')
      return result.value
    },
    async decoded(ticket,text){
      const result=await bridge.decoded({ticket,text})
      if(!result.ok||!result.value)throw Error('解码请求已过期')
    },
    async pool(request) {
      if (typeof bridge.pool!=='function') return null
      const result=await bridge.pool(request)
      if(!result.ok) throw Error('工作区附件操作失败')
      return result.value
    },
    async catalog() {
      const result = await bridge.catalog()
      if (!result.ok) throw Error('无法读取 DSH 模型列表')
      return result.value
    },
    async *reply(request, signal) {
      signal?.throwIfAborted()
      // MessageChannel preserves undefined, while the Gateway accepts JSON.
      const args = Object.fromEntries(Object.entries(request).filter(([,value]) => value !== undefined))
      const stream = bridge.reply(args, ...(signal ? [signal] : []))
      try {
        for await (const item of stream) {
          signal?.throwIfAborted()
          yield item
        }
        signal?.throwIfAborted()
      } finally {
        stream.dispose?.()
      }
    },
  }
}
