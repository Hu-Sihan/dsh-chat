// Minimal native ConversationContent shell. Session persistence is tested separately with DSH JSONL.
export function nativeShell(ctx,host,sessions,workspace){
 const React=window.__fixtureReact.react,h=React.createElement
 const listeners=new Set(),id='b1'
 let list=sessions.list.getSnapshot()
 function update(changes){
   list={...list,byId:{...list.byId,b1:{...list.byId.b1,...changes}}}
   listeners.forEach(f=>f())
 }
 sessions.list={subscribe(fn){listeners.add(fn);return ()=>listeners.delete(fn)},getSnapshot:()=>list}
 update({blank:true,projectionValues:{agentPreset:'standard'}})
 const session={sessionId:id,loadOlder:()=>host.older?.(),getSnapshot:()=>list.byId.b1,subscribe:sessions.list.subscribe,
   cancel:async()=>{update({running:false});return {ok:true}}}
 let entries=[],revision=0
 const inspectors=['stats','trajectory'].map(id=>({options:{id},component:props=>{
   const turns=id==='stats'?props.useStats(s=>s.turns):props.useTrajectory(s=>s.requests)
   if(props.t)return h('span',{'data-ordinal':id},turns.map(row=>props.t('turn.label',{turn:row.turn})).join(','))
   return h('span',{'data-branch-test':id},turns.map(t=>t.turn).join(',')+':'+String(props.useProjection('sessionStats')))
 }}))
 const activity={options:{id:'activity'},component:React.memo(function ActivityPill(props){
   const stats=props.useProjection('sessionStats')
   if(!stats.steps)return null
   return h('span',{'data-active-count':''},props.t('stats.counts',{turns:stats.turns,steps:stats.steps}))
 })}
 ctx.slots.subscribe=()=>()=>{}
 const original=ctx.slots.entriesOfSlot
 const headerStore={create(){throw Error('must reuse the live header store')}}
 ctx.slots.entriesOfSlot=name=>name==='conversation.composer.dock'?[activity]:name==='conversation.view'?inspectors:name==='conversation.session.header'?[{store:headerStore}]:original(name)
 const register=ctx.slots.register
 ctx.slots.register=(opts,View)=>{
   const remove=register(opts,View)
   if(opts.name==='conversation.session.header.actions'){
     if(opts.store!==headerStore)throw Error('wrong store')
     host.Signal=View
   }
   if(opts.name!=='conversation.view')return remove
   host.tree=View;host.injectTree=opts.inject
   queueMicrotask(()=>update({tree:true}))
   return ()=>{host.tree=null;remove()}
 }
 const all=()=>entries.map(e=>e.event)
 const cursor=tip=>({type:'plugin:dsh-chat/path',ignorable:true,data:{v:1,tip}})
 const bridge=ctx.get('remote.dshChatDemo')
 host.branchCalls=[]
 bridge.branch=async q=>{
   host.branchCalls.push(q)
   if(q.op==='select')host.publish([...all(),cursor(q.target)])
   if(q.op==='edit')host.edit=q
   if(q.op==='cancel')host.edit=null
   return {ok:true,value:q.op==='edit'?'intent':true}
 }
 host.settle=text=>{
   const turn=host.native.length
   host.publish([...all().filter(e=>e.type!=='assistant/live-chunk'),
     {type:'assistant/message',data:{turn,step:1,message:{id:'r'+turn,content:[{type:'text',text}]}}}])
   update({running:false})
 }

 const feed=new Set()
 const eventSource={
   subscribe(fn){feed.add(fn);return ()=>feed.delete(fn)},
   getSnapshot(){return {entries,revision,hasMore:false}}
 }
 host.publish=events=>{
   revision++
   entries=events.map((event,i)=>({type:event.type==='assistant/live-chunk'?'transient':'event',event:{seq:i+1,time:Date.now()-1500+i*100,surfaceOp:'append',...event}}))
   feed.forEach(fn=>fn())
 }
 const binding={ctx:{},session,eventSource}
 sessions.binding=k=>k===id?binding:undefined
 sessions.retain=()=>({binding,release(){}})
 workspace.mainReference={sessionId:id}
 host.update=update
 host.native=[]
 const pool=ctx.get('remote.dshChatDemo').pool
 ctx.get('remote.dshChatDemo').pool=async q=>{
   if(host.oldSearch&&q.op==='search')return {ok:false,error:{message:'DSH_POOL:CONTENT'}}
   if(host.oldSearch===48&&q.op==='grant'&&!q.locations.length)return {ok:false,error:{message:'DSH_POOL:SELECTION'}}
   if(q.op==='grant'||q.op==='search'){host.granted=q;return {ok:true,value:'test-token'}}
   if(q.op==='wait')return {ok:true,value:null}
   return pool(q)
 }
 ctx.remote.agentPresets={select:async(k,value)=>{
   if(k!==id)throw Error('wrong id')
   host.restored=value
   update({projectionValues:{agentPreset:value}})
   return {ok:true,value}
 }}
 ctx.remote.session={selectModel:async m=>{host.selected=m;return {ok:true}}}
 // DSH authorizes each mounted namespace independently of the gateway.
 const required=new Set(window.plugin.inject)
 host.services=[]
 ctx.remote=new Proxy(ctx.remote,{get(target,key){
   if(key==='agentPresets'||key==='session'){
     const name='remote.'+key
     if(!required.has(name))throw Error('cannot get property "'+name+'" without inject')
     host.services.push(name)
   }
   return target[key]
 }})
 host.conversation.sendSession=async(target,text,attachments,mode,signal,accept)=>{
   if(target!==session||signal.aborted)throw Error('bad session')
   if(host.reject)return {kind:'error'}
   host.native.push([target.sessionId,text,attachments,mode,list.byId.b1.projectionValues.agentPreset])
   const turn=host.native.length
   host.question={type:'user/message',data:{id:'u'+turn,source:{kind:'user'},content:[{type:'text',text}]}}
   host.chunk=(type,index,text)=>({type:'assistant/live-chunk',data:{turn,step:1,attemptId:'a'+turn,chunk:{type,index,text}}})
   const past=all().filter(e=>e.type!=='assistant/live-chunk')
   if(host.edit){
     const i=past.findIndex(e=>e.type==='user/message'&&'u:'+e.data.id===host.edit.target)
     const prev=past.slice(0,i).findLast(e=>e.type==='assistant/message')
     past.push(cursor(prev?'a:'+prev.data.turn+':1':null))
     host.edit=null
   }
   host.publish([...past,host.question,host.chunk('reasoning-delta',0,'正在分析存储结构'),host.chunk('text-delta',1,'**分布式**存储')])
   update({blank:false,running:true})
   accept()
   return {kind:'success'}
 }
 function Boundary({children}){return children}
 function WorkBody(){
   return h('div',{'data-native-log':'','data-chat-flow':'',style:{flex:1,width:'75%'}},host.native.map(x=>x[1]).join(' / '))
 }
 host.nativeView=function Native(){
   const row=React.useSyncExternalStore(sessions.list.subscribe,sessions.list.getSnapshot).byId.b1
   const hero=row.blank
   const overlay=['轨迹','统计'].includes(row.view)
   return h('div',{'data-phase':hero?'hero':'active',style:{position:'relative',height:'100%'}},
     h('header',{'data-conversation-header-corner':''},
       host.Signal&&h(host.Signal,{sessionId:id,useStore:pick=>pick({view:({'会话':'chat','轨迹':'trajectory','统计':'stats','分支':'dsh-chat-branches'})[row.view]??null})}),...['会话','轨迹','统计',...(host.tree?['分支']:[])].map(name=>h('button',{key:name,onClick:()=>update({view:name})},name))),
     h('div',{'data-conversation-content':'','data-conversation-session':id,'data-content-phase':hero?'hero':'active',
       style:{position:'absolute',inset:'32px 0 0'}},h(host.frame,{hero},h(Boundary,null,
        h('div',{'data-conversation-scroll':'',style:{height:'100%',display:'flex',flexDirection:'column',alignItems:'center',justifyContent:hero?'center':'flex-start',position:'relative',overflowY:'auto',scrollbarGutter:overlay?'auto':'stable'}},
         !hero&&(row.view==='分支'&&host.tree?h('div',{style:{flex:1,width:'95%',overflow:'auto'}},
           h(host.tree,{...host.injectTree(id),openView:()=>update({view:'会话'})})):row.view&&row.view!=='会话'?h('div',{'data-inspect':'','data-conversation-composer-overlay':'',style:{flex:1,minHeight:0,width:'100%',overflow:'hidden',background:'#242424'}},row.view,host.probe&&h(inspectors[row.view==='统计'?0:1].component,host.probe)):h('div',{'data-slot':'conversation.session',style:{display:'contents'}},h(WorkBody))),
         h('div',{'data-composer-seat':'',style:{width:hero?'78%':'100%',flex:'none',...hero?{marginBottom:16}:{marginTop:'auto',display:'flex',flexDirection:'column',position:overlay?'absolute':'sticky',left:0,right:0,bottom:0,zIndex:9,willChange:'transform',background:'linear-gradient(transparent,#161619 36px)'}}},
           hero&&h('h2',{},'开始'),h('div',{'data-composer-card':'',style:{width:hero?'100%':'78%',marginInline:'auto',border:'1px solid gray',borderRadius:20,height:120,boxSizing:'border-box'}},
            h('textarea',{placeholder:'标准输入'}),h('button',{'aria-label':'发送',style:{width:34,height:34}},h('svg',{}))),
            !hero&&h('div',{'data-composer-dock':'',style:{textAlign:'center',height:26}},
              host.probe?.t&&h(activity.component,host.probe),h('button',{onClick:()=>host.meter=true},'上下文 17 · 输出 4'))))))))
 }
}
export async function runNative({page,editor,frame},reject=false,question='你好'){
 await page.getByRole('radio',{name:'Chat',exact:true}).click()
 await editor.waitFor()
 await page.waitForFunction(()=>!document.querySelector('[data-dc-motion]'))
 await editor.fill(question)
 await page.evaluate(reject=>{
   host.reject=reject
   const card=document.querySelector('iframe').contentDocument.querySelector('[data-dc-input]')
   host.card=card
   host.positions=[]
   function watch(){
     if(host.finish)return
     if(card.isConnected)host.positions.push(card.getBoundingClientRect().top+document.querySelector('iframe').getBoundingClientRect().top)
     requestAnimationFrame(watch)
   }
   watch()
 },reject)
 await frame.getByRole('button',{name:'发送',exact:true}).click()
 await page.waitForFunction(()=>host.native.length||host.requests.length||document.querySelector('iframe').contentDocument.querySelector('[data-dc-input] [role=status]')?.textContent)
 await page.waitForTimeout(560)
 return await page.evaluate(async()=>{
   host.finish=true
   const doc=document.querySelector('iframe').contentDocument
   const item=doc.querySelector('[data-dc-input]')
   const target=document.querySelector('[data-composer-card]').getBoundingClientRect()
   const box=item?.getBoundingClientRect()??{width:0}
   const a=host.positions[0],b=host.positions.at(-1)
   const outer=document.querySelector('iframe')
   const bounds=outer.getBoundingClientRect()
   const hit=document.elementFromPoint(bounds.left+box.left+box.width/2,bounds.top+box.bottom-22)
   const meter=document.querySelector('[data-composer-dock] button')
   const pos=meter?.getBoundingClientRect()
   const panel=outer.closest('[data-dc-dock]')
   const work=document.querySelector('[data-native-log]')
   const messages=document.querySelector('[data-dc-flow]')?.shadowRoot??doc
   const result={nativeBodies:document.querySelectorAll('[data-native-log]').length,
     workVisible:!!work&&getComputedStyle(work).opacity!=='0',
     chatBodies:messages.querySelectorAll('[data-dc-messages]').length,
     inFlow:!!panel?.closest('[data-conversation-scroll]')&&['relative','static'].includes(getComputedStyle(panel).position),
     edit:!!messages.querySelector('[data-dc-edit]'),stats:!!pos&&document.elementFromPoint(pos.left+12,pos.top+10)===meter,
     tree:!!host.tree,covered:document.querySelector('[data-native-log]')?.style.opacity==='0'||getComputedStyle(document.querySelector('[data-conversation-scroll]')).opacity==='0',
     visible:hit===outer,markdown:messages.querySelector('.ds-assistant-message-main-content strong')?.textContent??'',
     icons:document.querySelectorAll('[data-row-key="session:b1"] [data-dc-chat-icon]').length,
     native:host.native,demo:host.requests.length,rows:document.querySelectorAll('[data-row-key="session:b1"]').length,
     same:item===host.card,moved:b>a+60&&host.positions.some(y=>y>a+3&&y<b-3),aligned:Math.abs(target.width-box.width)<1,
     log:document.querySelector('[data-native-log]')?.textContent??'',db:(await indexedDB.databases()).map(d=>d.name),draft:item?.querySelector('textarea')?.value??null,
     services:host.services,notice:item?.querySelector('[role=status]')?.textContent??'',
     modelSession:host.selected?.sessionId??null}
   host.release?.()
   return result
 })
}

