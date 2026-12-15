import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {existsSync} from 'node:fs'
import {lstat,readFile,writeFile} from 'node:fs/promises'
import {join,resolve,sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {withScratch} from './attachment-pool.mjs'

const exec=promisify(execFile)
const worker=fileURLToPath(new URL('./office.ps1',import.meta.url))
export const office=process.platform==='win32'
async function shell(){
  const trusted=resolve(process.env.ProgramFiles).toLowerCase()+sep
  const win=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
  const find=dirs=>dirs.map(dir=>join(dir,'pwsh.exe')).find(p=>p.toLowerCase().startsWith(trusted)&&existsSync(p))
  // Desktop processes may not inherit a terminal's PowerShell 7 path.
  const installed=find([join(trusted,'PowerShell','7'),...(process.env.PATH||'').split(';')])
  if(installed)return installed
  const {stdout}=await exec(win,['-NoProfile','-NonInteractive','-Command',
    '(Get-AppxPackage -Name OpenAI.CodexPrimaryRuntime*).InstallLocation'],
    {windowsHide:true,timeout:8000,cwd:join(process.env.SystemRoot,'System32')}).catch(()=>({stdout:''}))
  return find(stdout.trim().split(/\r?\n/).map(root=>join(root,'dependencies','native','powershell')))??win
}
// Convert only known worker diagnostics; never forward stderr or the caller's values.
export function officeReason(error){
  const raw=String(error?.stderr??'').replace(/\x1b\[[0-9;]*m/g,'')
  const pos=raw.match(/\b(PROTECTED|MISSING)_PARAGRAPH:(P\d{1,6})\b/)
  if(pos)return pos[1]==='PROTECTED'?pos[2]+' 包含图形、签名或域，属于只读段落。移除该位置后重新提交其余修改。':pos[2]+' 不存在。请按读取结果中的 P 编号修改。'
  const known=new Map([
    ['Bad position','坐标有误：Word 只用 P 编号，Excel 需工作表名和单元格地址。'],
    ['Invalid edit set','edits 必须有 1–256 项且不超过 128 KiB。'],
    ['Repeated edit','同一位置重复填写，请合并为一次修改。'],
    ['Invalid value','内容应为单行文本，不能含控制字符或超过 32767 字。'],
    ['Invalid edit','每项需要 target 和 value；仅 Excel 另传 sheet。'],
    ['Formula cell','目标是公式单元格。'],['Use merged anchor','合并区域请填写左上角。'],
    ['Unknown sheet','工作表名不匹配。'],['Unsupported archive','文档包含不支持的嵌入对象或超过解包限制。'],
    ['Read required','编辑前需要先读取文件结构。'],['Not authorized','本轮未授权写入新副本。'],
    ['Invalid result','未生成有效的结果文件。'],['Invalid document','结果文件格式无效。']])
  for(const [key,text] of known)if(error?.message===key||raw.includes(key))return text
  if(error?.killed)return '文档处理超时。'
  if(['EPERM','EACCES','ENOENT','ENOSPC'].includes(error?.code))return '文件处理失败：'+error.code+'。'
  return '文档处理失败，请检查格式、保护设置或本机 Office 环境。'
}
function validate(ext,edits){
  if(!Array.isArray(edits)||!edits.length||edits.length>256||Buffer.byteLength(JSON.stringify(edits))>131072)throw Error('Invalid edit set')
  const seen=new Set()
  for(const e of edits){
    if(!e||typeof e.target!=='string'||Object.keys(e).some(k=>!['sheet','target','value'].includes(k)))throw Error('Invalid edit')
    const sheet=ext==='xlsx'
    if(!sheet){
      if(e.sheet===''||e.sheet===null)delete e.sheet
      if(Number.isFinite(e.value))e.value=String(e.value)
      e.target=e.target.trim().toUpperCase()
    }
    if(sheet?(!/^[A-Z]{1,3}[1-9]\d{0,6}$/.test(e.target)||typeof e.sheet!=='string'||!e.sheet||e.sheet.length>31)
      :(!/^P(?:0|[1-9]\d{0,5})$/.test(e.target)||e.sheet!==undefined))throw Error('Bad position')
    const key=JSON.stringify([e.sheet,e.target])
    if(seen.has(key))throw Error('Repeated edit')
    seen.add(key)
    if(sheet&&Number.isFinite(e.value))continue
    if(typeof e.value!=='string'||e.value.length>32767||/[\x00-\x1f]/.test(e.value))throw Error('Invalid value')
  }
}
export async function documentJob(ctx,workspace,signal,action,ext,doc,edits){
  if(!office)throw Error('Windows required')
  if(action==='edit_office'){edits=structuredClone(edits);validate(ext,edits)}
  if(action==='convert_pdf'&&ext==='doc'&&!Buffer.from(doc.data,'base64').subarray(0,8).equals(Buffer.from('d0cf11e0a1b11ae1','hex')))throw Error('Expected binary DOC')
  const format=action==='convert_pdf'?'pdf':action==='inspect'?'txt':ext
  return withScratch(ctx,workspace,async dir=>{
    signal.throwIfAborted()
    const request={action,ext,format,edits}
    const input=join(dir,'input.'+ext)
    if(action==='chart')request.chart=doc
    else if(action==='create'){
      if(/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(doc.content))throw Error('Invalid text')
      request.content=doc.content
    }else await writeFile(input,Buffer.from(doc.data,'base64'),{flag:'wx'})
    await writeFile(join(dir,'request.json'),JSON.stringify(request),{flag:'wx'})
    // Let Word close its private instance in finally even if a turn is cancelled.
    await exec(await shell(),['-NoProfile','-NonInteractive','-File',worker,dir],
      {cwd:join(process.env.SystemRoot,'System32'),windowsHide:true,timeout:60000,maxBuffer:65536})
    signal.throwIfAborted()
    const out=action==='edit_office'?input:join(dir,'result.'+format)
    const st=await lstat(out)
    if(!st.isFile()||st.nlink!==1||!st.size||st.size>(action==='inspect'?131072:20971520))throw Error('Invalid result')
    const data=await readFile(out)
    if(format!=='txt'&&!data.subarray(0,5).toString('latin1').startsWith(format==='png'?'\x89PNG':format==='pdf'?'%PDF-':'PK\x03\x04'))throw Error('Invalid document')
    return data
  })
}
