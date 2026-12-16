import {lookup} from './skills.mjs'

export const auditId='chat-zh-audit'
const style='中文回复直接回应问题。避免例行夸赞、复述提问、反复使用相同句式或结尾追问。短答不硬分点，有实际对照才用转折。尊重指定文风、引用、代码和输出格式。区分常见做法与必然限制。'
const polish='中文写作先核对谁做了什么、修饰范围和前后因果。保留原有事实和不确定性，不编造细节；只要求改稿时直接给成稿。'

// Route on the request, not an attachment label, example or quoted passage.
export function auditRequest(body=''){
  const ask=body.slice(0,12000).replace(/\[[^\]\n]*\]\(attach:\/\/[^\n]*?\)/g,'')
    .replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|\x60[^\n\x60]*\x60|“[^”]*”|^>.*$/gm,' ')
    .trim().split(/[：:\n]/,1)[0].slice(0,180)
  if(/(?:不要|不用|不需|无需|不必|别|禁止|请勿|不想).{0,8}(?:润色|改写|审校|校对|去|口癖)|^(?:请问|想知道)?(?:什么是|解释|如何|怎样|怎么)/i.test(ask))return false
  if(/(?:只|仅)(?:需|要)?(?:输出|返回|给出)\s*(?:json|csv|代码)|翻译成|译为|原样输出|(?:润色|审校|校对)(?:一下)?(?:英文|英语|日语|代码)|(?:润色|审校|校对|去\s*ai\s*味)(?:是|功能|工具|插件|指令|按钮|接口|原理)/i.test(ask))return false
  if(/(?:不要|不用|禁止|请勿|别|不准|无需|不使用).{0,6}(?:工具|技能|skill)/i.test(ask))return false
  const match=/(?:去(?:掉|除)?|消除|减少|降低|淡化|改掉|纠正|矫正|删掉|删去)\s*(?:一下|一些|一点|这(?:段|篇)(?:话|文字|文章)?(?:里|中)?的?)?\s*(?:ai\s*(?:写作|生成|风格|的)?\s*(?:痕迹|味|腔|感|口癖)|机翻腔|机器味|口癖|套话)|(?:润色|审校|校对|审稿|改病句|中文表达审查)|(?:检查|找出|修改|分析|核对).{0,18}(?:病句|语病|主谓|动宾|词性|搭配|修饰范围)|(?:改得|写得|改成).{0,6}(?:自然|人话|口语)/i.test(ask)
  return match?ask:''
}

// Never change the stored prompt or reprocess streamed text. Tool-enabled
// sessions load the detailed skill via DSH; plain chat has no skill executor.
export function expressionGuide(body, pinned, useTools=false, load=lookup){
  if(pinned && pinned!==auditId && pinned!=='chat-write')return ''
  const audit=!pinned && auditRequest(body)
  const writing=pinned==='chat-write'||audit||/写作|起草|改写|文案|写一封/.test(body)
  return [style,writing?polish:'',audit&&!useTools?load(auditId).text:''].filter(Boolean).join('\n')
}

export function guideRequest(request,binding,load=lookup){
  const pinned=binding.system.match(/\[Chat Skill ([a-z0-9-]+) v/)?.[1]
  const selected=pinned?load(pinned):null
  const guide=expressionGuide(binding.body,pinned,false,load)
  if(!guide&&!selected)return request
  const i=request.messages.findLastIndex(m=>m.role==='system')
  if(i<0)return request
  const m=request.messages[i], block=m.content[0]
  if(selected&&!block.text.endsWith('\n'+selected.text))throw Error('Chat 技能版本不一致')
  if(!guide)return request
  return {...request,messages:request.messages.with(i,{...m,content:[{...block,text:block.text+'\n'+guide}]})}
}
