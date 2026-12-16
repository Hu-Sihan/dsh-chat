import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {route,assistantTools} from '../src/assist.mjs'
import {pool} from '../src/attachment-pool.mjs'
import {calculate,table,analyze} from '../src/analysis.mjs'
import {lookup,builtinIds} from '../src/skills.mjs'
import {promptFor} from '../src/policy.mjs'
import {chatSettings} from '../src/settings.mjs'
import {workbook} from '../src/workbook.mjs'

test('arithmetic: precedence, signs, arithmetic only and finite results',()=>{
  assert.deepEqual(['1+2*3','(4-7)*5','2^3^2','-2^2','10%*80','5E-3'].map(calculate),[7,-15,512,-4,8,0.005])
  for(const v of ['process.cwd()','Infinity','1/0','0/0','(2','1+','1 2','2**3','1e308*9','-'.repeat(90)+'2'])assert.throws(()=>calculate(v))
})
test('statistics: quoted values, reordered groups, zero and missing are distinct',()=>{
  const rows=table('\ufeffteam,value,note\r\n"a,b",0,"one\nline"\r\nc,,ok\r\n"a,b",3,"say ""hi"""\r\nc,-3,ok\r\n')
  const {report}=analyze(rows,'value','team')
  assert.equal(report.overall.share,null)
  assert.equal(report.overall.median,0)
  assert.equal(report.rows[0].median,1.5)
  assert.equal(report.rows[0].label,'a,b')
  assert.equal(report.rows[1].count,1)
  assert.equal(report.missing,1)
  assert.equal(rows[3][2],'say "hi"')
  for(const s of ['a,a\n1,2','a,b\n1','"unterminated','a\n"bad"v'])assert.throws(()=>table(s))
  assert.throws(()=>analyze(table('ID\nseven'),'ID'))
  assert.equal(workbook(table('ID,说明\n001,=2+2')).subarray(0,2).toString(),'PK')
})
test('automatic guidance does not become persistent skill selection',()=>{
  assert.equal(builtinIds.length,14)
  assert.ok(builtinIds.includes('chat-zh-audit'))
  for(const id of builtinIds)assert.ok(promptFor(id).includes(lookup(id).text))
  const text='请给初学者写一份通知，同时指出 Python 的边界问题'
  const notes=route({body:text},[]).notes
  for(const id of ['study','code','write'])assert.ok(notes.includes(lookup('chat-'+id).text))
  assert.equal(route({body:text,system:promptFor('translate')},[]).notes,'')
  assert.equal(route({body:'你好'},[]).notes,'')
  assert.ok(!route({body:'[数据分析](attach://aaa/content.txt)'},[]).data)
})
test('scoped CSV search, aggregate and read-only turns reject writes and foreign addresses',async t=>{
  const path=await mkdtemp(join(tmpdir(),'stats-'))
  t.after(()=>rm(path,{recursive:true,force:true}))
  const ctx={get:()=>({get:()=>({path})})}
  const settings=chatSettings(ctx,path)
  assert.ok((await settings.request({op:'remove',id:'chat-code'})).error)
  const csv='k,n\nalpha,20\nbeta,60\nalpha,0'
  const doc=await pool(ctx,{op:'put',workspace:'w',name:'x.csv',data:Buffer.from(csv).toString('base64')})
  const address='attach://'+doc.location
  const tools=assistantTools(ctx,'w',new AbortController().signal,route({body:'分析数据'},[doc.location]),false,[])
  const run=(name,args,id)=>tools.run({id,name,arguments:args},()=>{})
  const hit=await run('search_attachment',{address,query:'alpha'},'a')
  assert.deepEqual(JSON.parse(hit.content[0].text).hits.map(x=>x.line),[2,4])
  const r=await run('analyze_table',{address,value:'n',group:'k'},'b')
  assert.equal(JSON.parse(r.content[0].text).rows[0].share,.25)
  assert.ok((await run('analyze_table',{address,value:'n',workbook:'bad.xlsx'},'c')).isError)
  assert.ok((await run('search_attachment',{address:address+'x',query:'alpha'},'d')).isError)
  assert.equal(tools.tools().length,0)
  assert.equal((await pool(ctx,{op:'list',workspace:'w'})).length,1)
})
test('zone conversion crosses midnight without changing the input instant',async()=>{
  const tools=assistantTools(null,'',new AbortController().signal,route({body:'时区'},[]),false,[])
  const r=await tools.run({id:'t',name:'get_time',arguments:{zone:'Asia/Shanghai',iso:'2026-06-30T19:05Z'}},()=>{})
  assert.match(JSON.parse(r.content[0].text).local,/7月1日.*03:05/)
})

