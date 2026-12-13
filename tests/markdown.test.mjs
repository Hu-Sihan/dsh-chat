import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { launch } from './browser-fixture/launch.mjs'

const source=readFileSync(new URL('../client/markdown.js',import.meta.url),'utf8')

async function setup(t){
  const {page,errors,close}=await launch({plugin:null,width:390,height:760})
  t.after(async()=>{await close(); assert.deepEqual(errors,[])})
  page.setDefaultTimeout(4000)
  await page.addScriptTag({content:`(()=>{
    'use strict'
    const React=window.__fixtureReact.react
    const {createElement:h,Fragment,useState,useEffect,useRef}=React
    ${source}
    window.fixture.unmount()
    const element=document.createElement('div')
    element.className='dc-answer'
    element.style.cssText='width:350px;max-width:100%;--dc-edge:#ddd;--dc-blue:#36c;--dc-muted:#666;--dc-soft:#f6f6f6'
    document.body.prepend(element)
    const style=document.createElement('style')
    style.textContent=markdownCSS
    document.head.append(style)
    const root=window.__fixtureReact['react-dom/client'].createRoot(element)
    window.showMd=(text,streaming=false)=>root.render(h(Markdown,{text,streaming}))
  })()`})
  return page
}

test('Markdown | headings, lists, quotes, tables and task states render in a narrow column',async t=>{
  const page=await setup(t)
  await page.evaluate(()=>window.showMd([
    '## 算法对比', '', '> **时间**和 _空间_', '',
    '3. 入队', '4. 出队', '', '- [x] 测试', '',
    '| 算法 | 时间 |', '| --- | ---: |', '| BFS | `O(V+E)` |',
  ].join('\n')))
  await page.locator('.dc-md h2').waitFor()
  assert.equal(await page.locator('.dc-md h2').textContent(),'算法对比')
  assert.equal(await page.locator('.dc-md blockquote strong').textContent(),'时间')
  assert.equal(await page.locator('.dc-md blockquote em').textContent(),'空间')
  assert.equal(await page.locator('.dc-md ol').getAttribute('start'),'3')
  assert.equal(await page.locator('.dc-md ol li').count(),2)
  assert.equal(await page.locator('.dc-md ul li').textContent(),'☑ 测试')
  assert.equal(await page.locator('.dc-md td code').textContent(),'O(V+E)')
  assert.equal(await page.locator('.dc-md td:last-child').evaluate(el=>getComputedStyle(el).textAlign),'right')
  assert.equal(await page.evaluate(()=>typeof window.marked),'undefined')
})

test('Markdown | open fences survive streaming and copy only the code',async t=>{
  const page=await setup(t)
  await page.evaluate(()=>{
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text}}})
    window.showMd('~~~c++\nint x = 2;',true)
  })
  const code=page.locator('.dc-md pre code')
  await code.waitFor()
  assert.equal(await code.textContent(),'int x = 2;')
  await page.evaluate(()=>{
    window.originalCode=document.querySelector('.dc-md pre code')
    window.showMd('~~~c++\nint x = 2;\nif (x < 3) cout << "hi";\n~~~\n\n完成')
  })
  await page.getByText('完成',{exact:true}).waitFor()
  assert.ok(await code.evaluate(el=>el===window.originalCode))
  assert.equal(await page.locator('.dc-code-toolbar span').first().textContent(),'c++')
  const copy=page.getByRole('button',{name:'复制代码'})
  await copy.click()
  await page.getByText('已复制').waitFor()
  assert.equal(await page.evaluate(()=>window.copied),'int x = 2;\nif (x < 3) cout << "hi";')
  await page.evaluate(()=>{navigator.clipboard.writeText=async()=>{throw Error('denied')}})
  await copy.click()
  await page.getByText('请手动复制').waitFor()
  assert.equal(await page.evaluate(()=>getSelection().toString()),await code.textContent())
})

test('Markdown | no HTML nodes, resource requests, local paths, custom protocols or unsafe links', async t=>{
  const page=await setup(t)
  const requests=[]
  page.on('request',req=>requests.push(req.url()))
  await page.evaluate(()=>window.showMd([
    '<img src="https://example.invalid/raw.png" onerror="window.unsafe=true">',
    '![badge](https://example.invalid/img.png) ![test][a]',
    '[a]: https://example.invalid/ref.png',
    '[local](file:///c:/path) [app](dsh:open) [relative](../test) [scheme](//example.invalid)',
    '[js](javascript:alert(1)) [blob](blob:data) [data](data:text/html,hello) [user](https://abc@example.invalid)',
    '[正常](https://example.invalid/info)',
  ].join('\n\n')))
  const link=page.locator('.dc-md a')
  await link.waitFor()
  assert.equal(await link.count(),1)
  assert.equal(await link.getAttribute('href'),'https://example.invalid/info')
  assert.match(await link.getAttribute('rel'),/noopener noreferrer/)
  assert.equal(await page.locator('.dc-md :is(img,video,audio,object,iframe,script,style)').count(),0)
  assert.match(await page.locator('.dc-md').textContent(),/badge/)
  assert.deepEqual(requests,[])
})

