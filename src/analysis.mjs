// No eval, property access or implicit function calls. Bound both input and recursion.
export function calculate(source){
  if(typeof source!=='string'||source.length>384)throw Error('expression')
  let i=0
  function take(pattern){
    while(/\s/.test(source[i]??''))i++
    const match=pattern.exec(source.slice(i))
    if(!match)return ''
    i+=match[0].length
    return match[0]
  }
  const priority={'+':1,'-':1,'*':2,'/':2,'^':3}
  function parse(level=1,depth=0){
    if(depth>40)throw Error('depth')
    const prefix=take(/^[+-]/)
    let v
    if(prefix)v=(prefix==='-'?-1:1)*parse(3,depth+1)
    else if(take(/^\(/)){
      v=parse(1,depth+1)
      if(!take(/^\)/))throw Error('parenthesis')
    }else{
      const n=take(/^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/i)
      if(!n)throw Error('number')
      v=Number(n)
    }
    if(take(/^%/))v/=100
    while(true){
      if(!Number.isFinite(v))throw Error('non-finite')
      const op=take(/^[+*/^-]/)
      if(!op)return v
      const p=priority[op]
      if(p<level){i--;return v}
      const right=parse(p+(op==='^'?0:1),depth+1)
      v=op==='+'?v+right:op==='-'?v-right:op==='*'?v*right:op==='/'?v/right:v**right
    }
  }
  const result=parse()
  if(i!==source.length)throw Error('unexpected input')
  return result
}

// Strict rectangular UTF-8 CSV. A quoted newline belongs to the field.
export function table(input){
  if(typeof input!=='string'||!input||Buffer.byteLength(input)>524288||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(input))throw Error('csv')
  const text=input.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n')
  const rows=[]
  let row=[],field='',quoted=false,end=false
  for(let i=0;i<=text.length;i++){
    const c=text[i]??'\n'
    if(quoted){
      if(c!=='"')field+=c
      else if(text[i+1]==='"'){field+='"';i++}
      else {quoted=false;end=true}
    }else if(c===','||c==='\n'){
      if(row.length>63||field.length>32767)throw Error('limit')
      row.push(field)
      field='';end=false
      if(c==='\n'){
        if(row.length>1||row[0]!==''){
          if((rows.length&&row.length!==rows[0].length)||rows.length>=10001||(rows.length+1)*row.length>60000)throw Error('shape')
          rows.push(row)
        }
        row=[]
      }
    }else if(end)throw Error('quote')
    else if(c==='"'){
      if(field)throw Error('quote')
      quoted=true
    }else field+=c
  }
  if(quoted||rows.length<2)throw Error('rows')
  const header=rows[0].map(s=>s.trim())
  if(header.some(s=>!s||s.length>120)||new Set(header).size!==header.length)throw Error('headers')
  rows[0]=header
  return rows
}
const decimal=/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i
export function analyze(rows,value,group){
  const [header,...input]=rows
  const x=header.indexOf(value),g=header.indexOf(group)
  if(x<0||group!==undefined&&(g<0||g===x))throw Error('columns')
  const groups=new Map(),all=[]
  for(const row of input){
    const label=g<0?'全部':row[g].trim()
    if(!label||label.length>100)throw Error('group')
    if(!groups.has(label))groups.set(label,[])
    if(groups.size>100)throw Error('groups')
    const raw=row[x].trim()
    if(!/^(?:|null|n\/?a|缺失|空值)$/i.test(raw)){
      if(!decimal.test(raw)||Math.abs(Number(raw))>1e100)throw Error('number')
      row[x]=Number(raw)
      all.push(row[x])
    }else row[x]=''
    groups.get(label).push(row)
  }
  // Neumaier compensation for mixed magnitudes, e.g. refunds.
  function sum(a){
    let n=0,c=0
    for(const x of a){
      const next=n+x
      c+=Math.abs(n)>=Math.abs(x)?n-next+x:x-next+n
      n=next
    }
    return n+c
  }
  const total=sum(all)
  function stats(label,data){
    const a=data.slice().sort((a,b)=>a-b),n=a.length,s=sum(a),m=n>>1
    return {label,count:n,sum:s,mean:n?s/n:null,median:n?(a[m]+a[(n-1)>>1])/2:null,
      min:a[0]??null,max:a.at(-1)??null,share:total?s/total:null}
  }
  const raw=[header],summary=[]
  for(const [label,items] of groups){
    raw.push(...items)
    summary.push(stats(label,items.map(r=>r[x]).filter(v=>v!=='')))
  }
  return {raw,x,groups,report:{value,group,missing:input.length-all.length,rows:summary,overall:stats('总体',all)}}
}
