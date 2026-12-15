import { useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { canThink, changeControls, type Model, type Choice } from '../../bridge.js'
import { useAnchoredPosition, useDismiss } from '../base/anchored.js'
import { IconCheckOutline16 } from '../base/icons.js'
import styles from './ModelPicker.module.css'

export function ModelPicker({current,models,thinking,disabled,en}:{
  current:Choice|null; models:Model[]; thinking:boolean; disabled:boolean; en:boolean
}){
  const [panel,setPanel]=useState<'effort'|'list'|null>(null)
  const open=!!panel&&!disabled
  const list=panel==='list'
  const {anchorRef,floatingRef,position}=useAnchoredPosition<HTMLButtonElement,HTMLDivElement>(
    open,{side:'top',align:'end',offset:7,maxHeight:240,minSpace:list?132:92,measureKey:panel??''})
  useDismiss(open,[anchorRef,floatingRef],()=>setPanel(null),{captureEscape:true})
  useLayoutEffect(()=>{
    if(disabled)setPanel(null)
    if(open){
      const target=floatingRef.current?.querySelector<HTMLElement>(list?'[aria-selected=true]':'input')
      target?.focus({preventScroll:true})
      if(list)target?.scrollIntoView({block:'nearest'})
    }
  },[open,list,disabled,floatingRef])

  const model=models.find(m=>m.provider===current?.provider&&m.model===current.model)
  const name=model?.name||model?.model||(en?'Model':'模型')
  const select=en?'Select model':'选择模型'
  const effortLabel=en?'Thinking effort':'思考强度'
  const levels=[{id:'off',name:en?'Off':'不思考'}]
  if(model&&canThink(model)){
    const choices=model.efforts.filter(e=>e.id!=='off')
    if(!choices.some(e=>e.id==='default'))levels.push({id:'',name:en?'Default':'默认'})
    levels.push(...choices)
  }
  const index=thinking&&levels.length>1?Math.max(1,levels.findIndex(e=>e.id===(current?.reasoningEffort??''))):0
  const level=levels[index].name||levels[index].id
  const percent=100*index/Math.max(1,levels.length-1)+'%'
  const chooseLevel=(i:number)=>{
    if(!model)return
    if(i===0)return changeControls({thinking:false})
    const effort=levels[i].id
    changeControls({thinking:true},{provider:model.provider,model:model.model,...(effort?{reasoningEffort:effort}:{})})
  }
  return <span data-chat-model="" className={styles.wrap}>
    <button type="button" ref={anchorRef} aria-label={en?'Model':'模型'} className={styles.trigger}
      title={name+' · '+(model?.provider??'')+' · '+level} disabled={disabled||!model}
      aria-expanded={open} aria-haspopup="dialog" onClick={()=>setPanel(open?null:'effort')}>
      <span>{name}</span><b>{level}</b>
    </button>
    {open&&createPortal(
      <div ref={floatingRef} role="dialog" aria-label={effortLabel} data-chat-picker=""
        className={styles.popup} style={position??{visibility:'hidden'}}>
        {list?<div role="listbox" aria-label={select} className={styles.list}
          onKeyDown={e=>{
            const delta=e.key==='ArrowDown'?1:e.key==='ArrowUp'?-1:0
            if(!delta)return
            e.preventDefault()
            const options=Array.from(e.currentTarget.querySelectorAll('button'))
            options[(options.indexOf(document.activeElement as HTMLButtonElement)+delta+options.length)%options.length].focus()
          }}>
          <div>{select}</div>
          {models.map(m=><button key={JSON.stringify([m.provider,m.model])} type="button" role="option"
            aria-selected={m===model} title={(m.name||m.model)+' · '+m.provider}
            onClick={()=>{
              if(m!==model)changeControls({}, {provider:m.provider,model:m.model})
              setPanel(null)
              anchorRef.current?.focus()
            }}>
            <span>{m.name||m.model}</span><small>{m.provider}</small>{m===model&&<IconCheckOutline16/>}
          </button>)}
        </div>:<div className={styles.effort}>
          <strong>{level}</strong>
          <button type="button" aria-label={select} onClick={()=>setPanel('list')}>
            <span>{name}</span><span aria-hidden="true">›</span>
          </button>
          <div className={styles.track}>
            <div className={styles.fill} style={{width:percent}}/>
            <div className={styles.rail}>
              {levels.map((e,i)=><i key={e.id} style={{left:100*i/Math.max(1,levels.length-1)+'%'}}/>)}
              <div className={styles.thumb} style={{left:percent}}/>
            </div>
            <input type="range" min={0} max={levels.length-1} step={1} value={index}
              disabled={levels.length===1} aria-label={effortLabel} aria-valuetext={level}
              onChange={e=>chooseLevel(e.currentTarget.valueAsNumber)}/>
          </div>
        </div>}
      </div>,document.body)}
  </span>
}
