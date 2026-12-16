// A read-only projection of DSH's SessionEventWindow, not a second history.
// Never forward raw events (tool payloads, signatures and credentials included).
// One native stats contribution per persisted host load. Model calls are
// already folded by DSH. Never convert candidate lists or prompts to calls.
function registerChatSkillStats(ctx){
  const events=ctx.uiConversation?.events
  if(!events?.register)return
  events.register({
    kind:'dsh-chat-skill-load',target:'stats',
    match(event){
      if(event.type!=='plugin:dsh-chat/skill'||event.ignorable!==true)return null
      const d=event.data
      if(d?.v!==1||!Number.isSafeInteger(d.turn)||d.turn<1||!Number.isSafeInteger(d.step)||d.step<1||
          typeof d.name!=='string'||!/^[a-z][a-z0-9-]{0,63}$/.test(d.name))return null
      return {id:'chat-load:'+event.seq,role:'start'}
    },
    start:(_,match)=>match.event.data,
    update:context=>context.state,
    publication:()=> 'immediate',
    buildViewNode(context){
      if(!context.start)return null
      const {event,location}=context.start
      const {turn,step,name,chars}=event.data
      const call={callId:context.id,seq:event.seq,name:'skill',hint:name,
        args:JSON.stringify({name}),text:'宿主加载 · '+name,inner:true,
        chars:Number.isSafeInteger(chars)&&chars>=0&&chars<=8192?chars:null,
        error:false,truncated:false,lines:null,added:null,removed:null,before:null,after:null,
        ms:null,startedAt:null,endedAt:null}
      return {key:context.key,kind:context.kind,id:context.id,target:'stats',
        anchorSeq:event.seq,location,data:{kind:'inner',turn,step,calls:[call]}}
    }
  })
}
// Project the native snapshots, not the underlying session. Keep DSH's
// original turn numbers and sequence IDs so tool-result navigation survives.
function branchInspection(entries){
  const read=item=>item.event??item
  const cursor=entries.findLastIndex(item=>{
    const e=read(item)
    return e.type==='plugin:dsh-chat/path'&&e.ignorable===true&&e.data?.v===1
  })
  if(cursor<0)return null
  const graph=branchGraph(entries)
  const path=new Set(graph.missing?[]:graph.path)
  const turns=new Set(),users=new Set(),seqTurn=new Map()
  const steps=new Map()
  let turn,questionTurn
  for(const [index,item] of entries.entries()){
    const e=read(item),d=e.data
    if(e.type==='turn/start'||e.type==='step/start')turn=d.turn
    const n=d?.turn??turn
    if(Number.isSafeInteger(n))seqTurn.set(e.seq,n)
    if((e.type==='step/start'||e.type==='assistant/message')&&Number.isSafeInteger(d.step)&&d.step>0){
      if(!steps.has(n))steps.set(n,new Set())
      steps.get(n).add(d.step)
    }
    if(e.type==='user/message'&&e.surfaceOp==='append'&&d.source?.kind==='user'){
      const id='u:'+d.id
      if(path.has(id)){
        users.add(e.seq)
        if(graph.tip===id)questionTurn=n
        // A selected question retains its input only. Include new, streaming
        // or failed work before its terminal assistant message exists.
        if(index>cursor&&Number.isSafeInteger(n)&&!graph.nodes.has('a:'+n+':1'))turns.add(n)
      }
    }
    if(e.type==='turn/end')turn=undefined
  }
  for(const id of path)if(id.startsWith('a:'))turns.add(Number(id.split(':')[1]))
  // Only localize the label, never rewrite a durable DSH id. Tool links,
  // step details and row state must still refer to the original event.
  const numbers=new Map([...turns].sort((a,b)=>a-b).map((n,i)=>[n,i+1]))
  const counts={turns:numbers.size,steps:[...turns].reduce((sum,n)=>sum+(steps.get(n)?.size??0),0)}
  if(Number.isSafeInteger(questionTurn)&&!turns.has(questionTurn))numbers.set(questionTurn,numbers.size+1)
  const keep=x=>turns.has(x.turn??x.call?.turn??seqTurn.get(x.seq??x.startSeq))
  return {
    label(t){
      if(typeof t!=='function')return t
      return (key,params,...rest)=>{
        if((key==='turn.label'||key==='turn.toggle.aria')&&numbers.has(params?.turn))
          return t(key,{...params,turn:numbers.get(params.turn)},...rest)
        if(key==='stats.counts')return t(key,{...params,...counts},...rest)
        return t(key,params,...rest)
      }
    },
    activity(value){return value==null?value:{...value,...counts}},
    stats(snapshot){
      const selected=snapshot.turns.filter(keep)
      return {...snapshot,turns:selected,stepCount:selected.reduce((n,t)=>n+t.steps.length,0)}
    },
    trajectory(snapshot){
      const eventNodes=snapshot.eventNodes.filter(n=>n.kind==='user'?users.has(n.seq):keep(n))
      const eventLocations=new Map(),callSchemas=new Map()
      const collect=node=>{
        if(snapshot.callSchemas.has(node.callId))callSchemas.set(node.callId,snapshot.callSchemas.get(node.callId))
        node.subCalls?.forEach(collect)
      }
      for(const node of eventNodes){
        if(snapshot.eventLocations.has(node.seq))eventLocations.set(node.seq,snapshot.eventLocations.get(node.seq))
        if(node.callId)collect(node)
      }
      const runningCalls=snapshot.runningCalls.filter(keep)
      runningCalls.forEach(collect)
      return {...snapshot,eventNodes,eventLocations,callSchemas,runningCalls,
        requests:snapshot.requests.filter(keep),
        systemPrompts:snapshot.systemPrompts?.filter(keep),
        partial:snapshot.partial&&keep(snapshot.partial)?snapshot.partial:null}
    }
  }
}

