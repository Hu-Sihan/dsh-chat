// Exercise the compiled upstream demo in a fresh browser profile. Only the
// parent transport is simulated. React, streaming, branches and IndexedDB are real.
import {test, before, after} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync, readFileSync, readdirSync} from 'node:fs'
import {createRequire} from 'node:module'
import {homedir} from 'node:os'
import {join} from 'node:path'

const require=createRequire(import.meta.url)
const local=join(homedir(),'AppData','Local')
const origin='https://demo.test'
const html=readFileSync(process.env.DSH_DEMO_HTML || new URL('../temp/demo-build/app.html',import.meta.url),'utf8')

function playwright(){
  if(process.env.DSH_PLAYWRIGHT) return require(process.env.DSH_PLAYWRIGHT)
  for(const name of ['playwright','playwright-core']){
    try{return require(name)}catch{}
  }
  const cache=join(local,'npm-cache','_npx')
  if(existsSync(cache))for(const id of readdirSync(cache)){
    const path=join(cache,id,'node_modules','playwright-core')
    if(existsSync(join(path,'package.json')))return require(path)
  }
  throw Error('Set DSH_PLAYWRIGHT to an installed playwright-core directory')
}

let browser
before(async()=>{
  const executablePath=process.env.DSH_CHROMIUM || [
    join(local,'ms-playwright','chromium_headless_shell-1234','chrome-headless-shell-win64','chrome-headless-shell.exe'),
    join(process.env.ProgramFiles || 'C:/Program Files','Google','Chrome','Application','chrome.exe'),
  ].find(path=>existsSync(path))
  browser=await playwright().chromium.launch({headless:true,executablePath})
})
after(async()=>browser?.close())

const button=(frame,name)=>frame.getByRole('button',{name,exact:typeof name==='string'})
const models=[
  {provider:'deepseek',model:'mock',name:'测试模型',efforts:[{id:'high',name:'高'},{id:'max',name:'最高'}]},
  {provider:'custom',model:'second',name:'自定义模型',efforts:[]},
]
const current={provider:'deepseek',model:'mock',reasoningEffort:'high'}

// An iframe reload establishes a fresh port, just as reopening the DSH panel does.
function host(catalog){
  if(window!==window.top)return
  window.received=[]
  window.addEventListener('message',event=>{
    const frame=document.querySelector('iframe')
    if(!frame || event.source!==frame.contentWindow || event.data?.type!=='dsh-chat:ready')return
    const {port1,port2}=new MessageChannel()
    window.hostPort?.close()
    window.hostPort=port1
    port1.onmessage=({data})=>window.received.push(data)
    frame.contentWindow.postMessage({type:'dsh-chat:connect'},location.origin,[port2])
    port1.postMessage(catalog)
  })
}
async function setup(t,{width=1180,height=780}={}){
  const page=await browser.newPage({viewport:{width,height},locale:'zh-CN',serviceWorkers:'block'})
  const errors=[]
  t.after(async()=>{
    await page.context().close()
    assert.deepEqual(errors,[])
  })
  page.on('pageerror',error=>errors.push(error.message))
  page.setDefaultTimeout(5000)
  const shell='<!doctype html><html><head><meta charset="utf-8"></head>'+
    '<body style="margin:0"><iframe style="border:0;display:block;width:100vw;height:100vh" src="/app"></iframe></body></html>'
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.origin===origin && ['/','/app'].includes(url.pathname)){
      return route.fulfill({contentType:'text/html; charset=utf-8',body:url.pathname==='/'?shell:html})
    }
    errors.push('Unexpected network request to '+url.origin)
    return route.abort()
  })
  await page.addInitScript(host,{type:'catalog',models,current})
  await page.goto(origin)
  const frame=page.frameLocator('iframe')
  const editor=frame.locator('textarea[placeholder]')
  await editor.waitFor()
  const received=async(type,index=0)=>{
    const item=await page.waitForFunction(({type,index})=>window.received.filter(m=>m.type===type)[index],{type,index})
    return item.jsonValue()
  }
  const post=message=>page.evaluate(message=>window.hostPort.postMessage(message),message)
  const emit=(id,event)=>post({type:'event',id,event})
  const answer=frame.locator('.ds-assistant-message-main-content')
  const send=async(text,index=0)=>{
    await editor.fill(text)
    await button(frame,'发送').click()
    return received('reply',index)
  }
  const finish=async(id,text)=>{
    if(text)await emit(id,{type:'text',text})
    await emit(id,{type:'finish',reason:'stop'})
    await button(frame,'发送').waitFor()
    await button(frame,'重新生成').last().waitFor()
  }
  return {page,frame,editor,answer,received,post,emit,send,finish}
}