export async function geometry(page){
 const read=()=>page.evaluate(()=>{
   const el=name=>document.querySelector('[data-'+name+']')
   const scroll=el('conversation-scroll'),seat=el('composer-seat'),frame=document.querySelector('iframe')
   const card=frame.contentDocument.querySelector('[data-dc-input]').getBoundingClientRect()
   const box=frame.getBoundingClientRect(),foot=el('composer-dock').getBoundingClientRect()
   return {inSeat:seat.contains(frame),clear:Math.round(foot.top-box.top-card.bottom)>=0,
     fade:Math.round(box.top+card.top-seat.getBoundingClientRect().top)>=36&&getComputedStyle(seat).backgroundImage.includes('gradient'),
     bottom:Math.abs(foot.bottom-el('conversation-content').getBoundingClientRect().bottom)<2,
     fullTrack:scroll.scrollHeight>scroll.clientHeight+100&&Math.abs(scroll.getBoundingClientRect().bottom-foot.bottom)<2}
 })
 const result={short:await read()}
 await page.evaluate(()=>host.settle('长段落用于检验原生滚动范围。\n\n'.repeat(80)))
 await page.waitForTimeout(350)
 result.long=await read()
 for(const tab of ['统计','轨迹','会话']){
   await page.getByRole('button',{name:tab,exact:true}).click()
   await page.waitForTimeout(160)
   result[tab]=await read()
 }
 return result
}

