import { useId, useLayoutEffect, useMemo, useRef, useState, type RefObject, type MutableRefObject } from 'react'
import { dispatchNative, useNative } from '../../bridge.js'
import type { Message } from '../../services/chat/types.js'
import './TurnRail.css'

type Turn = {id?: string; seq?: number; prompt: string; response: string}
type Props = {
  scroll: HTMLElement
  column: RefObject<HTMLDivElement | null>
  sessionId: string
  messages: Message[]
  sticky: MutableRefObject<boolean>
}

// Only index the path returned by getVisibleMessages. Never use a tool
// result, reasoning block or file body as a preview.
function turnsOf(messages: Message[], earlier: Turn[]): Turn[] {
  const turns = earlier.slice()
  let item: Turn | undefined
  for (const message of messages) {
    if (message.role === 'user') {
      item = {id:message.id, prompt:message.content.slice(0,150) || message.files[0]?.name || '', response:''}
      turns.push(item)
    } else if (item && item.response.length < 280) {
      for (const block of message.blocks) {
        if (block.type === 'text') item.response += block.text.slice(0,280-item.response.length)
        if (item.response.length >= 280) break
      }
    }
  }
  return turns
}

const pitch = 10
const behavior = () => matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'

export function TurnRail({scroll, column, sessionId, messages, sticky}: Props) {
  const native = useNative()
  const earlier = native?.earlierTurns ?? []
  const turns = useMemo(()=>turnsOf(messages,earlier),[messages,native?.earlierTurns])
  const count = turns.length
  const rail = useRef<HTMLDivElement>(null)
  const inside = useRef(false)
  const [active, setActive] = useState(0)
  const [height,setHeight] = useState(0)
  const [offset,setOffset] = useState(0)
  const [preview,setPreview] = useState<number | null>(null)
  const [pending,setPending] = useState<number | null>(null)
  const [error,setError] = useState('')
  const request = useRef(0)
  const target = useRef<{top:number;id:string} | null>(null)
  const tip = useId()
  const path = useMemo(()=>JSON.stringify(turns.map(turn=>turn.id ?? turn.seq)),[turns])
  const [focus,setFocus] = useState<number | null>(null)
  const nextFocus = useRef<number | null>(null)
  const recheck = useRef<() => void>(()=>{})

  // All coordinates belong to Work's scrollport, not the editor iframe.
  // Binary search keeps scrolling independent of the length of the history.
  useLayoutEffect(()=>{
    const list=column.current
    if(!list || count<2)return
    const seat=scroll.querySelector<HTMLElement>('[data-composer-seat]')
    const nodes=list.querySelectorAll<HTMLElement>('[data-dc-turn-id]')
    const frame=rail.current
    const track=()=>{
      if(!nodes.length || !list.getClientRects().length)return
      const edge=scroll.getBoundingClientRect().top+24
      let low=0,high=nodes.length
      while(low<high){
        const mid=(low+high)>>>1
        if(nodes[mid].getBoundingClientRect().top<=edge)low=mid+1
        else high=mid
      }
      const pin=target.current
      if(pin && Math.abs(scroll.scrollTop-pin.top)<2){
        const index=turns.findIndex(item=>item.id===pin.id)
        if(index>=0){setActive(index);return}
      }
      const bottom=scroll.scrollHeight-scroll.clientHeight-scroll.scrollTop<2
      setActive(bottom ? count-1 : earlier.length+Math.max(0,low-1))
    }
    recheck.current=track
    const resize=()=>{
      const available=scroll.clientHeight-(seat?.offsetHeight??0)
      frame?.parentElement?.style.setProperty('--dc-turn-band',available+'px')
      setHeight(Math.min(420,Math.max(0,available-64),count*pitch+2))
      track()
    }
    const observer=new ResizeObserver(resize)
    observer.observe(scroll)
    observer.observe(list)
    if(seat)observer.observe(seat)
    scroll.addEventListener('scroll',track,{passive:true})
    resize()
    return ()=>{
      observer.disconnect()
      scroll.removeEventListener('scroll',track)
      recheck.current=()=>{}
      target.current=null
    }
  },[scroll,column,path])

  // Don't move the ladder underneath a hovering pointer.
  useLayoutEffect(()=>{
    const el=rail.current
    if(!el || !height || inside.current || el.querySelector(':focus-visible'))return
    const center=active*pitch+6
    const y=center-el.scrollTop
    if(y<24 || y>height-24)el.scrollTop=center-height/2
    setOffset(el.scrollTop)
  },[height,active,count])

  useLayoutEffect(()=>{
    if(nextFocus.current===null)return
    const button=rail.current?.querySelector<HTMLButtonElement>('[data-turn="'+(nextFocus.current+1)+'"]')
    if(button){
      nextFocus.current=null
      button.focus({preventScroll:true})
    }
  },[focus,offset])

  useLayoutEffect(()=>()=>{ request.current++ },[scroll,sessionId])

  async function navigate(item:Turn){
    if(item.seq!==undefined && pending!==null)return
    const token=++request.current
    setError('')
    let id=item.id
    try{
      if(item.seq!==undefined){
        setPending(item.seq)
        id=await dispatchNative({op:'turn',id:sessionId,seq:item.seq}) as string|undefined
      }
      if(!id)throw Error()
      // A successful history fetch precedes the React commit of its rows.
      const selector='[data-dc-turn-id="'+CSS.escape(id)+'"]'
      let node=column.current?.querySelector<HTMLElement>(selector)
      for(let i=0;!node && i<60 && request.current===token;i++){
        await new Promise(requestAnimationFrame)
        node=column.current?.querySelector<HTMLElement>(selector)
      }
      if(request.current!==token || scroll.dataset.dcResident!=='chat')return
      if(!node)throw Error()
      const top=Math.max(0,Math.min(scroll.scrollHeight-scroll.clientHeight,
        scroll.scrollTop+node.getBoundingClientRect().top-scroll.getBoundingClientRect().top-16))
      sticky.current=top>=scroll.scrollHeight-scroll.clientHeight-1
      target.current={id,top}
      scroll.scrollTo({top,behavior:behavior()})
      recheck.current()
    }catch{
      if(request.current===token)setError('无法定位该轮，请重试')
    }finally{
      if(request.current===token)setPending(null)
    }
  }

  if(count<2)return null
  // Fixed pitch lets us mount just the visible band and its neighbours.
  // Retain the current and keyboard-focused marks outside the band too.
  const start=Math.max(0,Math.floor(offset/pitch)-5)
  const end=Math.min(count,Math.ceil((offset+height)/pitch)+5)
  const indices=new Set<number>()
  for(let i=start;i<end;i++)indices.add(i)
  if(active<count)indices.add(active)
  if(focus!==null && focus<count)indices.add(focus)
  const shown=preview===null ? undefined : turns[preview]
  const y=(preview??0)*pitch+6-offset
  return <div data-dc-turn-slot="">
    <nav aria-label="轮次导航" data-dc-turn-rail="" style={{height}}
      onPointerEnter={()=>{inside.current=true}}
      onPointerLeave={()=>{inside.current=false;setPreview(null);setError('')}}>
      <div ref={rail} data-dc-turn-scroll="" data-before={offset>0}
        data-after={offset+height<count*pitch+1}
        onScroll={event=>setOffset(event.currentTarget.scrollTop)}>
        <div style={{position:'relative',height:count*pitch}}>
        {Array.from(indices).sort((a,b)=>a-b).map(index=>{
          const turn=turns[index]
          return <button type="button" key={turn.id??turn.seq} style={{top:index*pitch}}
          data-turn={index+1} data-older={turn.seq!==undefined?'':undefined}
          aria-current={active===index?'true':undefined}
          aria-busy={pending===turn.seq?'true':undefined}
          aria-label={(turn.id?'跳转到':'加载并跳转到')+'第 '+(index+1)+' 轮'}
          aria-describedby={preview===index?tip:undefined}
          tabIndex={active===index?0:-1}
          onPointerMove={()=>setPreview(index)}
          onFocus={()=>{setFocus(index);setPreview(index)}}
          onBlur={()=>{setFocus(null);setPreview(null)}}
          onClick={()=>void navigate(turn)}
          onKeyDown={event=>{
            const to=({ArrowUp:index-1,ArrowDown:index+1,Home:0,End:count-1} as Record<string,number>)[event.key]
            if(event.key==='Escape')setPreview(null)
            if(typeof to!=='number')return
            event.preventDefault()
            const next=Math.max(0,Math.min(count-1,to))
            const el=rail.current!
            if(next===index)return
            nextFocus.current=next
            el.scrollTop=next*pitch+6-height/2
            setOffset(el.scrollTop)
            setFocus(next)
          }}/>
        })}
        </div>
      </div>
      {shown && y>=0 && y<=height && <div data-dc-turn-preview="" id={tip} role="tooltip"
        style={{top:Math.max(0,Math.min(y-50,height-100))}}>
        <strong>{error||shown.prompt||'第 '+((preview??0)+1)+' 轮'}</strong>
        {shown.response && <span>{shown.response}</span>}
      </div>}
    </nav>
  </div>
}
