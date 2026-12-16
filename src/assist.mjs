import {randomUUID} from 'node:crypto'
import {lookup} from './skills.mjs'
import {auditId,auditRequest} from './expression.mjs'
import {pool} from './attachment-pool.mjs'
import {calculate,analyze,table} from './analysis.mjs'
import {workbook} from './workbook.mjs'
import {office,documentJob} from './office.mjs'

const intents=[
  ['widget',/小组件|内联\s*html|交互式?(?:卡片|控件|计算器)|html.widget|interactive widget/i],
  ['format',/只输出\s*(json|csv)|提取字段|结构化|json schema/i],
  ['code',/调试|编程|写代码|代码|断言|报错|traceback|debug|python|javascript/i],
  ['data',/数据分析|统计|分组|均值|中位数|占比|柱状|折线|图表|csv|绘制|bar chart|画.{0,8}图|chart|median|group by/i],
  ['math',/计算|求值|算式|百分比|算一下|calculate|[\d)]\s*[+*/^×÷-]\s*[\d(]/i],
  ['office',/文档|填表|填写|表格|excel|word|pdf|docx|xlsx/i],
  ['study',/初学者|陪练|考考我|引导|练习题|出题|别给答案|teach me/i],
  ['write',/润色|改写|写一|写成|起草|文案|邮件|通知|rewrite/i],
  ['summary',/纪要|总结|摘要|概括|提炼|summari[sz]e/i],
  ['review',/核对|核查|证据|查证|资料对比|fact.check/i],
  ['plan',/计划|规划|方案|决策|对比|比较|优缺点|roadmap/i],
  ['translate',/翻译|译成|译为|translate/i],
  ['explain',/解释一|讲解|解释下|什么是|原理|explain/i],
]
export function route(binding,locations){
  const text=(binding?.body??'').replace(/\[[^\]\n]{1,1024}\]\(attach:\/\/[^\n]*?\)/g,'').slice(0,12000)
  const pinned=binding?.system?.match(/\[Chat Skill ([a-z0-9-]+) v/)?.[1]
  const audit=!pinned&&auditRequest(text)
  // Quoted material may itself mention a plan, code or data. Match other
  // requests in the same instruction, not arbitrary words in the sample.
  // The teaching recipe requires an example and a closing misconception.
  // Respect explicit brevity unless the user pinned that teaching skill.
  const brief=/(?:简短|简要|简洁|一句话|言简意赅|长话短说|简明|简答|[一二两三四五六七八九十\d]{1,3}\s*(?:句|字以内|个字以内)|in (?:one|two|three) sentences?)/i.test(text)
  const matches=intents.filter(([id,pattern])=>{
    if(brief&&id==='explain')return false
    if(audit&&id==='write')return false
    return pattern.test(audit||text)
  }).map(([id])=>id)
  if(audit)matches.unshift(auditId)
  const csv=locations.filter(s=>/\.csv$/i.test(s)).map(s=>'attach://'+s)
  const data=!!csv.length||matches.includes('data')||pinned==='chat-data'||/绘图|作图|可视化|画图|聚合|总额|汇总表|analyze_table|create_chart|bar graph/i.test(text)
  const math=data||matches.includes('math')||pinned==='chat-math'||/重算|换算|算出|增长率|平均|calculate|[0-9]+%/i.test(text)
  const search=locations.filter(s=>/\.(?:txt|csv|md|json|log)$/i.test(s)).map(s=>'attach://'+s)
  const time=/时区|现在几点|当前时间|星期几|今天几号|今天是|日期换算|当地时间|北京时间|timezone|time zone|what time|current date|get_time/i.test(text)
  if(csv.length&&!matches.includes('data'))matches.unshift('data')
  if(locations.some(s=>/\.(docx?|xlsx)$/i.test(s))&&!matches.includes('office'))matches.unshift('office')
  const skills=pinned?[pinned]:matches.slice(0,4).map(k=>lookup(k)?k:'chat-'+k)
  const notes=pinned?'':skills.map(k=>lookup(k).text).join('\n')
  return {math,data,csv,search,time,notes,skills,pinned}
}
const string={type:'string'}
function tool(name,description,properties,required){
  return {name,description,parameters:{type:'object',additionalProperties:false,properties,required}}
}
const calc=tool('calculate','批量核算算术表达式，支持括号、+ - * / ^ 及后缀 %。不执行代码。',{
  expressions:{type:'array',items:string,minItems:1,maxItems:24}},['expressions'])
