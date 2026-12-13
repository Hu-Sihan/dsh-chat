import {test} from 'node:test'
import assert from 'node:assert/strict'
import {launch} from './browser-fixture/launch.mjs'

const button=(scope,name)=>scope.getByRole('button',{name,exact:true})
const gap=el=>el.scrollHeight-el.clientHeight-el.scrollTop

async function setup(t,opts={}){
  const {page,errors,close}=await launch({plugin:process.env.DSH_CHAT_CLIENT,...opts})
  t.after(async()=>{
    try {await page.evaluate(()=>fixture.unmount())}
    finally {await close()}
    assert.deepEqual(errors,[])
  })
  page.setDefaultTimeout(4500)
  await page.locator('[data-dc-target=dsh-chat]').click()
  await page.locator('[data-dsh-mode=chat]:not([data-dc-pending])').waitFor()
  const editor=page.locator('[data-composer-input]')
  const turns=page.locator('.dc-turn')
  const send=async question=>{
    await editor.fill(question)
    await editor.press('Enter')
    await page.locator('.dc-question').filter({hasText:question}).waitFor()
  }
  const session=id=>page.locator('[data-conversation-session="'+id+'"]').waitFor()
  return {page,editor,turns,send,session}
}

test('streaming reasoning and answer settle once, with a working disclosure and native stop',async t=>{
  const {page,turns,send,editor}=await setup(t)
  await send('第一问')
  await page.evaluate(()=>fixture.chunk('推理片段','reasoning'))
  const toggle=turns.locator('.dc-reasoning button')
  await toggle.waitFor()
  assert.equal(await toggle.getAttribute('aria-expanded'),'true')
  await turns.getByText('推理片段').waitFor()
  await page.evaluate(()=>fixture.chunk('半句'))
  await turns.locator('.dc-answer').filter({hasText:'半句'}).waitFor()
  await page.evaluate(()=>fixture.chunk('补齐'))
  await turns.locator('.dc-answer').filter({hasText:'半句补齐'}).waitFor()
  await page.evaluate(()=>fixture.finish())
  await button(turns,'重新生成').waitFor()
  assert.equal(await turns.count(),1)
  assert.equal(await turns.locator('.dc-answer').textContent(),'半句补齐')
  assert.equal(await toggle.getAttribute('aria-expanded'),'false')
  await toggle.click()
  await turns.getByText('推理片段').waitFor()
  await toggle.click()
  await turns.getByText('推理片段').waitFor({state:'hidden'})

  await send('第二问')
  await page.evaluate(()=>fixture.chunk('保留这部分'))
  await editor.fill('下一轮草稿')
  await editor.press('Enter')
  assert.equal(await page.evaluate(()=>fixture.submissions.length),2)
  await button(page,'停止生成').click()
  await button(page,'停止生成').waitFor({state:'hidden'})
  await turns.last().getByText('已停止生成').waitFor()
  assert.deepEqual(await page.evaluate(()=>fixture.stopCalls),['session-1'])
  assert.equal(await turns.last().locator('.dc-answer').textContent(),'保留这部分')
  assert.equal(await editor.textContent(),'下一轮草稿')
  assert.equal(await page.evaluate(()=>fixture.drafts['session-1'].text),'下一轮草稿')
})

test('scroll follows streamed text until the reader scrolls up, then resumes on request',async t=>{
  const {page,turns,send}=await setup(t,{height:600,reducedMotion:'reduce'})
  await send('长回答')
  const scroll=page.locator('[data-conversation-scroll]')
  const atEnd=()=>page.waitForFunction(()=>{
    const el=document.querySelector('[data-conversation-scroll]')
    return el.scrollHeight>el.clientHeight+800 && el.scrollHeight-el.clientHeight-el.scrollTop<4
  })
  await page.evaluate(()=>fixture.chunk('持续输出段落。\n\n'.repeat(50)))
  await atEnd()
  await page.mouse.move(500,200)
  await page.mouse.wheel(0,-600)
  const bottom=button(page,'回到底部')
  await bottom.waitFor()
  const before=await scroll.evaluate(el=>el.scrollTop)
  assert.ok(await scroll.evaluate(gap)>300)
  await page.evaluate(()=>fixture.chunk('新增内容。\n\n'.repeat(12)+'末尾标记'))
  await turns.getByText('末尾标记',{exact:false}).last().waitFor()
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
  assert.ok(Math.abs(await scroll.evaluate(el=>el.scrollTop)-before)<4)
  await bottom.click()
  await atEnd()
  await bottom.waitFor({state:'hidden'})
  await page.evaluate(()=>fixture.chunk('\n\n更多文字。\n\n'.repeat(10)+'最后一段'))
  await turns.getByText('最后一段',{exact:false}).last().waitFor()
  await atEnd()
})

test('prepending an older page keeps the first visible question in place',async t=>{
  const {page,turns}=await setup(t,{height:540})
  await page.evaluate(()=>fixture.history(
    Array.from({length:12},(_,i)=>({question:'问题 '+(i+1),answer:'回答 '+(i+1)})),7))
  const older=button(page,'加载更早的消息')
  await older.waitFor()
  const anchor=turns.filter({hasText:'问题 7'})
  await page.locator('[data-conversation-scroll]').evaluate(el=>{el.scrollTop=0})
  await button(page,'回到底部').waitFor()
  assert.equal(await turns.count(),6)
  const y=(await anchor.boundingBox()).y
  await older.click()
  await older.waitFor({state:'hidden'})
  assert.equal(await turns.count(),12)
  assert.ok(Math.abs((await anchor.boundingBox()).y-y)<2)
})

