import {test} from 'node:test'
import assert from 'node:assert/strict'
import {referenceKit} from '../demo/src/services/chat/references.js'
const k=referenceKit()
test('P16 | escaped Markdown, Windows, directory, opaque session id and unknown plugins',()=>{
 const id='S:/空 白?🧩'
 const session='@[会话](dsh-session:'+Buffer.from(JSON.stringify(id)).toString('base64url')+')'
 const records=[
  ['reference','@"F:\\项目 A\\[稿](2)#.md"','[稿](2)#.md','file'],
  ['reference','@"目录/"','目录/','folder'],
  ['reference',session,'会话','session'],
  ['skill','/explain','explain'],
  ['acme/issues','12(?)#a','工单"23]']
 ]
 const occurrences=[]
 let draft='🧩 '
 for(const [source,ref,label,appearance] of records){
   occurrences.push({source,ref,label,appearance,clipboardText:ref,offset:draft.length,length:ref.length})
   draft+=ref+' '
 }
 const s={draft,occurrences},known=new Map()
 assert.ok(k.supported(s))
 assert.ok(!k.supported({...s,claim:{}}))
 assert.ok(!k.supported({...s,draft:'a'+draft}))
 const md=k.encode(s,known)
 assert.deepEqual(k.parse(md).map(t=>t.url.split(':')[0]),['file','file','session','skill','plugin'])
 assert.match(md,/file:\/\/\/F:\/项目 A\/.*%23.md/)
 assert.ok(k.parse(md)[1].url.endsWith('/'))
 assert.equal(decodeURIComponent(k.parse(md)[2].url.slice(10)),id)
 assert.equal(k.parse(md)[4].name,'工单"23]')
 assert.deepEqual(k.restore(md,known),{text:draft,references:occurrences})
 assert.equal(k.restore(md,new Map()),md)
})
test('P16 | display-offset edits, identical names, inactive pasted text and code',()=>{
 const a=k.attachment('预算.txt','a'),b=k.attachment('预算.txt','b')
 const view=k.project(a+' '+b)
 assert.equal(view.value,'预算.txt 预算.txt')
 assert.equal(view.change(view.value+' xyz'),a+' '+b+' xyz')
 assert.equal(view.change(view.value.slice(0,6),6),a)
 assert.deepEqual(k.parse(String.fromCharCode(96)+a+String.fromCharCode(96)+' [x](javascript:foo) !'+b),[])
 assert.deepEqual(k.parse('/goal /compact /file @demo a@b.com'),[])
})

test('P17 | desktop paths and storage-root-relative links are not UI-only handles',()=>{
 const name='A [1] #电子.pdf'
 const link=k.attachment(name,'F:\\资料 1\\'+name)
 const [chip]=k.parse(link)
 assert.equal(decodeURIComponent(chip.url),'attach:///F:/资料 1/'+name)
 assert.equal(k.project(link).value,name)
 assert.equal(k.parse(k.stored(name,'a'.repeat(64)))[0].url,'attach://'+'a'.repeat(64)+'/content.pdf')
 assert.equal(k.parse(k.attachment('note.txt','/home/a/note.txt'))[0].url,'attach:///home/a/note.txt')
})

test('P18 | readable names and spaces, legacy URL input, repeat copy with reserved segments',()=>{
 const name='实习报告本A（电子-电工） .pdf'
 const old='['+name+'](attach:///G:/Downloads/'+encodeURIComponent(name)+' "'+name+'")'
 const expected='['+name+'](<attach:///G:/Downloads/'+name+'> "'+name+'")'
 assert.equal(k.attachment(name,'G:\\Downloads\\'+name),expected)
 assert.equal(k.clipboard(old),expected)
 assert.equal(k.clipboard(expected),expected)
 assert.equal(k.clipboard(expected.replace('<','').replace('>','')),expected)
 assert.equal(k.parse(expected)[0].name,name)
 const original='[发票](file:///F:/%E5%8F%91%E7%A5%A8%2520%2F%23%25.txt)'
 const once=k.clipboard(original)
 assert.equal(once,'[发票](file:///F:/发票%2520%2F%23%25.txt)')
 assert.equal(k.clipboard(once),once)
})
test('P18 | no clipboard changes in code, images, literal URLs or unsupported schemes',()=>{
 const tick=String.fromCharCode(96),md='[x](attach:///G:/%E5%AE%9E.pdf)'
 const inert=[tick+md+tick,tick.repeat(3)+'\n'+md+'\n'+tick.repeat(3),'!'+md,'[x](javascript:bad)','https://example.test/%E5%AE%9E','a@b.com','普通文本']
 for(const text of inert){
   assert.equal(k.parse(text).length,0)
   assert.equal(k.clipboard(text),text)
 }
 const line='甲 '+md+' 乙 '+md+' 丙'
 assert.equal(k.parse(line).length,2)
 assert.equal(k.project(line).value,'甲 x 乙 x 丙')
})

test('P34 | only generated trailers leave the bubble, not prose, file URLs, pasted paths or code',()=>{
 const x='a'.repeat(64)+'/content.xlsx',y='b'.repeat(64)+'/content.png'
 const a=k.attachment('课程安排 (1).xlsx',x),b=k.attachment('b.png',y)
 assert.equal(k.sentParts('请查看表格\n\n'+a).body,'请查看表格')
 assert.equal(k.sentParts(a).body,'')
 const original='段一\n\n段二 '+a+' 阅读'
 const parts=k.sentParts(original+'\n\n'+b,[y,x])
 assert.equal(parts.body,original)
 assert.deepEqual(parts.files.map(f=>f.location),[y,x])
 for(const raw of ['[a](file:///D:/a.txt)','[b](attach:///D:/b.txt)','[标签](attach://'+x+')','`'+a+'`']){
   assert.deepEqual(k.sentParts(raw),{body:raw,files:[]})
 }
})

test('P45 | only canonical pool references, never ordinary @ paths, traversal, examples or code',()=>{
 const path='b'.repeat(64)+'/content.docx'
 const md=k.attachment('a [1].docx',path),old='@".dsh/attachments/v1/'+path+'"'
 const tick=String.fromCharCode(96)
 const text=['@foo',tick+md+tick,tick.repeat(3)+'\n'+old+'\n'+tick.repeat(3),md.replace('content','../content'),md,old].join('\n')
 assert.deepEqual(k.workLinks(text,true).map(t=>text.slice(t.start,t.end)),[md,old])
 assert.deepEqual(k.workLinks(text).map(t=>t.raw),[md])
 assert.equal(k.clipboard(text),text)
})

test('P46 | auto-attachment paragraphs agree across modes, including CRLF and legacy Work references',()=>{
 const loc='a'.repeat(64)+'/content.pdf'
 const md=k.attachment('课程.pdf',loc)
 const body='说明 '+md+'，见上文。'
 for(const end of [md,'@".dsh/attachments/v1/'+loc+'"']){
   const text=body+'\r\n\r\n'+md+'\n\n'+end
   const [inline,a,b]=k.workLinks(text,true)
   assert.equal(inline.trailerStart,undefined)
   assert.equal(a.trailerStart,body.length)
   assert.equal(b.trailerStart,a.end)
   assert.equal(k.sentParts(body+'\r\n\r\n'+md).body,body)
 }
})
