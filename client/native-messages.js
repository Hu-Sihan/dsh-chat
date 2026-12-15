// A read-only projection of DSH's SessionEventWindow, not a second history.
// Never forward raw events (tool payloads, signatures and credentials included).
function nativeMessages(){
  let messages=[],revision,steps=new Map()
  function accept({event}){
    const {type,data:d,seq,time}=event
    if(type==='user/message'&&event.surfaceOp==='append'&&d.source?.kind==='skill-invocation'){
      const reply=messages.at(-1)
      const name=d.source.name
      if(reply?.role!=='assistant'||typeof name!=='string'||!/^[a-z][a-z0-9-]{0,63}$/.test(name))return
      const calls=reply.calls??=[]
      if(calls.length<4)calls.push({index:-1-calls.length,skill:true,at:0,time,tool:'skill',name,operation:'',status:'done'})
      return
    }
    if(type==='tool/call'||type==='tool/result'){
      const step=steps.get('a:'+d.turn+':'+d.step)
      if(!step)return
      if(type==='tool/call'){
        if(!['skill','read_attachment','process_attachment','create_file','calculate','analyze_table','create_chart','get_time','search_attachment','web_search'].includes(d.name))return
        const calls=step.reply.calls??=[]
        const row={index:calls.length,at:step.reply.blocks.length,time,tool:d.name,skill:d.name==='skill',name:'',operation:'',status:'running'}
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
          calls.push({index:-1-calls.length,skill:true,at:0,time,tool:'skill',name:d.name,operation:'',status:'done'})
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