test('the official demo streams two thinking updates and visible Markdown before settlement',async t=>{
  const {page,frame,answer,send,emit,finish}=await setup(t)
  const {id,request}=await send('解释流式回复')
  assert.deepEqual(request,{...current,messages:[{role:'user',content:'解释流式回复'}],thinking:true})
  await emit(id,{type:'reasoning',text:'第一批推理'})
  await frame.getByText('第一批推理',{exact:false}).first().waitFor()
  await emit(id,{type:'reasoning',text:'第二批推理'})
  await frame.getByText('第一批推理第二批推理',{exact:false}).first().waitFor()
  await emit(id,{type:'text',text:'这是**正文**'})
  await answer.locator('strong').filter({hasText:'正文'}).waitFor()
  await button(frame,'停止生成').waitFor()
  await finish(id,'。')
  assert.equal(await answer.innerText(),'这是正文。')
  assert.equal(await answer.count(),1)
  const fold=frame.getByText(/^已思考/)
  await fold.click()
  await frame.getByText('第一批推理第二批推理').waitFor({state:'hidden'})
  await fold.click()
  await frame.getByText('第一批推理第二批推理').waitFor()
  await page.waitForFunction(()=>received.some(m=>m.type==='sessions'&&m.sessions.some(s=>s.title==='解释流式回复')))
})

test('stop cancels the parent stream and a late event cannot overwrite a regenerated answer', async t=>{
  const {frame,answer,send,emit,finish,received}=await setup(t)
  const first=await send('只显示已生成的内容')
  await emit(first.id,{type:'text',text:'部分回答'})
  await answer.filter({hasText:'部分回答'}).waitFor()
  await button(frame,'停止生成').click()
  assert.equal((await received('abort')).id,first.id)
  await button(frame,'重新生成').click()
  const second=await received('reply',1)
  assert.notEqual(second.id,first.id)
  assert.deepEqual(second.request.messages,first.request.messages)
  await emit(first.id,{type:'text',text:'迟到内容'})
  await finish(second.id,'恢复成功')
  assert.equal(await answer.innerText(),'恢复成功')
  await button(frame,'上一个版本').click()
  await answer.filter({hasText:'部分回答'}).waitFor()
  assert.equal(await answer.innerText(),'部分回答')
  await button(frame,'下一个版本').click()
  await answer.filter({hasText:'恢复成功'}).waitFor()
})

test('a failed request can be retried and the selected reply survives a page reload through IndexedDB',async t=>{
  const {page,frame,answer,send,emit,finish,received,post}=await setup(t)
  const first=await send('持久化测试')
  await emit(first.id,{type:'error',message:'模拟连接中断'})
  await frame.getByText('模拟连接中断').waitFor()
  await button(frame,'重新生成').click()
  const second=await received('reply',1)
  assert.deepEqual(second.request.messages,first.request.messages)
  await finish(second.id,'保存成功')
  await answer.filter({hasText:'保存成功'}).waitFor()
  const summary=await page.waitForFunction(()=>received.findLast(m=>m.type==='sessions'&&m.activeId&&m.sessions.some(s=>s.id===m.activeId)))
  const {activeId}=await summary.jsonValue()
  await post({type:'new'})
  await answer.waitFor({state:'detached'})
  await page.reload()
  await page.waitForFunction(id=>received.some(m=>m.type==='sessions'&&m.sessions.some(s=>s.id===id)),activeId)
  await post({type:'select',id:activeId})
  await answer.filter({hasText:'保存成功'}).waitFor()
  assert.equal(await page.evaluate(()=>received.some(m=>m.type==='reply')),false)
  await button(frame,'上一个版本').click()
  await answer.waitFor({state:'detached'})
  await frame.getByText('模拟连接中断').waitFor()
  await button(frame,'下一个版本').click()
  assert.equal(await answer.innerText(),'保存成功')
})

