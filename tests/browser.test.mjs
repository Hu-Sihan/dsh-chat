import {test} from 'node:test'
import assert from 'node:assert/strict'
import {launch} from './browser-fixture/launch.mjs'

async function setup(t, opts={}) {
  const {page, errors, close} = await launch({plugin:process.env.DSH_CHAT_CLIENT,...opts})
  t.after(async () => {
    try { await page.evaluate(()=>fixture.unmount()) }
    finally { await close() }
    assert.deepEqual(errors, [])
  })
  page.setDefaultTimeout(4000)
  const editor=page.locator('[data-composer-input]')
  const chat=page.locator('[data-dc-target=dsh-chat]')
  const standard=page.locator('[data-dc-target=standard]')
  const mode=value=>page.locator('[data-dsh-mode="'+value+'"]:not([data-dc-pending])').waitFor()
  const state=()=>page.evaluate(()=>fixture.state())
  await mode('standard')
  return {page,editor,chat,standard,mode,state}
}

test('native composer survives switching and first send with focus and selection intact', async t=>{
  const {page,editor,chat,standard,mode,state}=await setup(t)
  await editor.fill('保留这段文字')
  await editor.evaluate(el=>{
    window.original=el
    getSelection().setBaseAndExtent(el.firstChild,1,el.firstChild,3)
    window.played=[]
    const play=Element.prototype.animate
    Element.prototype.animate=function(frames,opts){
      window.played.push(frames[0].transform)
      return play.call(this,frames,opts)
    }
  })
  await chat.click()
  await mode('chat')
  assert.deepEqual(await editor.evaluate(el=>[el===window.original,document.activeElement===el,getSelection().toString()]),[true,true,'留这'])
  assert.equal((await state()).draft,'保留这段文字')
  assert.equal(await page.locator('[data-dc-workspace]').isVisible(),false)
  assert.equal(await page.getByLabel('命令').isVisible(),false)
  assert.ok((await page.locator('button[aria-haspopup=menu]').boundingBox()).width>34)
  assert.ok(await page.evaluate(()=>played.some(v=>v.includes('rotate')) && played.some(v=>v.includes('translate('))))
  await standard.click()
  await mode('standard')
  assert.ok(await page.locator('[data-dc-workspace]').isVisible())
  await standard.press('ArrowLeft')
  await mode('chat')
  await editor.press('Enter')
  await chat.waitFor({state:'detached'})
  assert.ok(await editor.evaluate(el=>el===window.original))
  assert.deepEqual(await page.evaluate(()=>fixture.submissions),[{id:'session-1',preset:'dsh-chat',text:'保留这段文字'}])
  await mode('chat')
})

test('delayed RPC and projection serialize rapid clicks, suppress pending submits and recover from failure',async t=>{
  const {page,editor,chat,standard,mode,state}=await setup(t)
  await editor.fill('别误发')
  await page.evaluate(()=>{fixture.delay(120);fixture.projectionDelay(120)})
  await chat.click()
  await page.evaluate(()=>{
    document.querySelector('[data-dc-target=standard]').click()
    document.querySelector('[data-composer-input]').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))
    document.querySelector('button[aria-busy]:not([aria-haspopup])').click()
  })
  await mode('standard')
  assert.deepEqual(await page.evaluate(()=>fixture.selectCalls.map(c=>c.target)),['dsh-chat','standard'])
  assert.equal(await page.evaluate(()=>fixture.submissions.length),0)
  await page.evaluate(()=>{fixture.delay(0);fixture.projectionDelay(0);fixture.failNext('连接中断')})
  await chat.click()
  await page.getByText('连接中断').waitFor()
  assert.equal(await standard.getAttribute('aria-checked'),'true')
  assert.equal((await state()).draft,'别误发')
  await chat.click()
  await mode('chat')
})

test('IME composition defers switching and does not turn confirmation Enter into a submission', async t=>{
  const {page,editor,chat,mode,state}=await setup(t)
  await editor.fill('你好')
  await editor.dispatchEvent('compositionstart')
  await chat.click()
  await editor.press('Enter')
  assert.equal(await page.evaluate(()=>fixture.selectCalls.length),0)
  await editor.dispatchEvent('compositionend')
  await mode('chat')
  assert.equal((await state()).draft,'你好')
  assert.equal(await page.evaluate(()=>fixture.submissions.length),0)
})

