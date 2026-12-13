
export function installSettings(ctx,host){
 const h=window.__fixtureReact.react.createElement
 const register=ctx.slots.register
 ctx.slots.register=(slot,View)=>{
   if(slot.name==='settings.section')host.panel={slot,View}
   return register(slot,View)
 }
 ctx.get('remote.dshChatDemo').settings=async request=>({ok:true,value:await window.preferences(request)})
 host.showSettings=()=>{
   const node=document.createElement('div')
   node.id='settings-test'
   node.style.cssText='background:#2b2b2d;color:#f5f5f5;position:fixed;inset:30px auto auto 100px;width:780px;border-radius:18px;z-index:55;padding:20px;display:grid;grid-template-columns:164px 1fr;gap:24px;max-height:90vh;overflow:auto'
   document.body.append(node)
   const root=window.__fixtureReact['react-dom/client'].createRoot(node)
   const {slot,View}=host.panel
   root.render(h(window.__fixtureReact.react.Fragment,null,h('div',null,h('h3',{style:{marginTop:0}},'设置'),
     h('div',{style:{background:'#43444a',padding:'9px 14px',borderRadius:9}},slot.label())),h(View)))
 }
}
