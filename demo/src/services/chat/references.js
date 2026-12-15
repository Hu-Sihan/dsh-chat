// The same codec is bundled into both the host document and the Demo iframe.
// Never turn arbitrary pasted Markdown into an executable command or file read.
export function referenceKit(){
  const escape=s=>String(s).replace(/[\r\n]/g,' ').replace(/[\\[\]]/g,'\\$&')
  // Decode legacy percent runs once. Delimiters (%2F, %23, %25, ...)
  // retain their URI meaning; never turn a literal %xx into an extra path.
  const readable=url=>url.replace(/(?:%[89a-f][0-9a-f])+|%20|%28|%29|%5b|%5d/gi,part=>{
    try{return decodeURIComponent(part)}catch{return part}
  })
  const uri=s=>readable(encodeURIComponent(s))
  const destination=url=>/[\s()]/.test(url)?'<'+url+'>':url
  const link=(name,url,title=name)=>'['+escape(name)+']('+destination(url)+' "'+String(title).replace(/[\r\n]/g,' ').replace(/["\\]/g,'\\$&')+'")'
  // Absolute desktop path before commit; after commit the URI is rooted
  // directly at .dsh/attachments/v1/. Never use a file name as a lookup key.
  function attachment(name,address){
    const path=address.replace(/\\/g,'/').replace(/^\.dsh\/attachments\/v1\//,'')
    const drive=/^[a-z]:\//i.test(path)
    const encoded=path.split('/').map(uri).join('/').replace(/^([a-z])%3A\//i,'$1:/')
    return link(name,'attach://'+(drive?'/':'')+encoded)
  }
  function stored(name,id){
    return attachment(name,id+'/content'+(name.match(/\.[a-z0-9]{1,10}$/i)?.[0]??'.bin'))
  }
  const session=(name,id)=>link(name,'session://'+uri(id))
  function convert(row){
    const {source,ref,appearance,label}=row
    if(source==='dsh-attachment')return row.clipboardText??ref
    if(source==='reference' && appearance==='session'){
      const id=ref.match(/\(dsh-session:([a-zA-Z0-9_-]+)\)$/)?.[1]
      if(id)try{
        const value=JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(id.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0))))
        if(typeof value==='string')return session(label,value)
      }catch{}
    }
    if(source==='reference' && ['file','folder'].includes(appearance)){
      const path=ref.replace(/^@/,'').replace(/^"(.*)"$/,'$1').replace(/\\/g,'/')
      const prefix=path.startsWith('/')?'':/^[a-z]:\//i.test(path)?'/':'workspace/'
      const dest=path.split('/').map(uri).join('/').replace(/^([a-z])%3A\//i,'$1:/')
      return link(label,'file://'+prefix+dest+(appearance==='folder'&&!path.endsWith('/')?'/':''))
    }
    if(source==='skill')return link(label,'skill://'+uri(ref.replace(/^\//,'')))
    return link(label,'plugin://'+uri(source)+'/'+uri(ref))
  }
  function parse(text,legacy=false){
    const ranges=[]
    const pattern=/\x60{3}[\s\S]*?(?:\x60{3}|$)|\x60[^\n\x60]*\x60|(?<!\S)@"\.dsh\/attachments\/v1\/[a-f0-9]{64}\/content\.[a-zA-Z0-9]{1,10}"|(?<![!\\])\[((?:\\.|[^\]\\\n]){1,1024})\]\((?:<([^<>\r\n"]+)>|((?:attach|file):\/\/[^\s()<>"]+(?: +[^\s()<>"]+)*|[^\s()<>"]+))(?:[ \t]+"((?:\\.|[^"\\\n])*)")?\)/gu
    for(const m of text.matchAll(pattern)){
      if(m[0].startsWith('@"')){
        if(legacy)ranges.push({start:m.index,end:m.index+m[0].length,location:m[0].slice('@".dsh/attachments/v1/'.length,-1),name:''})
        continue
      }
      const url=m[2]??m[3]
      if(!url||!/^(?:attach|file|session|plugin|skill|https?):\/\/.+/u.test(url)||/[\u0000-\u001f]/.test(url))continue
      const unescape=s=>s.replace(/\\(.)/g,'$1')
      const raw=m[0],dest=m[2]?'<'+url+'>':url
      const normalized=/^https?:/.test(url)?url:readable(url)
      const at=m[1].length+3
      const markdown=raw.slice(0,at)+destination(normalized)+raw.slice(at+dest.length)
      ranges.push({start:m.index,end:m.index+raw.length,raw,markdown,name:unescape(m[1]),url:normalized,title:unescape(m[4]??m[1])})
    }
    return ranges
  }
  // A trailing attachment paragraph belongs to the rail, including its separator.
  function markTrailers(text,tokens,accept){
    let end=text.length
    for(let i=tokens.length-1;i>=0;i--){
      const t=tokens[i]
      if(t.end!==end||!accept(t))break
      const sep=t.start===0?'':text.slice(0,t.start).match(/\r?\n\r?\n$/)?.[0]
      if(sep===undefined)break
      end=t.start-sep.length
      t.trailerStart=end
    }
    return end
  }
  function workLinks(text,legacy=false){
    const result=[]
    for(const t of parse(text,legacy)){
      if(t.location){result.push(t);continue}
      if(!/^attach:\/\/[a-f0-9]{64}\/content\.[a-z0-9]{1,10}$/i.test(t.url))continue
      const location=t.url.slice(9)
      if(t.raw===attachment(t.name,location))result.push({...t,location})
    }
    if(legacy)markTrailers(text,result,()=>true)
    return result
  }
  function clipboard(text){
    let result='',start=0
    for(const token of parse(text)){
      result+=text.slice(start,token.start)+token.markdown
      start=token.end
    }
    return result+text.slice(start)
  }
  // Convert clipboard-coordinate snapshots only. A mismatched revision must not
  // silently flatten unfamiliar Lexical nodes, quotes or an active command.
  const supported=s=>!s.claim && (s.occurrences??[]).every((o,i,a)=>
    typeof o.source==='string' && typeof o.ref==='string' && typeof o.label==='string' &&
    Number.isInteger(o.offset) && o.offset>=0 && o.length>0 && (!i||a[i-1].offset+a[i-1].length<=o.offset) &&
    s.draft.slice(o.offset,o.offset+o.length)===o.clipboardText)
  function encode(state,known,format=convert){
    let text=state.draft
    for(const row of [...state.occurrences??[]].reverse()){
      const token=format(row)
      const {source,ref,label,appearance,clipboardText}=row
      known.set(token,{source,ref,label,appearance,clipboardText})
      text=text.slice(0,row.offset)+token+text.slice(row.offset+row.length)
    }
    return text
  }
  function restore(md,known){
    let text='',index=0
    const references=[]
    for(const token of parse(md)){
      const row=known.get(token.raw)??known.get(token.markdown)
      if(!row)continue
      text+=md.slice(index,token.start)
      if(row.plain){text+=row.plain;index=token.end;continue}
      references.push({...row,offset:text.length,length:row.clipboardText.length})
      text+=row.clipboardText
      index=token.end
    }
    text+=md.slice(index)
    return references.length?{text,references}:text
  }
  // Keep textarea offsets in display coordinates (UTF-16, as in Lexical).
  function project(md){
    let value='',index=0
    const chips=parse(md)
    for(const t of chips){
      value+=md.slice(index,t.start)
      t.left=value.length
      value+=(t.url.startsWith('skill://')?'/':'')+t.name
      t.right=value.length
      index=t.end
    }
    value+=md.slice(index)
    function raw(pos){
      let shift=0
      for(const t of chips){
        if(pos<t.left)break
        if(pos<t.right)return t.start
        shift=t.end-t.right
      }
      return pos+shift
    }
    function change(next,caret=next.length){
      if(next===value)return md
      let start=0,a=value.length,b=next.length
      while(start<Math.min(a,b,caret)&&value[start]===next[start])start++
      while(a>start&&b>start&&value[a-1]===next[b-1]){a--;b--}
      for(const t of chips){
        if(start>t.left&&start<t.right)start=t.left
        if(a>t.left&&a<t.right)a=t.right
      }
      return md.slice(0,raw(start))+next.slice(start,b)+md.slice(raw(a))
    }
    return {value,chips,raw,change}
  }
  // Native DSH stores one text body. Split only the canonical attachment
  // trailers emitted by ChatInput; never edit the body used for replay.
  function sentParts(text,locations){
    const byLocation=new Map()
    const tokens=parse(text)
    for(const t of tokens){
      if(!/^attach:\/\/[a-f0-9]{64}\/content\.[a-z0-9]{1,10}$/i.test(t.url))continue
      const location=t.url.slice(9)
      if(locations?!locations.includes(location):t.raw!==attachment(t.name,location))continue
      if(!byLocation.has(location))byLocation.set(location,{name:t.name,location,md:t.raw})
    }
    const order=locations??[...byLocation.keys()]
    const files=[...new Set(order)].map(id=>byLocation.get(id)).filter(Boolean)
    const end=markTrailers(text,tokens,t=>{
      const loc=t.url.slice(9)
      return byLocation.has(loc)&&t.raw===attachment(t.name,loc)
    })
    return {files,body:text.slice(0,end)}
  }
  return {parse,workLinks,clipboard,link,attachment,stored,session,convert,encode,restore,supported,project,sentParts}
}
