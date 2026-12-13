// Load only the installed Work trigger and reference renderer modules.
// The desktop process is not started. File/session RPCs below are local fixtures.
import {openSync,closeSync,readSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
export async function installMenu(page){
 const fd=openSync(process.env.DSH_ASAR||join(homedir(),'AppData/Local/Programs/DSH NEXT/resources/app.asar'),'r')
 const read=(n,pos)=>{const b=Buffer.alloc(n);readSync(fd,b,0,n,pos);return b}
 try{
   const header=read(16,0),start=header.readUInt32LE(4)+8
   const pkgs=JSON.parse(read(header.readUInt32LE(12),16)).files.node_modules.files['@deepseek-ai'].files
   await page.evaluate(()=>{
     const React=window.__fixtureReact.react
     window.workModules={}
     const require=id=>window.__fixtureReact[id]??({
       '@deepseek-ai/cordis':{Service:class{constructor(ctx){this.ctx=ctx}}},
       '@deepseek-ai/dsh-client-store':{createSnapshotStore(v){
         const subs=new Set()
         return {getSnapshot:()=>v,set(value){v=value;for(const f of subs)f()},subscribe(f){subs.add(f);return ()=>subs.delete(f)}}
       }},
       '@deepseek-ai/dsh-client-ui-primitives':{
         MenuSurface:React.forwardRef((p,ref)=>React.createElement('div',{...p,ref})),
         IconChevronRightOutlineRegular:()=>'>',ReferenceIconRegular:()=>null,
         useAnchoredMaxHeight:()=>300,relativeTime:()=>({unit:'now',n:0})
       }
     })[id]
     const prev=window.__ModuleLoader__
     window.__ModuleLoader__={load:({id,factory})=>{workModules[id.split('ui-').pop()]=factory(require)}}
     window.restoreLoader=()=>{window.__ModuleLoader__=prev}
   })
   for(const name of ['input-trigger','reference']){
     const file=pkgs['dsh-client-ui-'+name].files.lib.files['client.js']
     await page.addScriptTag({content:read(file.size,start+Number(file.offset)).toString('utf8')})
   }
   await page.evaluate(()=>restoreLoader())
 }finally{closeSync(fd)}
}

// Installed by the existing Work shell fixture before applying dsh-chat.
export function workHost(ctx,data,sessions,workspace){
 const dictionaries={},entries=[]
 ctx.locale={register(ns,langs){dictionaries[ns]=langs.zh},bind(ns){return key=>dictionaries[ns]?.[key]??key}}
 ctx.uiConversation={userText:{register(){}}}
 ctx.on=()=>{}
 ctx.plugin=Service=>ctx.inputTriggers=new Service(ctx)
 const session={sessionId:'b1',getSnapshot:()=>({openState:'open'})}
 const binding={sessionId:'b1',session,ctx:{effect(){},bail(){throw Error('Work input must not be written')}}}
 workspace.mainReference={sessionId:'b1'}
 sessions.list.getSnapshot().byId.pin.origin='subagent'
 sessions.sessionOf=()=>session
 sessions.binding=id=>id==='b1'?binding:undefined
 sessions.using=(id,opts,fn)=>fn({binding})
 data.calls=[]
 ctx.remote.$host={home:'F:/home'}
 ctx.remote.fileReferences={list:async(id,q,signal)=>{
   data.calls.push([id,q])
   if(q==='late')await new Promise(resolve=>{data.releaseSearch=resolve})
   if(signal.aborted)data.aborted=true
   const values=[{kind:'directory',path:'docs'},{kind:'file',path:'docs/read me.md'},{kind:'file',path:'late.md'}]
   return {ok:true,value:values.filter(item=>item.path.startsWith(q))}
 }}
 ctx.remote.sessionReferenceResolver={candidates:async(id,q)=>({ok:true,value:q?[]:[
   {sessionId:'prev',mention:'@[开发日志](dsh-session:InByZXYi)',label:'开发日志',sameWorkspace:true}
 ]})}
 const get=ctx.get
 ctx.get=name=>name==='inputTriggers'?ctx.inputTriggers:name==='locale'?ctx.locale:get(name)
 const register=ctx.slots.register,original=ctx.slots.entriesOfSlot
 ctx.slots.register=(options,component)=>{
   if(options.name!=='conversation.input.overlay')return register(options,component)
   entries.push({options,component,locale:options.locale})
   return ()=>{}
 }
 ctx.slots.entriesOfSlot=name=>name==='conversation.input.overlay'?entries:original(name)
 window.workModules['input-trigger'].apply(ctx)
 window.workModules.reference.apply(ctx)
 data.live=ctx.inputTriggers.sessionOf(binding.ctx)
 data.detachWork=()=>{
   let held=false
   sessions.binding=id=>held&&id==='b1'?binding:undefined
   sessions.retain=(id,options)=>{
     data.retained=[id,options.source]
     held=true
     return {ready:Promise.resolve(),release(){held=false;data.released=true}}
   }
 }
 data.unregister=ctx.inputTriggers.registerSource({
   trigger:'@',name:'tasks',order:5,async candidates(session,{query,quoted,drilled}){
     return !quoted&&!drilled&&'issue'.startsWith(query)?[{name:'issue',label:'问题七',section:'工单',value:'7'}]:[]
   },
   onPick({candidate,session,action}){data.picked=[candidate.value,session.sessionId,action]
     return {insert:{source:'tasks',appearance:'file',label:'问题七',ref:'issue:7',clipboardText:'issue:7'}}}
 })
}
