import {zipSync} from './zip.mjs'
const ns='http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const pkg='http://schemas.openxmlformats.org/package/2006/relationships'
const escape=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const letter=i=>(i>=26?letter(Math.floor(i/26)-1):'')+String.fromCharCode(65+i%26)
const styles=`<styleSheet xmlns="${ns}">
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF195467"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="4"><xf xfId="0"/><xf xfId="0" fontId="1" fillId="2" applyFont="1" applyFill="1"/><xf xfId="0" numFmtId="4" applyNumberFormat="1"/><xf xfId="0" numFmtId="10" applyNumberFormat="1"/></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`
function sheet(rows,filter){
  const cols=rows[0].map((v,i)=>`<col min="${i+1}" max="${i+1}" width="${Math.min(50,Math.max(17,v.length*2+5))}" customWidth="1"/>`).join('')
  const body=rows.map((row,i)=>{
    const cells=row.map((value,j)=>{
      const r=letter(j)+(i+1)
      // Formulas come only from summary(), never from a CSV cell.
      if(typeof value==='object')return `<c r="${r}" s="${value.style}"${value.n===null?' t="str"':''}><f>${escape(value.f)}</f><v>${value.n??''}</v></c>`
      if(typeof value==='number')return `<c r="${r}"><v>${value}</v></c>`
      return `<c r="${r}" s="${i?0:1}" t="inlineStr"><is><t xml:space="preserve">${escape(value)}</t></is></c>`
    }).join('')
    return `<row r="${i+1}" ht="${i?21:28}" customHeight="1">${cells}</row>`
  }).join('')
  return `<worksheet xmlns="${ns}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" state="frozen"/></sheetView></sheetViews><cols>${cols}</cols><sheetData>${body}</sheetData>${filter?'<autoFilter ref="A1:'+letter(rows[0].length-1)+rows.length+'"/>':''}</worksheet>`
}
function summary({raw,x,groups,report}){
  const col=letter(x)
  const range=(a,b)=>"'原始数据'!$"+col+'$'+a+':$'+col+'$'+b
  const total=range(2,raw.length)
  const rows=[[report.group??'范围','有效数','合计','均值','中位数','最小值','最大值','总额占比']]
  let start=2
  for(const s of [...report.rows,report.overall]){
    const last=s===report.overall
    const end=last?raw.length:start+groups.get(s.label).length-1
    const ref=last?total:range(start,end)
    const calc=(fn,n)=>({n,style:2,f:'IF(COUNT('+ref+')=0,"",'+fn+'('+ref+'))'})
    rows.push([s.label,{n:s.count,style:0,f:'COUNT('+ref+')'},{n:s.sum,style:2,f:'SUM('+ref+')'},
      calc('AVERAGE',s.mean),calc('MEDIAN',s.median),calc('MIN',s.min),calc('MAX',s.max),
      {n:s.share,style:3,f:'IF(SUM('+total+')=0,"",SUM('+ref+')/SUM('+total+'))'}])
    start=end+1
  }
  return rows
}
export function workbook(rows,analysis){
  const sheets=analysis?[['统计汇总',summary(analysis)],['原始数据',analysis.raw]]:[['数据',rows.map((row,i)=>i?row.map(s=>/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(s)&&s.length<=15?Number(s):s):row)]]
  const files={}
  const put=(p,x)=>files[p]=Buffer.from(x)
  const parts=[['workbook.xml','sheet.main'],['styles.xml','styles'],...sheets.map((_,i)=>['worksheets/sheet'+(i+1)+'.xml','worksheet'])]
  put('[Content_Types].xml',`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${parts.map(([p,type])=>`<Override PartName="/xl/${p}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.${type}+xml"/>`).join('')}</Types>`)
  put('_rels/.rels',`<Relationships xmlns="${pkg}"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`)
  put('xl/workbook.xml',`<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets>${sheets.map(([name],i)=>`<sheet name="${name}" sheetId="${i+1}" r:id="rId${i+2}"/>`).join('')}</sheets><calcPr fullCalcOnLoad="1"/></workbook>`)
  put('xl/_rels/workbook.xml.rels',`<Relationships xmlns="${pkg}">${parts.slice(1).map(([p,type],i)=>`<Relationship Id="rId${i+1}" Type="${rel}/${type}" Target="${p}"/>`).join('')}</Relationships>`)
  put('xl/styles.xml',styles)
  sheets.forEach(([,data],i)=>put('xl/worksheets/sheet'+(i+1)+'.xml',sheet(data,!analysis)))
  return Buffer.from(zipSync(files,{level:1}))
}
