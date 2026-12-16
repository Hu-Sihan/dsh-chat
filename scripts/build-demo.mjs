// Build one network-isolated HTML document for the DSH iframe.
// In a fresh checkout install the demo dependencies in demo/ and esbuild
// in the project or in temp/demo-build/. No network is used by this script.
import {createHash} from 'node:crypto'
import {existsSync,mkdirSync,readFileSync,readdirSync,writeFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {dirname,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {gzipSync} from 'node:zlib'

const root=fileURLToPath(new URL('../',import.meta.url))
const demo=join(root,'demo')
const work=join(root,'temp','demo-build')
mkdirSync(work,{recursive:true})
const read=file=>readFileSync(file,'utf8').replaceAll('\r\n','\n')
const json=file=>JSON.parse(read(file))
const require=createRequire(join(work,'package.json'))
const {build,version}=require('esbuild')
const pkg=json(join(demo,'package.json'))
const search=[demo,work,root].map(p=>join(p,'node_modules'))
const inputs=new Set([demo])

// This pre-bundled Mermaid distribution contains all diagrams without creating
// async script fetches. It installs globalThis.mermaid inside the iframe only.
const mermaid=search.map(path=>join(path,'mermaid')).find(dir=>existsSync(join(dir,'dist','mermaid.min.js')))
if (!mermaid) throw Error('Missing mermaid/dist/mermaid.min.js')
const result=await build({
  absWorkingDir:root,
  entryPoints:[join(demo,'src','main.tsx')],
  nodePaths:search,
  outfile:join(work,'app.js'),
  bundle:true,write:false,metafile:true,
  format:'iife',platform:'browser',target:['chrome105','firefox110','safari16'],
  jsx:'automatic',minify:true,legalComments:'inline',charset:'utf8',
  define:{'process.env.NODE_ENV':'"production"','__API_ORIGIN__':'"https://api.deepseek.com"'},
  loader:{'.module.css':'local-css','.woff2':'dataurl','.woff':'dataurl','.ttf':'dataurl',
          '.png':'dataurl','.svg':'dataurl','.gif':'dataurl','.jpg':'dataurl'},
  plugins:[{name:'single-document',setup(b){
    b.onResolve({filter:/^mermaid$/},()=>({path:'mermaid',namespace:'embedded'}))
    b.onLoad({filter:/.*/,namespace:'embedded'},()=>({contents:`
      if(!globalThis.mermaid){
        const source=document.getElementById('dc-diagram-runtime')
        if(source){
          const script=document.createElement('script')
          script.textContent=source.textContent
          document.head.append(script)
          script.remove()
        }else window.frameElement?.dispatchEvent(new Event('dc-load-diagram'))
      }
      if(!globalThis.mermaid)throw Error('Diagram runtime unavailable')
      export default globalThis.mermaid
    `}))
  }}],
})
const asset=ext=>result.outputFiles.find(f=>f.path.endsWith(ext))?.text
let js=asset('.js'), css=asset('.css')
if(!js || !css || result.outputFiles.length!==2) throw Error('Expected one script and one stylesheet')
if(!result.metafile.inputs['embedded:mermaid'])throw Error('Missing diagram module')
inputs.add(mermaid)
const graph=read(join(mermaid,'dist','mermaid.min.js')).replace(/^\/\/# sourceMappingURL=.*$/gm,'')
  .replace(/<\/script/gi,'<\\/script')+'\n;globalThis.mermaid.initialize({startOnLoad:false,securityLevel:"strict"});'
// Every target supports WOFF2. Don't embed duplicate WOFF/TTF fallback
// bytes when that face already has a WOFF2 source.
css=css.replace(/(url\(data:font\/woff2;[^)]+\) format\("woff2"\)),url\(data:font\/woff;[^)]+\) format\("woff"\),url\(data:font\/ttf;[^)]+\) format\("truetype"\)/g,'$1')
for(const path of Object.keys(result.metafile.inputs)){
  if(path.startsWith('embedded:')) continue
  let dir=dirname(resolve(root,path))
  while(dir!==root && dir!==dirname(dir)) {
    if(existsSync(join(dir,'package.json')) && json(join(dir,'package.json')).name) {
      inputs.add(dir)
      break
    }
    dir=dirname(dir)
  }
}
const key=dir=>{const p=json(join(dir,'package.json'));return p.name+'@'+p.version}
const packages=[...inputs].sort((a,b)=>key(a).localeCompare(key(b),'en'))
// The npm package ships its JavaScript MIT license. Its unmodified fonts
// carry SIL OFL 1.1 notices; include the full text with the standalone app.
const fontNotice="KaTeX fonts\nCopyright (c) 2009-2010, Design Science, Inc. (<www.mathjax.org>)\nCopyright (c) 2014-2018 Khan Academy (<www.khanacademy.org>)\nReserved Font Names are listed in the embedded font metadata.\n\nSIL OPEN FONT LICENSE\n\nVersion 1.1 - 26 February 2007\n\nPREAMBLE\n\nThe goals of the Open Font License (OFL) are to stimulate worldwide development of collaborative font projects, to support the font creation efforts of academic and linguistic communities, and to provide a free and open framework in which fonts may be shared and improved in partnership with others.\n\nThe OFL allows the licensed fonts to be used, studied, modified and redistributed freely as long as they are not sold by themselves. The fonts, including any derivative works, can be bundled, embedded, redistributed and/or sold with any software provided that any reserved names are not used by derivative works. The fonts and derivatives, however, cannot be released under any other type of license. The requirement for fonts to remain under this license does not apply to any document created using the fonts or their derivatives.\n\nDEFINITIONS\n\n\"Font Software\" refers to the set of files released by the Copyright Holder(s) under this license and clearly marked as such. This may include source files, build scripts and documentation.\n\n\"Reserved Font Name\" refers to any names specified as such after the copyright statement(s).\n\n\"Original Version\" refers to the collection of Font Software components as distributed by the Copyright Holder(s).\n\n\"Modified Version\" refers to any derivative made by adding to, deleting, or substituting — in part or in whole — any of the components of the Original Version, by changing formats or by porting the Font Software to a new environment.\n\n\"Author\" refers to any designer, engineer, programmer, technical writer or other person who contributed to the Font Software.\n\nPERMISSION & CONDITIONS\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of the Font Software, to use, study, copy, merge, embed, modify, redistribute, and sell modified and unmodified copies of the Font Software, subject to the following conditions:\n\n1) Neither the Font Software nor any of its individual components, in Original or Modified Versions, may be sold by itself.\n\n2) Original or Modified Versions of the Font Software may be bundled, redistributed and/or sold with any software, provided that each copy contains the above copyright notice and this license. These can be included either as stand-alone text files, human-readable headers or in the appropriate machine-readable metadata fields within text or binary files as long as those fields can be easily viewed by the user.\n\n3) No Modified Version of the Font Software may use the Reserved Font Name(s) unless explicit written permission is granted by the corresponding Copyright Holder. This restriction only applies to the primary font name as presented to the users.\n\n4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font Software shall not be used to promote, endorse or advertise any Modified Version, except to acknowledge the contribution(s) of the Copyright Holder(s) and the Author(s) or with their explicit written permission.\n\n5) The Font Software, modified or unmodified, in part or in whole, must be distributed entirely under this license, and must not be distributed under any other license. The requirement for fonts to remain under this license does not apply to any document created using the Font Software.\n\nTERMINATION\n\nThis license becomes null and void if any of the above conditions are not met.\n\nDISCLAIMER\n\nTHE FONT SOFTWARE IS PROVIDED \"AS IS\", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM OTHER DEALINGS IN THE FONT SOFTWARE.\n"
const notices=packages.map(dir=>{
  const p=json(join(dir,'package.json'))
  const licenses=readdirSync(dir,{withFileTypes:true}).filter(f=>f.isFile() && /^(?:licen[cs]e|copying|notice|ofl)(?:[._-].*)?$/i.test(f.name))
  if(!licenses.length) console.warn('No standalone license file:',key(dir))
  return [key(dir)+' ('+p.license+')',...licenses.map(f=>read(join(dir,f.name)))].join('\n')
}).concat(fontNotice).join('\n\n')
const sha=text=>createHash('sha256').update(text).digest('base64')
js=js.replaceAll('\r\n','\n').replace(/<\/script/gi,'<\\/script')
css=css.replace(/<\/style/gi,'<\\/style')
const csp=[
  "default-src 'none'", "script-src 'sha256-"+sha(js)+"' 'sha256-"+sha(graph)+"'", "style-src 'unsafe-inline'",
  "img-src data: blob:", "font-src data:", "connect-src 'none'", "base-uri 'none'", "form-action 'none'",
].join('; ')
const html=read(join(demo,'src','index.html'))
  .replace('</head>',()=>'<meta http-equiv="Content-Security-Policy" content="'+csp+'">\n'+
    '<meta name="application-version" content="'+pkg.version+'">\n<style>'+css+'</style>\n</head>')
  .replace('</body>',()=>'<script type="text/plain" id="third-party-notices">'+notices.replace(/<\/script/gi,'<\\/script')+'</script>\n'+
    '<script type="text/plain" id="dc-diagram-runtime">'+graph+'</script>\n'+
    '<script>'+js+'</script>\n</body>')
if(!html.includes('<script>')) throw Error('Missing HTML shell')
writeFileSync(join(work,'app.html'),html)
writeFileSync(join(work,'notices.txt'),notices)
writeFileSync(join(work,'inputs.json'),JSON.stringify(Object.keys(result.metafile.inputs),null,2)+'\n')
writeFileSync(join(work,'versions.json'),JSON.stringify({esbuild:version,packages:packages.map(key),sha256:sha(html)},null,2)+'\n')
console.log('Built temp/demo-build/app.html',Buffer.byteLength(html),'bytes, gzip',gzipSync(html).length,'bytes')


// Reuse the demo's pinned ZIP codec in the plugin without a runtime npm install.
const fflate=search.map(path=>join(path,'fflate')).find(dir=>existsSync(join(dir,'LICENSE')))
await build({stdin:{contents:"export {zipSync} from 'fflate'",resolveDir:root},
  nodePaths:search,bundle:true,platform:'browser',format:'esm',minify:true,
  banner:{js:'/* fflate: '+read(join(fflate,'LICENSE'))+' */'},outfile:join(root,'src','zip.mjs')})