test('single-message copy excludes reasoning, other turns and the skill control line',async t=>{
  const {page,turns}=await setup(t)
  await page.evaluate(()=>{
    window.copies=[]
    Object.defineProperty(navigator,'clipboard',{value:{async writeText(text){copies.push(text)}}})
    fixture.history([{question:'其他问题',answer:'其他回答'},
      {question:'#chat:explain\n这个问题',reasoning:'思考内容',answer:'只有**这一条**'}])
  })
  const turn=turns.nth(1)
  await turn.hover()
  await button(turn,'复制回答').click()
  await button(turn,'复制问题').click()
  assert.deepEqual(await page.evaluate(()=>copies),['只有**这一条**','这个问题'])
  assert.equal(await turn.locator('.dc-question').textContent(),'这个问题')
})

test('retry of a failed first turn starts a fresh Chat session and preserves the source',async t=>{
  const {page,turns,send,session}=await setup(t)
  await send('重试这个问题')
  await page.evaluate(()=>fixture.finish({reason:'error',error:'连接失败'}))
  await turns.getByText('连接失败',{exact:false}).waitFor()
  await button(turns,'重试').click()
  await session('branch-1')
  assert.deepEqual(await page.evaluate(()=>[fixture.createCalls[0].agentPreset,fixture.forkCalls.length,
    fixture.promptCalls[0].content,fixture.promptCalls[0].mode]),['dsh-chat',0,[{type:'text',text:'重试这个问题'}],'queue'])
  await page.evaluate(()=>fixture.finish({answer:'重试成功'}))
  await turns.getByText('重试成功').waitFor()
  await button(turns,'上一个版本').click()
  await session('session-1')
  await button(turns,'重试').waitFor()
  assert.equal(await turns.getByText('重试成功').count(),0)
})

test('edit and regenerate fork at the previous turn boundary, with bidirectional navigation',async t=>{
  const {page,turns,session}=await setup(t)
  const boundary=await page.evaluate(()=>{
    fixture.history([{question:'首问',answer:'保留前文'},{question:'原问题',answer:'原回答'}])
    return fixture.ctx.sessions.binding('session-1').eventSource.getSnapshot().entries.find(e=>e.event.type==='turn/end').event.seq
  })
  const second=turns.nth(1)
  await second.hover()
  await button(second,'编辑问题').click()
  const edit=second.locator('textarea')
  await edit.fill('放弃的更改')
  await button(second,'取消编辑').click()
  assert.deepEqual(await page.evaluate(()=>fixture.forkCalls),[])
  await button(second,'编辑问题').click()
  assert.equal(await edit.inputValue(),'原问题')
  await edit.fill('修改后的问题')
  await button(second,'发送修改').click()
  await session('branch-1')
  await page.evaluate(()=>fixture.finish({answer:'修改后的回答'}))
  await second.getByText('修改后的回答').waitFor()
  assert.equal(await turns.count(),2)
  assert.equal(await turns.first().locator('.dc-answer').textContent(),'保留前文')
  await button(second,'上一个版本').click()
  await session('session-1')
  await second.getByText('原回答').waitFor()
  await button(second,'下一个版本').click()
  await session('branch-1')
  await second.getByText('修改后的问题').waitFor()
  await button(second,'重新生成').click()
  await session('branch-2')
  await page.evaluate(()=>fixture.finish({answer:'重新生成的回答'}))
  await second.getByText('重新生成的回答').waitFor()
  assert.deepEqual(await page.evaluate(()=>fixture.forkCalls.map(c=>c.atSeq)),[boundary,boundary])
  assert.deepEqual(await page.evaluate(()=>fixture.promptCalls.map(c=>c.content[0].text)),['修改后的问题','修改后的问题'])
})

test('dark narrow view keeps messages and composer in bounds, standard sessions keep their native view',async t=>{
  const {page,turns,session}=await setup(t,{width:360,height:720,dark:true,reducedMotion:'reduce'})
  await page.evaluate(()=>fixture.history([{question:'长问题'.repeat(25),answer:'a'.repeat(180)+'\n\n结束'}]))
  await turns.getByText('结束',{exact:false}).last().waitFor()
  assert.ok(await page.evaluate(()=>{
    const scroll=document.querySelector('[data-conversation-scroll]')
    const elements=document.querySelectorAll('.dc-question,.dc-answer,[data-composer-card]')
    return scroll.scrollWidth<=scroll.clientWidth+1 && elements.length===3 && [...elements].every(el=>{
      const r=el.getBoundingClientRect()
      return r.width>0 && r.left>=0 && r.right<=innerWidth
    })
  }))
  await page.evaluate(()=>fixture.setSession('work',{blank:false,preset:'standard'}))
  await session('work')
  await page.locator('.fixtureRoom').waitFor()
  assert.equal(await page.locator('.dc-thread').count(),0)
  assert.ok(await page.getByLabel('命令').isVisible())
  await page.evaluate(()=>fixture.setSession('session-1'))
  await session('session-1')
  await turns.getByText('结束',{exact:false}).last().waitFor()
  assert.equal(await page.locator('.fixtureRoom').count(),0)
})