// Slot entries own their injected hooks, locale, image outlets and paging.
// Keep the original components. Only the Chat frame supplies a window;
// neither the Work frame nor the shared target store receives filtered data.
function installBranchInspection(ctx){
  const slots=ctx.slots
  if(!slots.entriesOfSlot||!slots.subscribe||!React.createContext)return node=>node
  const Scope=React.createContext(null)
  const slot='conversation.view',dock='conversation.composer.dock'
  function Scoped({id,children}){
    const source=(ctx.get?.('sessions')??ctx.sessions).binding(id)?.eventSource
    const revision=useStore(source,s=>s.revision)
    const filter=React.useMemo(()=>source?branchInspection(source.getSnapshot().entries):null,[source,revision])
    return h(Scope.Provider,{value:filter},children)
  }
  ctx.effect(()=>{
    const bound=new Map()
    function refresh(){
      const entries=new Set(slots.entriesOfSlot(slot).filter(e=>['stats','trajectory'].includes(e.options?.id)))
      for(const entry of slots.entriesOfSlot(dock))if(entry.options?.id==='activity')entries.add(entry)
      for(const [entry,undo] of bound)if(!entries.has(entry)){undo();bound.delete(entry)}
      for(const entry of entries){
        const id=entry.options?.id
        if(bound.has(entry))continue
        const Native=entry.component
        if(!Object.getOwnPropertyDescriptor(entry,'component')?.writable)continue
        if(typeof Native!=='function'&&Native?.$$typeof!==Symbol.for('react.memo'))continue
        const key=id==='stats'?'useStats':'useTrajectory'
        function Inspection(props){
          const filter=React.useContext(Scope)
          if(!filter)return h(Native,props)
          if(id==='activity')return h(Native,{...props,t:filter.label(props.t),
            useProjection:(name,...args)=>{
              const value=props.useProjection(name,...args)
              return name==='sessionStats'?filter.activity(value):value
            }})
          return typeof props[key]==='function'?h(Filtered,{filter,props}):h(Native,props)
        }
        function Filtered({filter,props}){
          const snapshot=props[key](value=>value)
          const visible=React.useMemo(()=>filter[id](snapshot),[filter,snapshot])
          const face={...props,t:filter.label(props.t),[key]:select=>select(visible)}
          if(id==='stats')face.useProjection=(name,...args)=>{
            const value=props.useProjection(name,...args)
            return name==='sessionStats'||name==='tokenUsage'?undefined:value
          }
          return h(Native,face)
        }
        entry.component=Inspection
        bound.set(entry,()=>{if(entry.component===Inspection)entry.component=Native})
      }
    }
    const stop=slots.subscribe(slot,refresh),stopDock=slots.subscribe(dock,refresh)
    refresh()
    return ()=>{stop();stopDock();for(const undo of bound.values())undo();bound.clear()}
  })
  return (node,id)=>h(Scoped,{id},node)
}
function nativeMessages(){
  let messages=[],revision,steps=new Map()
  function accept({event}){
    const {type,data:d,seq,time}=event
    if(type==='user/message'&&event.surfaceOp==='append'&&d.source?.kind==='skill-invocation'){
      const reply=messages.at(-1)
      const name=d.source.name
      if(reply?.role!=='assistant'||typeof name!=='string'||!/^[a-z][a-z0-9-]{0,63}$/.test(name))return
      const calls=reply.calls??=[]
      if(calls.length<4)calls.push({index:-1-calls.length,skill:true,origin:'host',at:0,time,tool:'skill',name,operation:'',status:'done'})
      return
    }
    if(type==='tool/call'||type==='tool/result'){
      const step=steps.get('a:'+d.turn+':'+d.step)
      if(!step)return
      if(type==='tool/call'){
        if(!['skill','read_attachment','process_attachment','create_file','calculate','analyze_table','create_chart','get_time','search_attachment','web_search'].includes(d.name))return
        const calls=step.reply.calls??=[]
        const row={index:calls.length,at:step.reply.blocks.length,time,tool:d.name,skill:d.name==='skill',origin:'model',name:'',operation:'',status:'running'}
        if(row.skill){
          try{
            const args=typeof d.arguments==='string'?JSON.parse(d.arguments):d.arguments
            if(typeof args?.name==='string'&&/^[a-z][a-z0-9-]{0,63}$/.test(args.name))row.name=args.name
          }catch{} // Invalid arguments stay unnamed until the result.
        }
        if(calls.length>=28)return
        calls.push(row)
        step.pending.set(d.callId,row)
      }else{
        const row=step.pending.get(d.message?.toolCallId)
        if(!row)return
        step.pending.delete(d.message.toolCallId)
        row.status=d.meta?.skipped?'skipped':d.message.isError?'failed':'done'
        row.ms=Math.max(0,time-row.time)
        if(typeof d.meta?.name==='string')row.name=d.meta.name.slice(0,255)
        if(typeof d.meta?.operation==='string')row.operation=d.meta.operation.slice(0,32)
        if(d.message.isError&&d.error?.name==='ChatToolError'&&typeof d.error.reason==='string')
          row.error=d.error.reason.slice(0,600)
      }
      return
    }
    if(event.ignorable===true&&d?.v===1){
      if(type==='plugin:dsh-chat/files'&&Array.isArray(d.locations)&&d.locations.length<=5){
        const user=messages.findLast(m=>m.id==='u:'+d.userId)
        if(user)user.locations=d.locations.filter(s=>typeof s==='string'&&/^[a-f0-9]{64}\/content\.[a-z0-9]{1,10}$/i.test(s))
        return
      }
      if(type==='plugin:dsh-chat/output'){
        const step=steps.get('a:'+d.turn+':'+d.step)
        if(!step||typeof d.name!=='string'||!d.name||d.name.length>255||/[\\/\x00-\x1f]/.test(d.name)||
          typeof d.location!=='string'||!/^[a-f0-9]{64}\/content\.[a-z0-9]{1,10}$/i.test(d.location))return
        const files=step.reply.outputs??=[]
        if(files.length<10&&!files.some(f=>f.location===d.location))files.push({name:d.name,location:d.location})
        return
      }
      if(type==='plugin:dsh-chat/skill'){
        const step=steps.get('a:'+d.turn+':'+d.step)
        if(!step||typeof d.name!=='string'||!/^[a-z][a-z0-9-]{0,63}$/.test(d.name))return
        const calls=step.reply.calls??=[]
        if(!calls.some(c=>c.skill&&c.name===d.name)&&calls.length<4)
          calls.push({index:-1-calls.length,skill:true,origin:'host',at:0,time,tool:'skill',name:d.name,operation:'',status:'done'})
        return
      }
      if(type==='plugin:dsh-chat/tool'){
        const step=steps.get('a:'+d.turn+':'+d.step)
        if(!step||!Number.isInteger(d.index)||d.index<0||d.index>=24||
          !['read_attachment','process_attachment','create_file','calculate','analyze_table','create_chart','get_time','search_attachment'].includes(d.tool)||
          !['running','done','failed','cancelled','skipped'].includes(d.status))return
        const calls=step.reply.calls??=[]
        // Never pass arguments, input bytes, raw tool results or call ids to the UI.
        const prior=calls.find(c=>c.index===d.index)
        const row={index:d.index,tool:d.tool,status:d.status,time:prior?.time??time,
          at:Number.isSafeInteger(d.at)&&d.at>=0?d.at:prior?.at??step.parts.length,
          legacy:!Number.isSafeInteger(d.at),
          ms:Number.isSafeInteger(d.ms)&&d.ms>=0?d.ms:undefined,
          name:typeof d.name==='string'?d.name.slice(0,255):'',
          operation:['extract_text','format_json','dedupe_lines','sort_lines','replace_text','edit_office','convert_pdf','calculate','analyze_table','create_chart','get_time','search_attachment'].includes(d.operation)?d.operation:''}
        const index=calls.findIndex(c=>c.index===row.index)
        if(index<0)calls.push(row)
        else calls[index]=row
        return
      }
    }
    if(type==='user/message'&&event.surfaceOp==='append'&&d.source?.kind==='user'){
      const content=d.content.filter(b=>b.type==='text').map(b=>b.text).join('\n')
      // A step starts before DSH appends its human input. Keep an
      // as-yet empty typing indicator after the incoming question.
      const tail=messages.at(-1)
      const pending=tail?.status==='streaming'&&!tail.blocks.length
      messages.splice(messages.length-(pending?1:0),0,{role:'user',id:'u:'+d.id,createdAt:time,content,files:[]})
      return
    }
    if(type==='turn/end'&&d.reason?.kind!=='error'){
      const last=steps.get('a:'+d.turn+':1')?.reply
      if(last?.status==='streaming')last.status=d.reason?.kind==='completed'?'done':'stopped'
      return
    }
    if(type==='turn/end'&&d.reason?.kind==='error'){
      const last=messages.at(-1)
      const error={kind:'stream',message:d.reason.error?.message||'生成失败，请重试'}
      if(last?.role==='assistant')Object.assign(last,{status:'error',error})
      else messages.push({role:'assistant',id:'error:'+seq,createdAt:time,status:'error',error,blocks:[],model:null,prefix:false})
      return
    }
    if(type!=='assistant/live-chunk'&&type!=='assistant/message'&&type!=='step/start')return
    if(type==='assistant/message'&&event.surfaceOp!=='append')return
    const id='a:'+d.turn+':'+d.step
    let step=steps.get(id)
    if(!step){
      const first=steps.get('a:'+d.turn+':1')
      const reply=first?.reply??{id:'a:'+d.turn+':1',role:'assistant',createdAt:time,blocks:[],model:null,prefix:false,status:'streaming'}
      step={reply,parts:[],prefix:reply.blocks,pending:new Map()}
      steps.set(id,step)
      if(!first)messages.push(reply)
    }
    const {reply}=step
    if(type==='step/start'||reply.status!=='streaming')return
    function block(index,kind,text,end){
      const previous=step.parts[index]
      if(kind==='text')return {type:'text',text}
      if(kind==='reasoning')return {type:'thinking',thinking:text,
        startedAt:previous?.startedAt??(end?undefined:time),endedAt:end?time:undefined}
    }
    if(type==='assistant/message'){
      // Settlement replaces transient chunks, including when replaying JSONL.
      step.parts=d.message.content.map((b,i)=>block(i,b.type,b.text??'',true))
      // Persisted block boundaries carry the original clock, not replay time.
      for(const item of d.stream??[]){
        if(item.type!=='chunk')continue
        const part=step.parts[item.chunk.index]
        if(part?.type!=='thinking')continue
        if(item.chunk.type==='block-start')part.startedAt=item.time
        if(item.chunk.type==='block-end')part.endedAt=item.time
      }
      // Older records had no block offset. Only infer one when the stream clock survived.
      for(const call of reply.calls??[]){
        if(!call.legacy||!Number.isFinite(call.time))continue
        const starts=(d.stream??[]).filter(i=>i.type==='chunk'&&i.chunk.type==='block-start'&&Number.isFinite(i.time))
        if(starts.length)call.at=starts.filter(i=>i.time<=call.time).length
      }
      reply.status=d.interrupted?'stopped':d.message.content.some(b=>b.type==='tool-call')?'streaming':'done'
    }else{
      if(step.attempt!==d.attemptId){
        step.attempt=d.attemptId
        step.parts=[]
      }
      const c=d.chunk,i=c.index,prev=step.parts[i]
      if(c.type==='block-start')step.parts[i]=block(i,c.blockType,'',false)
      else if(c.type==='block-end')step.parts[i]=block(i,c.block.type,c.block.text??'',true)
      else if(c.type==='text-delta')step.parts[i]=block(i,'text',(prev?.text??'')+c.text,false)
      else if(c.type==='reasoning-delta')step.parts[i]=block(i,'reasoning',(prev?.thinking??'')+c.text,false)
    }
    reply.blocks=step.prefix.concat(step.parts.filter(Boolean))
    // Keep the Markdown fallback in native history, not a second copy above the cards.
    if(reply.outputs?.length){
      const trailer='\n\n'+reply.outputs.map(f=>'['+f.name+'](attach://'+f.location+')').join('\n\n')
      const last=reply.blocks.at(-1)
      if(last?.type==='text'&&last.text.endsWith(trailer)){
        if(last.text===trailer)reply.blocks.pop()
        else reply.blocks[reply.blocks.length-1]={...last,text:last.text.slice(0,-trailer.length)}
      }
    }
    reply.thinking=reply.blocks.some(b=>b.type==='thinking')
  }
  return window=>{
    if(!window)return []
    if(window.revision===undefined||revision!==window.revision){
      const append=revision!==undefined&&window.revision===revision+1&&window.change?.kind==='append'
      if(!append){messages=[];steps=new Map()}
      for(const entry of append?window.change.entries:window.entries)accept(entry)
      revision=window.revision
    }
    return messages.filter(m=>m.role==='user'||m.outputs?.length||m.calls?.length||m.blocks.length||m.status==='error'||(m===messages.at(-1)&&m.status==='streaming'))
  }
}