test('editing an earlier question forks the visible path and keeps other replies out of its request',async t=>{
  const {frame,answer,send,emit,finish,received}=await setup(t)
  await button(frame,'思考强度').click()
  await frame.getByRole('option',{name:'最高'}).click()
  const first=await send('原始问题')
  assert.equal(first.request.reasoningEffort,'max')
  await emit(first.id,{type:'reasoning',text:'不加入历史的推理'})
  await finish(first.id,'原始回答')
  const second=await send('下一问',1)
  assert.deepEqual(second.request.messages,[
    {role:'user',content:'原始问题'},{role:'assistant',content:'原始回答'},{role:'user',content:'下一问'},
  ])
  await finish(second.id,'下一条回答')
  await answer.nth(1).filter({hasText:'下一条回答'}).waitFor()
  await frame.getByText('原始问题',{exact:true}).first().hover()
  await button(frame,'编辑消息').first().click()
  const edit=frame.getByRole('textbox',{name:'编辑消息'})
  await edit.fill('新问题')
  await edit.press('Enter')
  const fork=await received('reply',2)
  assert.deepEqual(fork.request.messages,[{role:'user',content:'新问题'}])
  await finish(fork.id,'新回答')
  assert.equal(await answer.innerText(),'新回答')
  await button(frame,'上一个版本').click()
  await answer.nth(1).waitFor()
  assert.deepEqual(await answer.allInnerTexts(),['原始回答','下一条回答'])
})

test('narrow layout uses the model and effort menus without a skill launcher',async t=>{
  const {frame,page,editor,send,finish}=await setup(t,{width:360,height:740})
  const model=frame.locator('[data-chat-model] button')
  const effort=frame.locator('[data-chat-effort] button')
  const fits=async(...controls)=>{
    for(const element of controls){
      const box=await element.boundingBox()
      assert.ok(box && box.width>0 && box.x>=0 && box.x+box.width<=page.viewportSize().width)
    }
  }
  await model.waitFor()
  assert.equal(await button(frame,/技能|skill/i).count(),0)
  assert.equal(await frame.locator('select').count(),0)
  await fits(model,effort,editor,button(frame,'深度思考'),button(frame,'语音输入'),button(frame,'添加附件'),button(frame,'发送'))
  await effort.click()
  await fits(frame.getByRole('listbox'))
  await frame.getByRole('option',{name:'最高'}).click()
  await effort.filter({hasText:'最高'}).waitFor()
  await model.click()
  await fits(frame.getByRole('listbox'))
  await frame.getByRole('option',{name:'自定义模型 · custom'}).click()
  await effort.waitFor({state:'hidden'})
  await fits(model,editor,button(frame,'发送'))
  const {id,request}=await send('窄屏测试')
  assert.equal(request.model,'second')
  assert.equal(request.provider,'custom')
  assert.equal(request.reasoningEffort,undefined)
  await finish(id,'内容')
})

test('models with only the off effort cannot display a false thinking state',async t=>{
  const {frame,post,send,finish}=await setup(t)
  const fixed={provider:'custom',model:'disabled',name:'无思考',efforts:[{id:'off',name:'关闭'}]}
  await post({type:'catalog',current:{...fixed,reasoningEffort:'off'},models:[fixed]})
  await frame.locator('[data-chat-model]').filter({hasText:'无思考'}).waitFor()
  assert.equal(await button(frame,'深度思考').isDisabled(),true)
  assert.equal(await frame.locator('[data-chat-effort]').count(),0)
  const {id,request}=await send('验证关闭状态')
  assert.equal(request.thinking,false)
  assert.equal(request.reasoningEffort,undefined)
  await finish(id,'普通回复')
})

async function withPool(page){
  await page.evaluate(()=>{
    window.hostPort.postMessage({type:'new',workspaceId:'test'})
    document.querySelector('iframe').addEventListener('dc-pool',({detail:q})=>{
      if(q.op!=='archive')return
      window.originals=q.files.map(f=>f.raw)
      q.task=Promise.resolve(q.files.map((f,i)=>{
        const id=String(i+1).repeat(64)
        return {id,location:id+'/content.'+f.name.split('.').pop()}
      }))
    })
  })
  await page.waitForFunction(()=>received.some(m=>m.type==='sessions'&&m.draftWorkspaceId==='test'))
}

