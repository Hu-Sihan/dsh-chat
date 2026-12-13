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
  // A client may hot-reload before its Host. Both a missing endpoint and an
  // owner rejection can arrive as gateway/internal on older DSH carriers.
  function settingsFailure(error) {
    const code=error?.code
    const message=typeof error?.message==='string'?error.message:''
    if(code==='remote-access/denied'||message.includes('仅限本机所有者使用')||message.includes('remote-access/denied'))
      return {message:'Chat 设置仅限本机所有者使用。请从本机 DSH NEXT 打开。'}
    if(['gateway/invocation-unavailable','gateway/method-unavailable','gateway/service-unavailable',
        'gateway/definition-unavailable','gateway/lookup-not-found','gateway/provider-mismatch'].includes(code)||
       /no active Remote method exports this endpoint|dshChatDemo\/settings.*(?:not registered|not found)/i.test(message))
      return {retry:true,message:'Chat 设置接口尚未加载。请重试；如果刚更新过插件，请从托盘完全退出 DSH NEXT，再重新打开。'}
    if(['gateway/peer-disposed','gateway/context-unavailable','gateway/lookup-unavailable','gateway/internal'].includes(code)||
       /disconnected|connection (?:closed|lost)|failed to fetch|networkerror/i.test(message))
      return {retry:true,message:'暂时无法连接 Chat 设置服务。请重试；如果刚更新过插件，请完全退出并重新打开 DSH NEXT。'}
    return {message:'未能访问 Chat 设置，请检查插件状态并重试。'}
  }
  async function settings(q) {
    // Only repeat reads. A timed-out write may already have been committed.
    const delays=q.op==='read'?[200,600]:[]
    for(let attempt=0;;attempt++){
      let result
      try{
        const current=ctx.get?.('remote.dshChatDemo')??bridge
        result=typeof current?.settings==='function'
          ?await current.settings(q):{ok:false,error:{code:'gateway/method-unavailable'}}
      }catch(error){result={ok:false,error}}
      if(result?.ok){
        if(result.value?.error)throw Error(result.value.error)
        if(!Array.isArray(result.value?.skills)||typeof result.value.path!=='string')
          throw Error('Chat 设置返回的格式不兼容。请检查插件版本并重新打开 DSH NEXT。')
        return result.value
      }
      const failure=settingsFailure(result?.error)
      if(!failure.retry||attempt>=delays.length)throw Error(failure.message)
      await new Promise(resolve=>setTimeout(resolve,delays[attempt]))
    }
  }
  return {
    settings,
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
