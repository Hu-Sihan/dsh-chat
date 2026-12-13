const LIMIT=128*1024
const encoder=new TextEncoder()
export const textBytes=(text?:string)=>text?encoder.encode(text).length:0
const check=(text:string)=>{
  if(textBytes(text)>LIMIT) throw Error('文件提取的文字超过 128 KB，请拆分后再发送。')
  return text
}

// Read only text-bearing XML entries. Do not load macros or linked resources.
async function office(data:Uint8Array,ext:string) {
  const {unzipSync}=await import('fflate')
  const wanted=ext==='docx'?/^word\/document\.xml$/:
    ext==='pptx'?/^ppt\/slides\/slide\d+\.xml$/:/^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/
  let total=0,count=0
  const entries=unzipSync(data,{filter:item=>{
    if(!wanted.test(item.name)) return false
    if((total+=item.originalSize)>8*1024*1024 || ++count>300) throw Error('文档过大，请拆分。')
    return true
  }})
  const xml=(key:string)=>{
    const doc=new DOMParser().parseFromString(new TextDecoder().decode(entries[key]),'application/xml')
    if(doc.querySelector('parsererror') || doc.doctype) throw Error('无效的文档。')
    return doc
  }
  const nodes=(root:Document|Element,name:string)=>Array.from(root.getElementsByTagNameNS('*',name))
  const join=(e:Element)=>nodes(e,'t').map(t=>t.textContent).join('')
  const shared='xl/sharedStrings.xml'
  const strings=entries[shared]?nodes(xml(shared),'si').map(join):[]
  const lines:string[]=[]
  let bytes=0
  const push=(line:string)=>{
    if((bytes+=textBytes(line)+1)>LIMIT) throw Error('文档文字超过 128 KB，请拆分。')
    lines.push(line)
  }
  for(const key of Object.keys(entries).sort((a,b)=>a.localeCompare(b,'en',{numeric:true}))){
    if(key===shared) continue
    const doc=xml(key)
    if(ext!=='xlsx') {
      for(const p of nodes(doc,'p')) push(join(p))
    } else {
      push(key.split('/').pop()!.slice(0,-4))
      for(const row of nodes(doc,'row')) {
        const cells=[]
        let size=0
        for(const c of nodes(row,'c')){
          const value=nodes(c,'v')[0]?.textContent??join(c)
          const content=c.getAttribute('t')==='s'?strings[Number(value)]??'':value
          if((size+=content.length+1)>LIMIT)throw Error('表格过大，请拆分。')
          cells.push(content)
        }
        push(cells.join('\t'))
      }
    }
  }
  return lines.join('\n')
}

async function pdf(data:Uint8Array) {
  // Both modules are bundled locally. No remote worker, network, scripting or OCR.
  const {getDocument}=await import('pdfjs-dist/build/pdf.mjs')
  const {WorkerMessageHandler}=await import('pdfjs-dist/build/pdf.worker.mjs')
  Object.assign(globalThis,{pdfjsWorker:{WorkerMessageHandler}})
  const task=getDocument({data,isEvalSupported:false,useWorkerFetch:false,useWasm:false,
    disableFontFace:true,stopAtErrors:true})
  try{
    const doc=await task.promise
    if(doc.numPages>150) throw Error('PDF 超过 150 页，请拆分。')
    let text=''
    for(let i=1;i<=doc.numPages;i++) {
      const page=await doc.getPage(i)
      const {items}=await page.getTextContent()
      text=check(text+items.map(item=>'str' in item?item.str+(item.hasEOL?'\n':' '):'').join('')+'\n')
      page.cleanup()
    }
    return text.trim()
  }finally{await task.destroy()}
}

export async function documentText(file:File,en:boolean){
  const ext=file.name.split('.').pop()?.toLowerCase()??''
  const data=new Uint8Array(await file.arrayBuffer())
  let content=''
  try{
    if(ext==='pdf'||file.type==='application/pdf') content=await pdf(data)
    else if(['docx','pptx','xlsx'].includes(ext)) content=await office(data,ext)
    else {
      if(data.length>LIMIT)throw Error()
      content=new TextDecoder('utf-8',{fatal:true}).decode(data)
    }
    if(content.includes('\0') || !content.trim())throw Error()
  }catch{
    throw Error(en?'No readable text. Use UTF-8, PDF, DOCX, PPTX or XLSX.':
      '无法提取文字。请选择非加密的文字版 PDF、DOCX、PPTX、XLSX 或 UTF-8 文本，文字不超过 128 KB。')
  }
  return check(content)
}