test('file picker rejects corrupt images, supports removal and sends nothing until submit',async t=>{
  const {page,frame,received,finish}=await setup(t)
  await withPool(page)
  const picker=frame.locator('input[type=file]')
  const choose=async file=>{
    const open=page.waitForEvent('filechooser')
    await button(frame,'添加附件').click()
    await (await open).setFiles(file)
  }
  await choose({name:'not-text.png',mimeType:'image/png',buffer:Buffer.from([0,1])})
  await frame.getByRole('status').filter({hasText:'图片无法解码'}).waitFor()
  const file={name:'记录.md',mimeType:'text/markdown',buffer:Buffer.from('示例文本')}
  await picker.setInputFiles(file)
  await button(frame,'移除附件：记录.md').click()
  assert.equal(await button(frame,'发送').isDisabled(),true)
  await choose(file)
  await button(frame,'移除附件：记录.md').waitFor()
  assert.equal(await page.evaluate(()=>window.received.some(x=>x.type==='reply')),false)
  await button(frame,'发送').click()
  const {request,id}=await received('reply')
  assert.ok(request.messages[0].content.includes('attach://'+request.scope.locations[0]))
  assert.ok(!JSON.stringify(request).includes('示例文本'))
  await finish(id,'已收到')
  assert.equal(await button(frame,'移除附件：记录.md').count(),0)
})

test('local speech fills draft at caret and stops on park; unsupported host offers Windows dictation',async t=>{
  const {editor,frame}=await setup(t)
  await editor.evaluate(()=>{
    window.SpeechRecognition=class {
      processLocally=false
      start(){window.testVoice=this}
      abort(){window.stopped=true}
      stop(){this.onresult({results:[[{transcript:'语音'}]]});this.onend()}
    }
  })
  await editor.fill('前后')
  await editor.evaluate(el=>el.setSelectionRange(1,1))
  await button(frame,'语音输入').click()
  assert.equal(await editor.evaluate(()=>window.testVoice.processLocally),true)
  await button(frame,'结束录音并转写').click()
  assert.equal(await editor.inputValue(),'前语音后')
  await button(frame,'语音输入').click()
  await editor.evaluate(()=>window.dispatchEvent(new Event('dc-park')))
  assert.equal(await editor.evaluate(()=>window.stopped),true)
  await editor.evaluate(()=>{window.SpeechRecognition=window.webkitSpeechRecognition=undefined})
  await button(frame,'语音输入').click()
  await frame.getByRole('status').filter({hasText:'Win + H'}).waitFor()
  assert.equal(await editor.inputValue(),'前语音后')
})

test('P20 | image and document addresses survive history and regeneration without file contents',async t=>{
  const {page,frame,received,finish}=await setup(t)
  await withPool(page)
  const png=await page.evaluate(()=>document.createElement('canvas').toDataURL().split(',')[1])
  const image={name:'图片.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')}
  const picker=frame.locator('input[type=file]')
  await picker.setInputFiles(image)
  await frame.locator('[data-dc-file] img').waitFor()
  await button(frame,'发送').click()
  const first=await received('reply')
  const expected={role:'user',content:'[图片.png](attach://'+first.request.scope.locations[0]+' "图片.png")'}
  assert.deepEqual(first.request.messages,[expected])
  await finish(first.id,'收到图片')
  await frame.locator('[data-dc-sent-file] img').waitFor()
  const {zipSync,strToU8}=await import('../temp/demo-build/node_modules/fflate/esm/index.mjs')
  const doc=zipSync({'word/document.xml':strToU8('<doc xmlns:w="urn:word"><w:p><w:r><w:t>文字内容</w:t></w:r></w:p></doc>')})
  await picker.setInputFiles([image,{name:'稿件.docx',mimeType:'application/octet-stream',buffer:Buffer.from(doc)}])
  await button(frame,'移除附件：稿件.docx').waitFor()
  await button(frame,'发送').click()
  const mixed=await received('reply',1)
  assert.deepEqual(mixed.request.messages[0],expected)
  assert.ok(!JSON.stringify(mixed.request).includes('文字内容')&&!JSON.stringify(mixed.request).includes(png))
  assert.equal(mixed.request.scope.locations.length,2)
  assert.ok(mixed.request.scope.locations.every(loc=>mixed.request.messages[2].content.includes('attach://'+loc)))
  await finish(mixed.id,'收到文件')
  await button(frame,'重新生成').last().click()
  const retry=await received('reply',2)
  assert.deepEqual(retry.request.messages,mixed.request.messages)
  await finish(retry.id,'重新收到')
})

