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
    if(!value||typeof value.workspace!=='string'||!['put','get','list','grant','search','revoke','wait'].includes(value.op))throw Error('无效的附件请求')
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
  function endpointMissing(code,message) {
    return ['gateway/invocation-unavailable','gateway/method-unavailable','gateway/service-unavailable',
        'gateway/definition-unavailable','gateway/lookup-not-found','gateway/provider-mismatch'].includes(code)||
       /no active Remote method exports this endpoint|dshChatDemo\/(settings|pool).*(?:not registered|not found)/i.test(message)
  }
  function denied(code,message){
    return code==='remote-access/denied'||message.includes('仅限本机所有者使用')||message.includes('remote-access/denied')
  }
  function settingsFailure(error) {
    const code=error?.code
    const message=typeof error?.message==='string'?error.message:''
    if(denied(code,message))
      return {message:'Chat 设置仅限本机所有者使用。请从本机 DSH NEXT 打开。'}
    if(endpointMissing(code,message))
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
  const poolErrors={
    WORKSPACE:'找不到会话所属工作区，请确认目录仍可用，再重新打开该会话。',
    SELECTION:'附件与本轮引用不一致，请重新添加附件。',
    DIRECTORY:'附件目录不是普通目录，请检查工作区的 .dsh、attachments 和 chat 目录。',
    ACCESS:'没有附件目录的访问权限，请检查工作区及临时目录的读写权限。',
    SPACE:'附件存储空间不足，请清理磁盘后重试。',
    CONTENT:'文件名或附件内容无效，请重新选择文件（合计不超过 20 MB）。',
    OBJECT:'附件不存在或已损坏，请从原文件重新添加。',
    TEMP:'临时目录不可用，请检查 Chat 设置中的目录。'
  }
  async function pool(q){
    const searchOnly=q.op==='search'
    const phase=({put:'保存附件',get:'读取附件',list:'列出附件',grant:'授权本轮附件',wait:'等待附件解码',revoke:'撤销附件授权'})[q.op]
    const reload='请从托盘完全退出 DSH NEXT，重新打开后再试。'
    for(let i=0;;i++){
      let r
      try{
        // An existing conversation can outlive the remote service it opened with.
        const current=ctx.get?ctx.get('remote.dshChatDemo'):ctx.remote.dshChatDemo
        if(typeof current?.pool==='function')r=await current.pool(q)
        else if(i<2){await new Promise(done=>setTimeout(done,i?600:200));continue}
        else r={ok:false,error:{code:'gateway/method-unavailable'}}
      }catch(error){r={ok:false,error}}
      if(r?.ok)return r.value
      const code=r?.error?.code
      const message=typeof r?.error?.message==='string'?r.error.message:''
      if(searchOnly){
        if(denied(code,message))throw Error('智能搜索仅限本机所有者使用。')
        // Only P49's explicit rejection of the new operation permits a legacy grant.
        if(q.op==='search'&&/DSH_POOL:(CONTENT|STORAGE)/.test(message)){
          q={...q,op:'grant',webSearch:true,locations:[]}
          continue
        }
        if(endpointMissing(code,message)||/DSH_POOL:|Invalid file selection/.test(message))
          throw Error('智能搜索接口未加载。'+reload)
        throw Error('智能搜索授权失败，请检查当前会话与插件连接。')
      }
      if(denied(code,message))throw Error('工作区附件仅限本机所有者使用。')
      const reason=/DSH_POOL:([A-Z]+)/.exec(message)?.[1]
      if(poolErrors[reason])throw Error(phase+'失败：'+poolErrors[reason])
      if(endpointMissing(code,message)){
        // Never replay an acknowledged write, grant or long poll.
        if(i<2&&['list','get'].includes(q.op)){await new Promise(done=>setTimeout(done,i?600:200));continue}
        throw Error(phase+'失败：附件接口尚未加载。'+reload)
      }
      if(q.op==='grant'&&message.includes('工作区附件不可用'))throw Error('附件已归档，但后端未能授权本轮附件。'+reload)
      if(message.includes('Invalid file selection'))throw Error(poolErrors.SELECTION)
      if(reason==='STORAGE'||message.includes('工作区附件不可用'))throw Error(phase+'失败，请检查工作区附件目录及临时目录。')
      throw Error(phase+'失败，请检查插件连接后重试。')
    }
  }
  return {
    settings,pool,
    async branch(q){
      const result=await bridge.branch(q)
      if(!result?.ok||!result.value)throw Error('无法更新分支，请确认会话空闲并重试')
      return result.value
    },
    async decoded(ticket,text){
      const result=await bridge.decoded({ticket,text})
      if(!result.ok||!result.value)throw Error('解码请求已过期')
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
