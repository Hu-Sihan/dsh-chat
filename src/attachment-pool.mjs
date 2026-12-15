import {createHash,randomUUID} from 'node:crypto'
import {copyFile,mkdir,readFile,writeFile,rename,lstat,realpath,readdir,rm} from 'node:fs/promises'
import {join,isAbsolute,dirname,basename} from 'node:path'

const valid=id=>typeof id==='string' && /^[a-f0-9]{64}$/.test(id)
const digest=(name,bytes)=>createHash('sha256').update(name).update('\0').update(bytes).digest('hex')
const safe=name=>typeof name==='string' && name.length>0 && name.length<=255 && !/[\\/\x00-\x1f]/.test(name)
const max=20*1024*1024
async function child(root,id,create=false){
  const path=join(root,id)
  if(create) await mkdir(path,{mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e})
  const s=await lstat(path)
  if(!s.isDirectory()||s.isSymbolicLink())throw Error('Invalid pool directory')
  const actual=await realpath(path)
  // Windows preserves the spelling of existing directories (e.g. .DSH).
  // Keep the canonical parent and do not relax checks for digest entries.
  if(actual!==path && !(process.platform==='win32'&&['.dsh','attachments','v1','chat'].includes(id)&&
    dirname(actual)===root&&basename(actual).toLowerCase()===id))throw Error('Invalid pool directory')
  return actual
}
async function bytes(path,limit){
  const st=await lstat(path)
  if(!st.isFile()||st.nlink!==1||st.size>limit) throw Error('Invalid object')
  return readFile(path)
}
export async function withScratch(ctx,workspace,work){
  const path=ctx.get('workspaceRegistry')?.get(workspace)?.path
  if(!path||!isAbsolute(path))throw Error('Unknown workspace')
  const stage=await child(await child(await realpath(path),'.dsh',true),'chat',true)
  const dir=join(stage,'.job-'+randomUUID())
  await mkdir(dir,{mode:0o700})
  try{return await work(dir)}
  finally{await rm(dir,{recursive:true,force:true,maxRetries:6,retryDelay:120})}
}
// Only registry roots and opaque handles cross the RPC. Never open a user-supplied path.
export async function pool(ctx,q,temporary,signal){
  if(!q||typeof q.workspace!=='string'||!q.workspace) throw Error('Missing workspace')
  const path=ctx.get('workspaceRegistry')?.get(q.workspace)?.path
  if(!path||!isAbsolute(path)) throw Error('Unknown workspace')
  const put=q.op==='put'
  let root
  try{root=await realpath(path)}
  catch(e){if(e.code==='ENOENT')throw Error('Unknown workspace');throw e}
  let workspaceRoot
  try{
    workspaceRoot=await child(root,'.dsh',put)
    root=await child(await child(workspaceRoot,'attachments',put),'v1',put)
  }catch(e){if(q.op==='list'&&e.code==='ENOENT')return [];throw e}
  async function lookup(id,read=false){
    if(!valid(id))throw Error('Invalid id')
    const dir=await child(root,id)
    const {name,size}=JSON.parse(await bytes(join(dir,'index.json'),4096))
    if(!safe(name)||!Number.isSafeInteger(size)||size<0||size>max)throw Error('Invalid metadata')
    const ext=name.match(/\.[a-z0-9]{1,10}$/i)?.[0]??'.bin'
    const leaf='content'+ext
    const info={id,name,size,location:id+'/'+leaf}
    if(!read)return info
    const data=await bytes(join(dir,leaf),max)
    if(data.length!==size||digest(name,data)!==id)throw Error('Damaged attachment')
    return {...info,data:data.toString('base64')}
  }
  if(q.op==='list'){
    const hits=[]
    const term=String(q.query??'').trim().toLowerCase()
    for(const id of await readdir(root)){
      if(!valid(id))continue
      const file=await lookup(id).catch(()=>null)
      if(file&&file.name.toLowerCase().includes(term))hits.push(file)
    }
    return hits.sort((a,b)=>a.name.localeCompare(b.name))
  }
  if(q.op==='get'){
    // Accept only a canonical root-relative address minted by this pool.
    // Old requesters may still have a v1 digest in their in-memory index.
    if(q.location===undefined)return lookup(q.id,true)
    if(typeof q.location!=='string'||!/^[a-f0-9]{64}\/content\.[a-z0-9]{1,10}$/i.test(q.location))
      throw Error('Invalid address')
    const info=await lookup(q.location.split('/')[0])
    if(info.location!==q.location)throw Error('Address mismatch')
    return lookup(info.id,true)
  }
  if(!put||!safe(q.name)||typeof q.data!=='string'||q.data.length>27962028)throw Error('Invalid attachment')
  const data=Buffer.from(q.data,'base64')
  if(data.length>max||data.toString('base64')!==q.data)throw Error('Invalid content')
  const id=digest(q.name,data),dir=join(root,id)
  // Stage only Chat uploads in the chosen directory. Always commit to
  // the existing per-workspace content store, including across volumes.
  signal?.throwIfAborted()
  const staging=temporary?await temporary():q.chat===true?await child(workspaceRoot,'chat',true):root
  // Each operation owns its private directory. Never purge the parent:
  // another turn or an unrelated file may be present.
  const tmp=join(staging,'.new-'+randomUUID())
  await mkdir(tmp,{mode:0o700})
  let local
  try{
    const ext=q.name.match(/\.[a-z0-9]{1,10}$/i)?.[0]??'.bin'
    await writeFile(join(tmp,'content'+ext),data,{flag:'wx',mode:0o600})
    await writeFile(join(tmp,'index.json'),JSON.stringify({name:q.name,size:data.length}),{flag:'wx',mode:0o600})
    try{
      signal?.throwIfAborted()
      try{await rename(tmp,dir)}
      catch(e){
        if(e.code!=='EXDEV')throw e
        const fresh=join(root,'.new-'+randomUUID())
        await mkdir(fresh,{mode:0o700})
        local=fresh
        for(const leaf of ['content'+ext,'index.json'])await copyFile(join(tmp,leaf),join(local,leaf))
        signal?.throwIfAborted()
        await rename(local,dir)
      }
    }
    catch(error){
      // An identical concurrent commit is harmless, a conflicting object is not.
      if(!['EEXIST','ENOTEMPTY','EPERM','EACCES'].includes(error.code))throw error
      await lookup(id,true)
    }
    return await lookup(id)
  } finally {
    await Promise.all([tmp,local].filter(Boolean).map(p=>rm(p,{recursive:true,force:true,maxRetries:3,retryDelay:30})))
  }
}
