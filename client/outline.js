// One painted box for both editors. Only its vertical geometry is animated.
// Keep the horizontal anchors in viewport coordinates across reparenting.
function composerOutline(frame) {
  const node=document.createElement('div')
  node.dataset.dcOutline=''
  node.setAttribute('aria-hidden','true')
  node.style.cssText='position:absolute;pointer-events:none;box-sizing:border-box;background:var(--dsw-specific-input-major,#fff);--dsw-elevation-stroke-color:var(--dsw-alias-border-l2);box-shadow:var(--dsw-elevation-soft,0 0 0 1px #868b971f,0 4px 16px #00000008)'
  let active, bounds, flying=false, curve, radius
  const px=n=>n+'px'
  function rect(card) {
    const r=card.getBoundingClientRect()
    const offset=card.ownerDocument===document?{top:0,left:0}:frame.getBoundingClientRect()
    return {left:r.left+offset.left,top:r.top+offset.top,width:r.width,height:r.height}
  }
  function paint(){
    if(flying || !active) return
    const {card,surface,chat}=active
    const r=rect(card)
    if(!r.width || !r.height || !surface.isConnected) return
    const parent=surface.getBoundingClientRect()
    const style=getComputedStyle(card)
    if (!radius || !chat) {
      radius=style.borderRadius
      curve=style.getPropertyValue('corner-shape')||'round'
    }
    // Track real resizes but never substitute the iframe's rounded left edge.
    if(!bounds || bounds.viewport!==window.innerWidth || Math.abs(bounds.hostWidth-parent.width)>20 ||
       Math.abs(bounds.hostLeft-parent.left)>20 || (!chat && Math.abs(r.width-bounds.width)>20))
      bounds={viewport:window.innerWidth,left:r.left,width:r.width,hostLeft:parent.left,hostWidth:parent.width}
    node.style.setProperty('corner-shape',curve,'important')
    node.style.setProperty('border-radius',radius,'important')
    Object.assign(node.style,{position:'absolute',zIndex:'auto',left:px(bounds.left-parent.left),
      top:px(r.top-parent.top),width:px(bounds.width),height:px(r.height)})
    if(node.parentNode!==surface) surface.prepend(node)
    card.setAttribute('data-dc-unpainted','')
  }
  function attach(surface,card,chat){
    let stopped=false,raf,resize
    const connect=()=>{
      if(stopped) return
      const target=chat?frame.contentDocument?.querySelector('[data-dc-input]'):card
      if (!target) {if(chat) raf=requestAnimationFrame(connect);return}
      active={surface,card:target,chat}
      // Measure the incoming editor with its final border, before the flight ends.
      if(flying) target.setAttribute('data-dc-unpainted','')
      resize=new ResizeObserver(paint)
      resize.observe(target)
      resize.observe(surface)
      target.ownerDocument.addEventListener('scroll',paint,true)
      paint()
    }
    connect()
    return ()=>{
      stopped=true
      cancelAnimationFrame(raf)
      resize?.disconnect()
      if(active?.surface===surface && active.chat===chat) {
        active.card.ownerDocument.removeEventListener('scroll',paint,true)
        active.card.removeAttribute('data-dc-unpainted')
        active=undefined
        if(!flying) node.remove()
      }
    }
  }
  function lift(card){
    paint()
    const r=node.isConnected?node.getBoundingClientRect():rect(card)
    flying=true
    node.dataset.dcShell=''
    Object.assign(node.style,{position:'fixed',left:px(r.left),top:px(r.top),
      width:px(r.width),height:px(r.height),zIndex:'2147483646'})
    document.body.append(node)
    return {top:px(r.top),height:px(r.height)}
  }
  function finish(){
    if(!flying) return
    flying=false
    for (const a of node.getAnimations()) a.cancel()
    delete node.dataset.dcShell
    if(active) paint()
    if(node.parentNode===document.body) node.remove()
  }
  return {node,attach,lift,finish,rect,paint}
}