const chart=tool('create_chart','按需导出 PNG，1–24 个有序数值，横轴标签请简短。',{
  name:string,title:string,kind:{type:'string',enum:['bar','line']},
  points:{type:'array',minItems:1,maxItems:24,items:{type:'object',additionalProperties:false,properties:{label:string,value:{type:'number'}},required:['label','value']}}
},['name','title','kind','points'])

function validate(ok){if(!ok)throw Error('invalid')}
function simple(s,n){return typeof s==='string'&&s.trim()&&s.length<=n&&!/[\x00-\x1f]/.test(s)}
export function assistantTools(ctx,workspace,signal,mode,allowWrite,outputs){
  const list=[]
  if(mode.webProvider)list.push(tool('web_search','搜索公开网页，返回可引用的网址和摘要。仅传公开关键词。',{
    queries:{type:'array',items:{type:'string',maxLength:256},minItems:1,maxItems:3}},['queries']))
  if(mode.math)list.push(calc)
  if(mode.time)list.push(tool('get_time','查询当前时间或转换含偏移的 ISO 时间。zone 为 IANA 时区，默认本机。',{zone:string,iso:string},[]))
  if(mode.search?.length)list.push(tool('search_attachment','在已选 UTF-8 文本内按字面查找，返回行号与片段。最多 20 处，不执行表达式。',{address:{type:'string',enum:mode.search},query:string},['address','query']))
  if(mode.data){
    list.push(tool('analyze_table','分组统计有效数、合计、均值、中位数、极值和总额占比（小数）。传带表头 CSV 或本轮 CSV 附件地址，缺失留空，零保留。可同次输出带公式的 Excel 和分组合计柱状图。',{
      csv:string,...(mode.csv.length?{address:{type:'string',enum:mode.csv}}:{}),
      group:{type:'string',description:'可选分组列名'},value:{type:'string',description:'数值列名'},
      ...(allowWrite?{workbook:{type:'string',description:'可选 .xlsx 文件名'},...(office?{chart:{type:'string',description:'可选 .png 文件名'}}:{})}:{})
    },['value']))
    if(allowWrite&&office)list.push(chart)
  }
  let remaining=list.length?4:0
  const ids=new Set()
  const validName=(name,ext)=>simple(name,95)&&/^[\p{L}\p{N}_-][\p{L}\p{N}_ .()-]+$/u.test(name)&&name.toLowerCase().endsWith('.'+ext)
  async function save(name,data){
    validate(allowWrite&&outputs.length<10&&!outputs.some(o=>o.name.toLowerCase()===name.toLowerCase()))
    const doc=await pool(ctx,{workspace,op:'put',chat:true,name,data:data.toString('base64')},undefined,signal)
    outputs.push(doc)
    return '['+doc.name+'](attach://'+doc.location+')'
  }
  async function draw(name,title,kind,points){
    validate(validName(name,'png')&&simple(title,60)&&['line','bar'].includes(kind)&&Array.isArray(points)&&points.length>0&&points.length<=24)
    validate(points.every(p=>p&&simple(p.label,32)&&Number.isFinite(p.value)&&Math.abs(p.value)<=1e12&&(!p.value||Math.abs(p.value)>=1e-6)))
    const clean=points.map(({label,value})=>({label,value}))
    const data=await documentJob(ctx,workspace,signal,'chart','png',{title,kind,points:clean})
    return save(name,data)
  }
  async function execute(name,a){
    if(name==='web_search'){
      validate(Array.isArray(a.queries)&&a.queries.length>=1&&a.queries.length<=3&&
        a.queries.every(q=>simple(q,256)&&!/(?:attach|file|session):|[a-z]:[\\/]/i.test(q)))
      const web=ctx.get('web')
      const timeout=AbortSignal.any([signal,AbortSignal.timeout(30000)])
      const results=[]
      for(const query of new Set(a.queries.map(q=>q.trim()))){
        timeout.throwIfAborted()
        const result=await web.search({query,maxResults:5,llmProvider:mode.webProvider},timeout)
        const sources=[]
        for(const item of result.sources.slice(0,5)){
          if(!URL.canParse(item.url))continue
          const url=new URL(item.url)
          if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.href.length>2048)continue
          sources.push({url:url.href,title:item.title?.slice(0,200),snippet:(item.snippet||item.summary)?.slice(0,800),publishedAt:item.publishedAt?.slice(0,64)})
        }
        results.push({query,content:result.content?.slice(0,2000),sources})
      }
      return results
    }
    if(name==='get_time'){
      validate(a.zone===undefined||simple(a.zone,90))
      validate(a.iso===undefined||simple(a.iso,40)&&/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(a.iso))
      const date=a.iso?new Date(a.iso):new Date()
      const f=new Intl.DateTimeFormat('zh-CN',{timeZone:a.zone,dateStyle:'full',timeStyle:'long',hour12:false})
      return {iso:date.toISOString(),zone:f.resolvedOptions().timeZone,local:f.format(date)}
    }
    if(name==='search_attachment'){
      validate(simple(a.query,100)&&mode.search.includes(a.address))
      const file=await pool(ctx,{workspace,op:'get',location:a.address.slice(9)})
      validate(file.size<=4194304)
      const text=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.from(file.data,'base64'))
      const hits=[]
      let line=0
      for(const m of text.matchAll(/[^\r\n]*(?:\r\n|\r|\n|$)/g)){
        line++
        const pos=m[0].indexOf(a.query)
        if(pos<0)continue
        if(hits.length===20)return {hits,more:true}
        hits.push({line,text:m[0].slice(Math.max(0,pos-100),pos+a.query.length+100).trimEnd()})
      }
      return {hits,more:false}
    }
    if(name==='calculate'){
      validate(Array.isArray(a.expressions)&&a.expressions.length>0&&a.expressions.length<=24)
      return a.expressions.map(calculate)
    }
    if(name==='create_chart')return await draw(a.name,a.title,a.kind,a.points)
    let csv=a.csv
    if(a.address!==undefined){
      validate(mode.csv.includes(a.address)&&csv===undefined)
      const file=await pool(ctx,{workspace,op:'get',location:a.address.slice(9)})
      validate(file.size<=524288)
      csv=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.from(file.data,'base64'))
    }
    const analysis=analyze(table(csv),a.value,a.group)
    const report=analysis.report
    if(a.workbook!==undefined){
      validate(validName(a.workbook,'xlsx'))
      report.workbook=await save(a.workbook,workbook(null,analysis))
    }
    if(a.chart!==undefined){
      const points=report.rows.map(r=>({label:r.share===null||r.label.length>19?r.label:r.label+' · '+(100*r.share).toFixed(2)+'%',value:r.sum}))
      report.chart=await draw(a.chart,a.value+' · 分组合计','bar',points)
    }
    return report
  }
  async function run(call,started){
    const def=list.find(t=>t.name===call.name)
    if(!def||!remaining||typeof call.id!=='string'||!call.id||ids.has(call.id))throw Error('Invalid analysis call')
    ids.add(call.id)
    remaining--
    const result={id:randomUUID(),role:'tool',source:{kind:'tool',callId:call.id},toolCallId:call.id}
    const before=outputs.length
    started('',call.name)
    try{
      signal.throwIfAborted()
      const a=typeof call.arguments==='string'?JSON.parse(call.arguments):call.arguments
      validate(a&&Object.keys(a).every(k=>Object.hasOwn(def.parameters.properties,k)))
      const value=await execute(call.name,a)
      return {...result,isError:false,content:[{type:'text',text:JSON.stringify(value)}]}
    }catch{
      signal.throwIfAborted()
      if(call.name==='web_search')return {...result,isError:true,content:[{type:'text',text:'智能搜索失败，请检查公开查询词、网络及 DSH 搜索服务配置。未获得可引用的结果。'}]}
      if(call.name==='get_time'||call.name==='search_attachment')return {...result,isError:true,content:[{type:'text',text:call.name==='get_time'?'时间格式或时区无效。':'未能检索：需要本轮选定、4 MiB 以内的 UTF-8 文本。'}]}
      const partial=outputs.slice(before).map(o=>o.name)
      return {...result,isError:true,content:[{type:'text',text:(partial.length?'已保存 '+partial.join('、')+'；其余':'')+
        (call.name==='calculate'?'计算失败，检查算式格式与除数。':'处理失败。核对字段、数值、文件名和图表限制；只有用户要求交付时才允许导出。')}]}
    }
  }
  return {budget:remaining,tools:()=>remaining?list:[],run}
}
