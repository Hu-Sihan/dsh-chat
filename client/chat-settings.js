function registerChatSettings(ctx,routes){
  let picker
  ctx.inject?.(['remote.directoryPicker'],scope=>{
    picker=scope.get?.('remote.directoryPicker')
    return ()=>{picker=undefined}
  })
  const css=`
  .dc-prefs{font:inherit;font-size:13px;line-height:1.55;color:var(--dsw-alias-label-primary,inherit);padding:2px 0 24px;
    --line:var(--dsw-alias-border-l2,color-mix(in srgb,currentColor 15%,transparent));
    --soft:color-mix(in srgb,currentColor 5%,transparent);--hint:var(--dsw-alias-label-secondary,color-mix(in srgb,currentColor 67%,transparent))}
  .dc-prefs *{box-sizing:border-box}
  .dc-prefs h3{font-size:14px;font-weight:600;margin:18px 0 10px}
  .dc-prefs h3:first-child{margin-top:0}
  .dc-prefs section{border:1px solid var(--line);border-radius:14px;overflow:hidden}
  .dc-prefs article{padding:14px 16px}
  .dc-prefs article+article{border-top:1px solid var(--line)}
  .dc-prefs p{color:var(--hint);white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px;margin:6px 0 0}
  .dc-prefs .line{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
  .dc-prefs .end{margin-left:auto}
  .dc-prefs button,.dc-prefs input,.dc-prefs textarea{font:inherit;color:inherit;background:transparent;border:1px solid var(--line);border-radius:8px;padding:6px 10px}
  .dc-prefs input{flex:1;min-width:140px}
  .dc-prefs textarea{resize:vertical;width:100%;margin:10px 0}
  .dc-prefs button{font-size:12px;cursor:pointer;padding:5px 10px;font-weight:500}
  .dc-prefs button:hover,.dc-prefs button.primary{background:var(--soft)}
  .dc-prefs button:disabled{opacity:.45;cursor:default}
  .dc-prefs small,.dc-prefs code{background:var(--soft);border-radius:6px;color:var(--hint);padding:2px 6px;font-size:11px}
  .dc-prefs [role=alert],.dc-prefs button.red{color:var(--dsw-alias-label-negative,#de615b)}
  .dc-prefs [role=status]{color:var(--hint)}
  .dc-prefs .content{max-height:156px;overflow-y:auto}
  .dc-prefs .status{font-size:12px;margin-top:8px}
  `
  function Panel(){
    const [model,setModel]=useState(null), [dir,setDir]=useState('')
    const [id,setId]=useState(''),[text,setText]=useState('')
    const [busy,setBusy]=useState(false),[note,setNote]=useState(null)
    const [add,setAdd]=useState(false),[remove,setRemove]=useState('')
    const file=useRef()
    const error=message=>setNote({error:true,message})
    async function request(q,message){
      if(busy)return
      setBusy(true);setNote(null)
      try{
        const result=await routes.settings(q)
        setModel(result)
        if(q.op==='read'||q.op==='directory')setDir(result.path)
        if(q.op==='add'){setId('');setText('');setAdd(false)}
        setRemove('')
        if(message)setNote({message})
      }catch(e){error(e.message)}
      finally{setBusy(false)}
    }
    useLayoutEffect(()=>{void request({op:'read'})},[])
    async function choose(){
      try{
        const result=await picker?.pick()
        if(!result?.ok)throw Error()
        if(result.value)setDir(result.value)
      }catch{error('目录选择器不可用，请直接填写绝对路径')}
    }
    async function importFile(event){
      const doc=event.target.files?.[0]
      event.target.value=''
      if(!doc)return
      try{
        if(doc.size>65536)throw Error()
        const raw=(await doc.text()).replace(/\r\n/g,'\n').trim()
        const header=/^---\n([\s\S]*?)\n---\n/.exec(raw)
        const name=header?.[1].match(/^name:\s*['"]?([a-z][a-z0-9-]*)['"]?\s*$/m)?.[1]
        const body=raw.slice(header?.[0].length??0).trim()
        if(!body||body.length>8192||body.includes('\0'))throw Error()
        setId(name??id);setText(body);setNote(null)
      }catch{error('请选择有效的 Markdown 文件，正文最多 8192 个字符')}
    }
    const button=(title,fn,cls='',disabled=false)=>h('button',{type:'button',onClick:fn,className:cls,disabled:busy||disabled},title)
    const status=note&&h('div',{role:note.error?'alert':'status',className:'status'},note.message)
    if(!model)return h('div',{className:'dc-prefs'},h('style',null,css),status||'正在读取 Chat 设置…',!busy&&h('div',{style:{marginTop:12}},button('重试',()=>request({op:'read'}))))
    return h('div',{className:'dc-prefs','data-dc-settings':''},h('style',null,css),
      h('h3',null,'临时文件处理目录'),
      h('section',null,h('article',null,
        h('div',{className:'line'},h('input',{'aria-label':'临时文件处理目录',value:dir,placeholder:model.defaultPath||'默认工作区/.dsh/chat',onChange:e=>setDir(e.target.value)}),
          picker?.pick&&button('浏览…',choose),
          button('保存',()=>request({op:'directory',path:dir},'目录已保存'),'primary',dir===model.path)),
        h('p',null,'新对话暂存：',model.effective||'尚无默认工作区'),
        h('p',null,'会话中的文件始终在所属工作区的 .dsh/chat 处理，完成后清理临时文件，结果保存到附件目录。'),
        (dir||model.path)&&h('div',{style:{marginTop:8}},button('恢复默认',()=>request({op:'directory',path:''},'已恢复默认目录'))))),
      h('h3',{className:'line'},'Chat Skills',h('span',{className:'end'},!add&&button('＋ 添加 Skill',()=>{setAdd(true);setRemove('');setNote(null)}))),
      h('section',null,
        add&&h('article',null,
          h('div',{className:'line'},h('input',{'aria-label':'Skill 标识',value:id,placeholder:'标识，例如 summarize',maxLength:64,onChange:e=>setId(e.target.value)}),
            h('input',{type:'file',hidden:true,accept:'.md,.txt',ref:file,onChange:importFile}),button('导入 SKILL.md',()=>file.current.click())),
          h('textarea',{rows:5,'aria-label':'Skill 内容',value:text,placeholder:'输入技能提示词，最多 8192 个字符',maxLength:8192,onChange:e=>setText(e.target.value)}),
          h('div',{className:'line'},button('取消',()=>{setAdd(false);setText('');setId('');setNote(null)}),
            button('添加',()=>request({op:'add',id:id.trim(),text},'已添加 Skill'),'primary',!id.trim()||!text.trim()))),
        model.skills.map(item=>h('article',{key:item.id,'data-skill':item.id},
          h('div',{className:'line'},h('b',null,({"chat-data": "数据分析", "chat-math": "数学计算", "chat-widget":"交互组件", "chat-write": "写作与润色", "chat-study": "引导学习", "chat-code": "代码与调试", "chat-plan": "计划与决策", "chat-summary": "摘要与纪要", "chat-office": "文档与表格", "chat-review": "资料核对", "chat-zh-audit": "中文表达审校", "chat-format": "结构化提取", "explain": "讲解", "translate": "翻译"})[item.id]??item.id),h('code',null,'#chat:'+item.id),
            item.builtin?h('small',{className:'end'},'内置 · 只读'):remove===item.id?
              h('div',{className:'line end'},button('取消',()=>setRemove('')),button('确认移除',()=>request({op:'remove',id:item.id},'已移除 Skill'),'red')):
              button('移除',()=>setRemove(item.id),'end')),
          h('p',{className:'content'},item.text)))),
      h('p',null,'默认按本轮问题自动匹配，或在消息首行输入 #chat:标识，换行写问题。后续沿用该技能，使用 #chat:off 关闭。'),status)
  }
  const id='dsh-chat'
  ctx.slots.inject('settings.section',()=>ctx.slots.register({name:'settings.section',id,order:60,label:()=>'Chat 设置'},Panel))
  ctx.slots.inject('settings.section.icon',()=>ctx.slots.register({name:'settings.section.icon',id},({size})=>icon('chat',size)))
}