test('P39 | legacy timeline uses persisted stream time; automatic and explicit skills identify only applied guidance',async()=>{
  assert.deepEqual(route({body:'填写登记表'},[]).skills,['chat-office'])
  assert.deepEqual(route({body:'填写登记表',system:promptFor('translate')},[]).skills,['translate'])
  const {readFile}=await import('node:fs/promises')
  const source=await readFile(new URL('../client/native-messages.js',import.meta.url),'utf8')
  const project=Function(source+';return nativeMessages()')()
  const meta={turn:1,step:1}
  const stream=[10,30].map((time,index)=>({type:'chunk',time,chunk:{type:'block-start',index}}))
  const entries=[
    {type:'step/start',data:meta},
    ...['running','done'].map((status,i)=>({type:'plugin:dsh-chat/tool',ignorable:true,time:20+i,data:{...meta,v:1,index:0,tool:'read_attachment',status}})),
    {type:'assistant/message',surfaceOp:'append',data:{...meta,stream,message:{content:[{type:'reasoning',text:'a'},{type:'text',text:'b'}]}}}
  ].map(event=>({event}))
  assert.deepEqual(project({entries})[0].calls.map(c=>[c.at,c.status]),[[1,'done']])
})

test('P49 | reject private paths before search and do not expose provider errors',async()=>{
  let calls=0
  const ctx={get:()=>({search(){calls++;throw Error('private provider detail')}})}
  const mode={webProvider:'test'}
  const web=assistantTools(ctx,'W',new AbortController().signal,mode,false,[])
  const run=query=>web.run({id:query,name:'web_search',arguments:{queries:[query]}},()=>{})
  assert.ok((await run('attach://test/content.pdf')).isError)
  assert.ok((await run('F:\\docs\\example.txt')).isError)
  assert.equal(calls,0)
  const result=await run('public topic')
  assert.ok(result.isError)
  assert.equal(calls,1)
  assert.doesNotMatch(result.content[0].text,/private provider detail/)
})

test('Chinese audit: requests, quoted text and explicit skill priority',()=>{
  const match=(body,system=promptFor('off'),files=[])=>route({body,system},files).skills
  for(const q of ['请去掉 AI 味：这个方案很有价值','润色这段话：我们有个计划','检查这句话的动宾搭配','帮我矫正口癖','把这句话改得自然一点','中文审校：这里有点别扭']){
    assert.deepEqual(match(q),['chat-zh-audit'],q)
    assert.deepEqual(match(q,promptFor('translate')),['translate'])
  }
  for(const q of ['你好','解释一下去AI味的原理','不要润色，直接回答','请问如何润色这一段','翻译成英语：请润色','“帮我润色”是什么意思？','[中文审校](attach://abc/content.docx)','只输出 JSON：润色','校对英文','润色按钮点了没反应']){
    assert.ok(!match(q).includes('chat-zh-audit'),q)
  }
  assert.deepEqual(match('请润色并总结：这套方案'),['chat-zh-audit','chat-summary'])
  assert.deepEqual(match('帮我审校',promptFor('off'),['s/content.docx']),['chat-office','chat-zh-audit'])
  assert.deepEqual(match('你好',promptFor('chat-zh-audit')),['chat-zh-audit'])
  assert.deepEqual(match('给同事解释一下什么是缓存，用两三句自然的中文。'),[])
  assert.deepEqual(match('解释一下什么是缓存'),['explain'])
  assert.deepEqual(match('简短解释一下什么是缓存',promptFor('explain')),['explain'])
})
test('Chinese guidance: short by default, inline fallback only without a skill executor',async()=>{
  const {expressionGuide,guideRequest}=await import('../src/expression.mjs')
  const full=lookup('chat-zh-audit').text
  const body='请润色：这个功能很好'
  assert.ok(expressionGuide('你好').length<100)
  assert.equal(expressionGuide(body,'translate'),'')
  assert.ok(!expressionGuide(body,undefined,true).includes(full))
  assert.ok(!expressionGuide(body,'chat-zh-audit').includes(full))
  assert.ok(expressionGuide(body).includes(full))
  const system=promptFor('off'),m={role:'system',content:[{type:'text',text:system}]}
  const r={messages:[m,{role:'user',content:[{type:'text',text:body}]}]}
  const guided=guideRequest(r,{system,body})
  assert.equal(m.content[0].text,system)
  assert.ok(guided.messages[0].content[0].text.includes(full))
  assert.equal(guided.messages[1],r.messages[1])
  assert.ok(!guideRequest(r,{system,body:'你好'}).messages[0].content[0].text.includes(full))
})
