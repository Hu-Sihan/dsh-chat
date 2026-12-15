import {createHash,randomUUID} from 'node:crypto'
import {readFileSync,lstatSync} from 'node:fs'
import {mkdir,realpath,lstat,writeFile,rename,unlink,mkdtemp,rmdir} from 'node:fs/promises'
import {homedir} from 'node:os'
import {isAbsolute,join,normalize,resolve} from 'node:path'
import {lookup,builtinIds} from './skills.mjs'

const invalid=message=>{throw new RangeError(message)}
function directory(value){
  if(typeof value!=='string'||value.length>4096||/[\0-\x1f]/.test(value))invalid('目录格式无效')
  const path=value.trim()
  if(!path)return ''
  if(!isAbsolute(path)||(process.platform==='win32'&&!/^[a-z]:[\\/]/i.test(path)))invalid('请输入本机绝对路径')
  return normalize(path)
}
async function ensure(path){
  await mkdir(path,{recursive:true,mode:0o700})
  const info=await lstat(path)
  if(!info.isDirectory()||info.isSymbolicLink())invalid('请选择真实目录，而非文件或链接')
  return realpath(path)
}
function skill(id,value){
  if(typeof id!=='string'||!/^[a-z][a-z0-9-]{0,63}$/.test(id)||id==='off')invalid('标识须以小写字母开头，只含小写字母、数字或短横线，不可用 off')
  if(lookup(id))invalid('内置 Skill 不能修改或移除')
  if(typeof value!=='string'||!value.trim()||value.length>8192||value.includes('\0'))invalid('Skill 内容须为 1–8192 个字符')
  const text=value.trim()
  return Object.freeze({text,version:1,hash:createHash('sha256').update(text).digest('hex')})
}

// A private, host-owned manifest: never enumerate workspace skills or execute imported code.
export function chatSettings(ctx,home=process.env.DSH_HOME?.trim()||join(homedir(),'.dsh')){
  const base=resolve(home,'dsh-chat')
  const file=join(base,'settings.json')
  let custom=new Map(),path='',loaded=false,queue=Promise.resolve()
  function load(){
    if(loaded)return
    try{
      const st=lstatSync(file)
      if(!st.isFile()||st.nlink!==1||st.size>4*1024*1024)throw Error('Invalid manifest')
      const data=JSON.parse(readFileSync(file,'utf8'))
      if(data.version!==1||!Array.isArray(data.skills)||data.skills.length>64)throw Error('Invalid settings')
      const entries=new Map()
      for(const item of data.skills){
        // A new bundled id must not make an older custom profile unreadable.
        let id=item.id
        if(typeof id==='string'&&id.startsWith('chat-')&&lookup(id)){
          id='user-'+id
          while(data.skills.some(row=>row.id===id)||entries.has(id))id+='-'
        }
        if(entries.has(id))throw Error('Duplicate skill')
        entries.set(id,skill(id,item.text))
      }
      path=directory(data.path)
      custom=entries
    }catch(e){if(e.code!=='ENOENT')throw e}
    loaded=true
  }
  function find(id){
    if(lookup(id))return lookup(id)
    load()
    return custom.get(id)
  }
  async function defaultDirectory(){
    const registry=ctx.get?.('workspaceRegistry')
    // The registry returns the original default, not the active workspace.
    // Never let a read-only settings visit create a workspace.
    const absent=Error('No registered default')
    try{
      const workspace=await registry?.initializeDefault?.(async()=>{throw absent})
      return workspace?.path&&isAbsolute(workspace.path)?join(workspace.path,'.dsh','chat'):''
    }catch(e){if(e===absent)return '';throw e}
  }
  async function temporary(){
    load()
    const location=path||await defaultDirectory()
    if(!location)invalid('未找到 DSH 默认工作区，请在 Chat 设置中指定临时目录')
    return ensure(location)
  }
  async function change(q){
    load()
    const entries=new Map(custom)
    let next=path
    switch(q?.op){
      case 'read':break
      case 'directory':{
        next=directory(q.path)
        if(next){
          const dir=await ensure(next)
          const probe=await mkdtemp(join(dir,'.dsh-check-'))
          await rmdir(probe)
        }
        break
      }
      case 'add':{
        const item=skill(q.id,q.text)
        if(entries.has(q.id))invalid('该 Skill 标识已存在')
        if(entries.size>=64)invalid('最多添加 64 个自定义 Skill')
        entries.set(q.id,item)
        break
      }
      case 'remove':
        if(lookup(q.id))invalid('内置 Skill 不能移除')
        if(!entries.delete(q.id))invalid('该 Skill 不存在')
        break
      default:invalid('未知的设置操作')
    }
    const items=Array.from(entries,([id,{text}])=>({id,text}))
    if(q.op!=='read'){
      await ensure(base)
      const temp=join(base,randomUUID()+'.tmp')
      try{
        await writeFile(temp,JSON.stringify({version:1,path:next,skills:items}),{flag:'wx',mode:0o600})
        await rename(temp,file)
      }finally{await unlink(temp).catch(()=>{})}
      custom=entries
      path=next
    }
    const defaultPath=await defaultDirectory().catch(()=>'')
    return {path,defaultPath,effective:path||defaultPath,skills:[
      ...builtinIds.map(id=>({id,text:lookup(id).text,builtin:true})),
      ...items.map(item=>({...item,builtin:false})),
    ]}
  }
  function request(q){
    queue=queue.then(()=>change(q)).catch(e=>({error:e instanceof RangeError?e.message:
      '无法读写 Chat 设置，请检查配置文件、目录和访问权限'}))
    return queue
  }
  return {request,find,temporary}
}
