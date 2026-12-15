import { createElement as h, useMemo, useState, type ReactNode } from 'react'
import { calculate } from '../../../../src/analysis.mjs'
import styles from './CodeBlock.module.css'

// Parse off-document. Rebuild only inert elements and our own controls; never adopt source nodes.
function compile(code:string) {
  if(code.length>24000)throw Error()
  const template=document.createElement('template')
  template.innerHTML=code
  const initial=new Map<string,number>()
  let count=0
  type Render=(values:Map<string,number>,change:(k:string,n:number)=>void)=>ReactNode
  function visit(node:Node,depth:number):Render {
    if(++count>300||depth>16)throw Error()
    const key=count
    if(node.nodeType===3)return ()=>node.textContent
    const el=node as Element, tag=el.localName
    const attr=(k:string)=>el.getAttribute(k)??''
    const number=(k:string,fallback:number)=>attr(k)&&Number.isFinite(+attr(k))?+attr(k):fallback
    if(tag==='input'||tag==='select'){
      const k=attr('name'),type=attr('type')||'number'
      if(!/^[a-zA-Z_]\w{0,31}$/.test(k)||initial.has(k)||initial.size>=24)throw Error()
      if(tag==='select'){
        const options=Array.from(el.children)
        if(!options.length||options.length>40||options.some(o=>o.localName!=='option'||!Number.isFinite(Number(o.getAttribute('value')??o.textContent))))throw Error()
        const value=(o:Element)=>Number(o.getAttribute('value')??o.textContent)
        initial.set(k,value(options.find(o=>o.hasAttribute('selected'))??options[0]))
        return (v,set)=><select key={key} aria-label={attr('aria-label')||k} value={v.get(k)} onChange={e=>set(k,+e.target.value)}>{options.map((o,i)=><option key={i} value={value(o)}>{o.textContent}</option>)}</select>
      }
      if(!['range','number','checkbox'].includes(type))throw Error()
      const check=type==='checkbox', range=type==='range'
      const min=number('min',range?0:-1e12),max=number('max',range?100:1e12),step=number('step',1)
      if(min>max||step<=0)throw Error()
      const clamp=(n:number)=>Math.max(min,Math.min(max,n))
      const start=clamp(number('value',range?(min+max)/2:0))
      initial.set(k,check?Number(el.hasAttribute('checked')):start)
      return (v,set)=><span key={key} className={styles.control}>
        <input type={type} aria-label={attr('aria-label')||k} min={min} max={max} step={step}
          checked={check?!!v.get(k):undefined} value={check?undefined:v.get(k)}
          onChange={e=>set(k,check?Number(e.target.checked):clamp(+e.target.value))}/>
        {range&&!Array.from(template.content.querySelectorAll('output')).some(o=>o.getAttribute('data-calc')===k)&&<b>{v.get(k)}</b>}
      </span>
    }
    if(tag==='output'){
      const expr=attr('data-calc')
      if(!expr||expr.length>256)throw Error()
      return v=>{
        let text='—'
        try{
          const n=calculate(expr.replace(/[A-Za-z_]\w*/g,k=>'('+String(v.get(k))+')'))
          text=String(Number(n.toPrecision(12)))
        }catch{}
        return <output key={key}>{text}</output>
      }
    }
    if(tag==='button'&&attr('type')==='reset')return (_,set)=><button key={key} type="button" onClick={()=>set('',0)}>{el.textContent||'重置'}</button>
    if(tag==='br')return ()=><br key={key}/>
    if(!['h2','h3','h4','section','form','div','p','strong','span','label','small','b','em','fieldset','legend'].includes(tag))throw Error()
    const kids=Array.from(node.childNodes,n=>visit(n,depth+1))
    return (v,set)=>h(tag==='form'?'div':tag,{key},kids.map(render=>render(v,set)))
  }
  const nodes=Array.from(template.content.childNodes,n=>visit(n,0))
  if(!initial.size)throw Error()
  return {initial,nodes}
}

export function Widget({code}:{code:string}){
  const tree=useMemo(()=>{try{return compile(code)}catch{return null}},[code])
  const [values,set]=useState<Map<string,number>>()
  if(!tree)return <pre>{code}</pre>
  const change=(k:string,n:number)=>set(v=>k?new Map(v??tree.initial).set(k,n):undefined)
  return <section data-dc-widget="" aria-label="交互组件" className={styles.widget}>
    {tree.nodes.map(render=>render(values??tree.initial,change))}
  </section>
}