test('P20 | PDF and Office decode only on agent request; text-only models accept addresses',async t=>{
  const {page,frame,received,finish,post}=await setup(t)
  await withPool(page)
  const {zipSync,strToU8}=await import('../temp/demo-build/node_modules/fflate/esm/index.mjs')
  const picker=frame.locator('input[type=file]')
  const draw='BT /F1 14 Tf 30 100 Td (Project Blue) Tj ET'
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length '+draw.length+' >>\nstream\n'+draw+'\nendstream']
  let pdf='%PDF-1.4\n', table='xref\n0 6\n0000000000 65535 f \n'
  objects.forEach((obj,i)=>{
    table+=String(pdf.length).padStart(10,'0')+' 00000 n \n'
    pdf+=(i+1)+' 0 obj\n'+obj+'\nendobj\n'
  })
  pdf+=table+'trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n'+pdf.length+'\n%%EOF'
  await picker.setInputFiles([
    {name:'note.pdf',mimeType:'application/pdf',buffer:Buffer.from(pdf)},
    {name:'table.xlsx',mimeType:'application/octet-stream',buffer:Buffer.from(zipSync({
      'xl/sharedStrings.xml':strToU8('<sst><si><t>total</t></si></sst>'),
      'xl/worksheets/sheet1.xml':strToU8('<ss><row><c t="s"><v>0</v></c><c><v>42</v></c></row></ss>')}))},
    {name:'slides.pptx',mimeType:'application/octet-stream',buffer:Buffer.from(zipSync({
      'ppt/slides/slide1.xml':strToU8('<doc><p><t>report</t></p></doc>')}))}
  ])
  await frame.locator('[data-dc-file],[role=status]').first().waitFor()
  assert.equal(await frame.locator('[data-dc-file]').count(),3,await frame.locator('[role=status]').allTextContents().then(a=>a.join()))
  await button(frame,'发送').click()
  const {request,id}=await received('reply')
  assert.doesNotMatch(JSON.stringify(request),/Project Blue|total|report/)
  assert.equal(request.scope.locations.length,3)
  const decoded=await page.evaluate(async()=>{
    const w=document.querySelector('iframe').contentWindow
    return Promise.all(originals.map(async f=>{
      const detail={name:f.name,data:btoa(String.fromCharCode(...new Uint8Array(await f.arrayBuffer())))}
      w.dispatchEvent(new CustomEvent('dc-agent-decode',{detail}))
      return detail.task
    }))
  })
  assert.match(decoded.join(' '),/Project Blue[\s\S]*total\t42[\s\S]*report/)
  await finish(id,'已收到')
  await post({type:'catalog',models:models.map(item=>({...item,images:false})),current})
  const png=await page.evaluate(()=>document.createElement('canvas').toDataURL().split(',')[1])
  await picker.setInputFiles({name:'封面.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')})
  await frame.locator('[data-dc-file] img').waitFor()
  assert.equal(await button(frame,'发送').isDisabled(),false)
  assert.equal(await frame.locator('[data-dc-file] img').count(),1)
})

test('P20 | pool failure keeps the draft, no text extraction or fallback request',async t=>{
  const {page,frame,editor}=await setup(t)
  await withPool(page)
  await page.evaluate(()=>document.querySelector('iframe').addEventListener('dc-pool',({detail:q})=>{
    if(q.op==='archive')q.task=Promise.reject(Error('归档未完成'))
  }))
  await editor.fill('不要丢失')
  await frame.locator('input[type=file]').setInputFiles({name:'还没写完.pdf',mimeType:'application/pdf',buffer:Buffer.from([1,2,3])})
  await frame.locator('[data-dc-document]').waitFor()
  await button(frame,'发送').click()
  await frame.getByRole('status').filter({hasText:'归档未完成'}).waitFor()
  assert.equal(await page.evaluate(()=>received.some(x=>x.type==='reply')),false)
  assert.equal(await editor.inputValue(),'不要丢失')
  assert.equal(await frame.locator('[data-dc-document]').count(),1)
})
