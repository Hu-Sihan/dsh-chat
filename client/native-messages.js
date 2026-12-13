// A read-only projection of DSH's SessionEventWindow, not a second history.
// Never forward raw events (tool payloads, signatures and credentials included).
function nativeMessages(){
  let messages=[],revision,steps=new Map()
  function accept({event}){
    const {type,data:d,seq,time}=event
    if(event.ignorable===true&&d?.v===1){
      if(type==='plugin:dsh-chat/files'&&Array.isArray(d.locations)&&d.locations.length<=5){
        const user=messages.findLast(m=>m.id==='u:'+d.userId)
        if(user)user.locations=d.locations.filter(s=>typeof s==='string'&&/^[a-f0-9]{64}\/content\.[a-z0-9]{1,10}$/i.test(s))
        return
      }
      if(type==='plugin:dsh-chat/tool'){
        const step=steps.get('a:'+d.turn+':'+d.step)
        if(!step||!Number.isInteger(d.index)||d.index<0||d.index>=6||
          !['read_attachment','process_attachment','create_file'].includes(d.tool)||
          !['running','done','failed','cancelled'].includes(d.status))return
        const calls=step.reply.calls??=[]
        // Never pass arguments, input bytes, raw tool results or call ids to the UI.
        const row={index:d.index,tool:d.tool,status:d.status,
          name:typeof d.name==='string'?d.name.slice(0,255):'',
          operation:['extract_text','format_json','dedupe_lines','sort_lines','replace_text'].includes(d.operation)?d.operation:''}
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
      const reply={id,role:'assistant',createdAt:time,blocks:[],model:null,prefix:false,status:'streaming'}
      step={reply,parts:[]}
      steps.set(id,step)
      messages.push(reply)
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
      reply.status=d.interrupted?'stopped':'done'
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
    reply.blocks=step.parts.filter(Boolean)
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
    return messages.filter(m=>m.role==='user'||m.calls?.length||m.blocks.length||m.status==='error'||(m===messages.at(-1)&&m.status==='streaming'))
  }
}
