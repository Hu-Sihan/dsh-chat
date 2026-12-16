// Run the installed DSH trajectory and statistics definitions on real
// persisted Session events, without launching a renderer or a provider.
import {createRequire} from 'node:module'
import {readFileSync,openSync,readSync,closeSync} from 'node:fs'
import {join} from 'node:path'
import {homedir} from 'node:os'
import {transformSync} from 'esbuild'

export function project(events,llm){
 const dir=process.env.DSH_ASAR||join(homedir(),'AppData/Local/Programs/DSH NEXT/resources/app.asar')
 const fd=openSync(dir,'r')
 const read=(count,at)=>{const b=Buffer.alloc(count);readSync(fd,b,0,count,at);return b}
 let buildTurns,builder
 const defs=[]
 try{
  const header=read(16,0),start=header.readUInt32LE(4)+8
  const pkgs=JSON.parse(read(header.readUInt32LE(12),16)).files.node_modules.files['@deepseek-ai'].files
  function source(mod,name){
   if(name==='@deepseek-ai/dsh-util-values')return createRequire(join(process.env.DSH_TEST_ROOT,'package.json'))(name)
   if(name==='@deepseek-ai/dsh-llm/assistant-stream')return llm
   const file=pkgs[mod].files.src.files.client.files[name.replace(/^\.\//,'')]
   if(!file)throw Error('Missing DSH view dependency '+name)
   const src=read(file.size,start+Number(file.offset)).toString('utf8')
   const module={exports:{}}
   const code=transformSync(src,{loader:'ts',format:'cjs',target:'node24'}).code
   Function('module','require',code)(module,s=>source(mod,s))
   return module.exports
  }
  const ctx={uiConversation:{events:{register(definition){defs.push(definition)}}}}
  source('dsh-client-ui-trajectory','trajectory-assistant-definition.ts').registerTrajectoryAssistantDefinition(ctx)
  source('dsh-client-ui-trajectory','trajectory-tool-definition.ts').registerTrajectoryToolDefinition(ctx)
  source('dsh-client-ui-trajectory','trajectory-message-definitions.ts').registerTrajectoryMessageDefinitions(ctx)
  builder=source('dsh-client-ui-trajectory','trajectory-snapshot-builder.ts').trajectoryViewDefinition.create()
  buildTurns=source('dsh-experimental-client-ui-stats','stats-aggregate.ts').buildTurns
  source('dsh-experimental-client-ui-stats','stats-definition.ts').registerStatsDefinitions(ctx)
 }finally{closeSync(fd)}
 const result={}
 const code=readFileSync(new URL('../client/native-messages.js',import.meta.url),'utf8')
 Function('ctx',code+';registerChatSkillStats(ctx)')({uiConversation:{events:{register:d=>defs.push(d)}}})
 const inner=[],nodes=[]
 for(const def of defs){
  const key=def.kind==='trajectory-tool-call'?'tools':def.kind==='trajectory-input-message'?'inputs':def.target
  if(def.kind!=='dsh-chat-skill-load'&&!['tools','inputs'].includes(key)&&!def.match({type:'step/start',data:{turn:1,step:1}}))continue
  const groups=new Map()
  for(const event of events){
   const m=def.match(event)
   if(!m)continue
   const match={...m,event,location:{kind:'unresolved'}}
   if(m.role==='start'){
    const c={key:def.kind+m.id,kind:def.kind,id:m.id,start:match,matches:[match]}
    c.state=def.start(c,match,{previous:()=>undefined})
    groups.set(m.id,c)
   }else{
    const c=groups.get(m.id)
    if(c){c.matches.push(match);c.state=def.update(c,match)}
   }
  }
  if(def.target==='trajectory')nodes.push(...Array.from(groups.values(),c=>def.buildViewNode(c)).filter(Boolean))
  if(def.kind==='dsh-chat-skill-load')inner.push(...Array.from(groups.values(),c=>def.buildViewNode(c)))
  else result[key]=Array.from(groups.values(),c=>def.buildViewNode(c)?.data)
 }
 result.turns=buildTurns([...result.stats.map(data=>({data})),...inner])
 result.timeline=builder.replace({nodes})
 return result
}