export async function publishTurns(page,count=13,cut=0,first=1){
 await page.evaluate(({count,cut,first})=>{
   const events=[],outline=[]
   for(let n=1;n<=count;++n){
     const prompt='问题 '+n+'：如何设计分布式存储？'
     const answer='回答 '+n+'：通过数据分片和副本来分担负载。\n\n每个分片都保留多个副本，节点故障时可从其他副本恢复。'
     const seq=events.length+1
     outline.push({turn:n,seq,prompt,response:answer})
     events.push({seq,type:'turn/start',data:{turn:n}},
       {seq:seq+1,type:'user/message',data:{id:'q'+n,source:{kind:'user'},content:[{type:'text',text:prompt}]}},
       {seq:seq+2,type:'assistant/message',data:{turn:n,step:1,message:{id:'r'+n,content:[{type:'text',text:answer}]}}})
   }
   if(cut)events.push({type:'plugin:dsh-chat/path',ignorable:true,data:{v:1,tip:'a:'+cut+':1'}})
   let start=first
   const refresh=()=>{
     host.publish(events.slice((start-1)*3))
     host.update({running:false,hasMore:start>1,projectionValues:{agentPreset:'dsh-chat',turnOutline:outline}})
   }
   host.pages=0
   host.older=async()=>{host.pages++;start=Math.max(1,start-4);refresh()}
   refresh()
 },{count,cut,first})
 await page.waitForTimeout(300)
}

