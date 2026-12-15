import {useLayoutEffect,useState,useRef} from 'react'
import {createPortal} from 'react-dom'
import {getDraft,setDraftText,setDraftFiles,readDraftFiles} from '../../services/chat/drafts.js'
import {links,poolEvent} from '../../services/chat/pool.js'
import {sentLinkStyle} from './draft-cards.js'
import styles from './ChatInput.module.css'

type Row={md:string;name:string;section:string;hint:string;id?:string;location?:string}
type Result={name:string;md:string;id?:string;location?:string}|{text:string;more:boolean}
type NativeMenu={
  update(draft:{text:string;end:number;files:ReturnType<typeof getDraft>['attachments'];apply:(row:Result,start:number,end:number)=>void}):boolean
  key(key:string):boolean
  dispose():void
}
type Hit={start:number;end:number;query:string;value:string}
export function useReferences(key:string|null,workspace:string|null,textarea:any,disabled:boolean,error:(s:string)=>void){
  const draft=getDraft(key)
  const view=links.project(draft.text)
  const [hit,setHit]=useState<Hit|null>(null)
  const [rows,setRows]=useState<Row[]>([])
  const [index,select]=useState(0)
  const seq=useRef(0)
  const [busy,setBusy]=useState(false)
  const owner=useRef<NativeMenu|null>(null)
  const [visible,setVisible]=useState(false)
  function release(){
    owner.current?.dispose()
    owner.current=null
  }
  function dismiss(){seq.current++;release();setVisible(false);setHit(null);setRows([]);select(0)}
  useLayoutEffect(()=>{
    dismiss()
    return ()=>{seq.current++;release()}
  },[key,workspace])
  function track(el:HTMLTextAreaElement){
    const end=el.selectionStart
    const prefix=el.value.slice(0,end)
    const match=/(?:^|\s)(@"[^"]*|@[^\s]*)$/u.exec(prefix)
    if(!match||end!==el.selectionEnd||disabled||busy)return dismiss()
    const start=end-match[1].length
    const current=getDraft(key)
    const projected=links.project(current.text)
    if(projected.value!==el.value||projected.chips.some(t=>t.left<end&&t.right>start))return dismiss()
    const ticket=++seq.current
    const value=el.value
    const files=current.attachments
    const query=match[1].replace(/^@"?/,'')
    if(!owner.current)owner.current=poolEvent({op:'mentions',workspace,editor:el,visible:setVisible,dismiss}).owner??null
    if(owner.current?.update({text:value,end,files,apply:(row,a,b)=>{
      if(seq.current!==ticket||getDraft(key)!==current||el.value!==value||a!==start||b!==end)return
      void choose(row,{start:a,end:b,value,query})
    }})){
      setHit(null);setRows([])
      return
    }
    release()
    setVisible(false)
    // Compatibility path for hosts without a retained Work session.
    setHit({start,end,query,value});setRows([]);select(0)
    const task=poolEvent({op:'list',workspace,query,files}).task
    Promise.resolve(task).then(result=>{
      if(ticket===seq.current)setRows(result??[])
    }).catch(()=>{if(ticket===seq.current)dismiss()})
  }
  async function choose(row:Result,at=hit){
    if(!row||!at||disabled||busy)return
    const current=getDraft(key)
    const projection=links.project(current.text)
    if(projection.value!==at.value)return
    const more='text' in row&&row.more
    if(!more)dismiss()
    const ticket=seq.current
    try{
      let files=current.attachments
      if('md' in row&&row.id&&!files.some(f=>f.poolId===row.id)){
        setBusy(true)
        const doc=await poolEvent({op:'get',workspace,location:row.location}).task
        if(!doc||doc.id!==row.id||doc.name!==row.name)throw Error('附件不可用，请重新选择')
        const raw=new File([Uint8Array.from(atob(doc.data),c=>c.charCodeAt(0))],doc.name)
        files=await readDraftFiles([raw],files)
        Object.assign(files.at(-1)!,{poolId:row.id,location:doc.location,address:doc.location})
      }
      if(seq.current!==ticket||getDraft(key)!==current||!textarea.current)return
      if(files!==current.attachments)setDraftFiles(key,files)
      const insert='text' in row?row.text:row.md+' '
      const text=current.text.slice(0,projection.raw(at.start))+insert+current.text.slice(projection.raw(at.end))
      if('md' in row)poolEvent({op:'remember',md:row.md})
      setDraftText(key,text)
      const pos=at.start+links.project(insert).value.length
      requestAnimationFrame(()=>{
        const el=textarea.current
        if(!el||seq.current!==ticket||getDraft(key).text!==text)return
        el.focus();el.setSelectionRange(pos,pos)
        if(more)track(el)
      })
      error('')
    }catch(e){error((e as Error).message)}finally{setBusy(false)}
  }
  function keydown(e:any){
    if(e.nativeEvent.isComposing||e.keyCode===229)return false
    if(owner.current){
      const name=({Escape:'escape',Tab:e.shiftKey?'tabBack':'tab',ArrowUp:'up',ArrowDown:'down',Enter:'enter'} as Record<string,string>)[e.key]
      if(name&&(!e.shiftKey||e.key==='Tab')&&owner.current.key(name)){
        e.preventDefault()
        if(name==='escape'||name==='tabBack')dismiss()
        return true
      }
    }
    if(hit&&e.key==='Escape'){e.preventDefault();dismiss();return true}
    if(!hit||!rows.length)return false
    if(!['ArrowUp','ArrowDown','Enter','Tab'].includes(e.key)||e.shiftKey)return false
    e.preventDefault()
    if(e.key==='ArrowUp'||e.key==='ArrowDown'){
      const n=(index+(e.key==='ArrowDown'?1:-1)+rows.length)%rows.length
      select(n)
      document.getElementById('dc-option-'+n)?.scrollIntoView({block:'nearest'})
    }else void choose(rows[index])
    return true
  }
  const r=textarea.current?.closest('[data-dc-editor]')?.parentElement?.getBoundingClientRect()
  const above=r&&window.innerHeight-r.bottom<Math.min(rows.length*40+50,300)&&r.top>window.innerHeight-r.bottom
  const menu=hit&&rows.length&&r?createPortal(
    <div className={styles.refMenu} role="listbox" aria-label="引用" data-dc-references=""
       style={{left:Math.min(r.left,Math.max(8,innerWidth-350)),maxHeight:Math.min(278,(above?r.top:innerHeight-r.bottom)-12),
       ...(above?{bottom:innerHeight-r.top+5}:{top:r.bottom+5})}}
       onMouseDown={e=>e.preventDefault()}>
      {rows.map((row,i)=><div key={row.md+i}>
        {rows[i-1]?.section!==row.section&&<div className={styles.refGroup}>{row.section}</div>}
        <button type="button" id={'dc-option-'+i} role="option" aria-selected={index===i} title={row.name}
          onMouseMove={()=>select(i)} onClick={()=>void choose(row)}>
          <span>{row.name}</span><small>{row.hint}</small>
        </button>
      </div>)}
    </div>,document.body):null
  return {view,menu,expanded:visible||!!menu,keydown,track,dismiss,busy}
}

export function ReferenceText({text}:{text:string}){
  const parts=[],tokens=links.parse(text)
  let from=0
  for(const t of tokens){
    parts.push(text.slice(from,t.start),<span key={t.start} data-dc-ref={t.url.split(':')[0]} role="link" tabIndex={0}
      onClick={e=>{if(!e.shiftKey&&window.getSelection()?.isCollapsed)poolEvent({op:'activate',md:t.raw})}}
      onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();poolEvent({op:'activate',md:t.raw})}}}
      title={t.title} style={t.url.startsWith('attach://')?sentLinkStyle():{cursor:'pointer',userSelect:'all',color:'var(--dsw-alias-brand-text,#456be0)',background:'#6688ff12',borderRadius:5,padding:'1px 3px'}}>{t.name}</span>)
    from=t.end
  }
  return <>{parts}{text.slice(from)}</>
}