test('skills follow this draft only and model effort uses the current provider',async t=>{
  const {page,editor,chat,standard,mode,state}=await setup(t)
  await editor.fill('中文')
  await chat.click()
  await mode('chat')
  await page.getByLabel('思考强度').selectOption('max')
  assert.deepEqual(await page.evaluate(()=>fixture.modelCalls),[{model:'mock',provider:'deepseek',reasoningEffort:'max'}])
  await page.getByLabel('内置技能').selectOption('translate')
  assert.equal((await state()).draft,'#chat:translate\n中文')
  await standard.click()
  await mode('standard')
  assert.equal((await state()).draft,'中文')
  await chat.click()
  await mode('chat')
  assert.equal((await state()).draft,'#chat:translate\n中文')
  await page.evaluate(()=>fixture.setSession('session-2',{preset:'dsh-chat'}))
  await page.locator('[data-conversation-session=session-2]').waitFor()
  assert.equal((await state()).draft,'')
  await page.getByLabel('内置技能').selectOption('explain')
  await editor.press('Enter')
  assert.equal(await page.evaluate(()=>fixture.submissions.length),0)
  assert.match(await page.evaluate(()=>fixture.notifications.at(-1).text),/输入问题/)
})

test('attachments, references and commands cannot cross the mode switch or send in Chat',async t=>{
  const {page,editor,chat,mode,state}=await setup(t)
  await editor.fill('内容')
  for(const patch of [{attachmentIds:['a']},{attachmentIds:[],occurrences:[{}]},{occurrences:[],quotes:[{}]},{quotes:[],claim:{}}]){
    await page.evaluate(p=>fixture.setInput(p),patch)
    await chat.click()
    await page.locator('[data-error]').waitFor()
    assert.equal((await state()).draft,'内容')
  }
  assert.equal(await page.evaluate(()=>fixture.selectCalls.length),0)
  await page.evaluate(()=>fixture.setInput({claim:null}))
  await chat.click()
  await mode('chat')
  await editor.fill('/work')
  await editor.press('Enter')
  assert.equal(await page.evaluate(()=>fixture.submissions.length),0)
  assert.match(await page.evaluate(()=>fixture.notifications.at(-1).text),/工作命令/)
  assert.ok(await editor.evaluate(el=>{
    const data = new DataTransfer()
    data.items.add(new File(['a'],'a.txt'))
    return !el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}))
  }))
})

test('file drop outside the card and hidden command menus stay disabled only in Chat', async t=>{
  const {page,editor,chat,standard,mode}=await setup(t)
  await chat.click()
  await mode('chat')
  const drag=()=>page.evaluate(()=>{
    const dataTransfer=new DataTransfer()
    dataTransfer.items.add(new File(['a'],'a.txt'))
    const area=document.querySelector('[data-conversation-scroll]')
    return ['dragenter','dragover','drop'].map(type=>area.dispatchEvent(
      new DragEvent(type,{dataTransfer,bubbles:true,cancelable:true})))
  })
  assert.deepEqual(await drag(),[false,false,false])
  await page.evaluate(()=>{
    const input=fixture.ctx.conversation.input.get('session-1')
    input.arbitrate=key=>{window.dismissed=key}
    const menu=document.createElement('div')
    menu.dataset.triggerMenu=''
    menu.textContent='工作菜单'
    document.querySelector('[data-composer-overlay]').append(menu)
  })
  assert.ok(await page.locator('[data-trigger-menu]').isHidden())
  await editor.press('Tab')
  assert.equal(await page.evaluate(()=>window.dismissed),'escape')
  await standard.click()
  await mode('standard')
  assert.deepEqual(await drag(),[true,true,true])
})

test('a late selection never changes the newly opened session',async t=>{
  const {page,chat,mode,state}=await setup(t)
  await page.evaluate(()=>fixture.projectionDelay(180))
  await chat.click()
  await page.evaluate(()=>fixture.setSession('session-2'))
  await page.waitForFunction(()=>fixture.ctx.sessions.list.getSnapshot().byId['session-1'].projectionValues.agentPreset==='dsh-chat')
  await mode('standard')
  assert.equal((await state()).id,'session-2')
  assert.equal((await state()).preset,'standard')
  await page.evaluate(()=>fixture.setPreset('dsh-chat'))
  await mode('chat')
})

test('compact dark appearance, reduced motion and controls stay within the viewport',async t=>{
  const {page,chat,mode}=await setup(t,{width:360,height:720,dark:true,reducedMotion:'reduce'})
  await chat.click()
  await mode('chat')
  assert.ok(await page.evaluate(()=>[...document.querySelectorAll('.dc-choice,.dc-pill,[data-composer-card],button[aria-busy]:not([aria-haspopup])')].every(el=>{
    const r=el.getBoundingClientRect()
    return r.width>0 && r.left>=0 && r.right<=innerWidth
  })))
  assert.ok(await page.evaluate(()=>!document.querySelector('[data-composer-card]').getAnimations({subtree:true}).some(a=>a.constructor.name==='Animation')))
})