export async function railProbe(page){
 const marks=page.locator('[data-dc-turn-rail] button')
 const current=()=>page.locator('[data-dc-turn-rail] [aria-current=true]').getAttribute('data-turn')
 const single=await marks.count()
 await publishTurns(page)
 const count=await marks.count()
 if(!count)return {single,count}
 const last=await current()
 const fourth=marks.nth(3)
 await fourth.hover()
 const preview=await page.locator('[data-dc-turn-preview]').innerText()
 await fourth.click()
 await page.waitForTimeout(750)
 const jump=await current()
 const reached=await page.evaluate(()=>{
   const port=document.querySelector('[data-conversation-scroll]')
   const node=document.querySelector('[data-dc-flow]').shadowRoot.querySelectorAll('[data-dc-turn-id]')[3]
   return Math.abs(node.getBoundingClientRect().top-port.getBoundingClientRect().top-16)<2
 })
 await page.getByRole('button',{name:'轨迹',exact:true}).click()
 await page.waitForTimeout(120)
 const hidden=!(await fourth.isVisible())
 await page.getByRole('button',{name:'会话',exact:true}).click()
 await page.waitForTimeout(160)
 const restored=await current()
 await publishTurns(page,13,5)
 return {single,count,last,preview:preview.includes('问题 4：')&&preview.includes('回答 4：'),jump,reached,hidden,restored,branch:await marks.count()}
}
