import {useNative} from '../../bridge.js'
import {useEffect,useState} from 'react'
import {links,poolEvent} from '../../services/chat/pool.js'
import type { Image, Link as LinkNode } from 'mdast'
import { memo, type ReactNode } from 'react'

const sanitizeUrl = (url: string) => {
  // 如果URL没有协议，添加默认的https协议
  if (url && !url.match(/^[a-zA-Z]+:\/\//) && !url.startsWith('mailto:')) {
    url = `https://${url}`
  }

  try {
    const parsedUrl = new URL(url)
    if (['http:', 'https:', 'mailto:'].includes(parsedUrl.protocol)) {
      return parsedUrl.toString()
    }
    return undefined
  } catch {
    return undefined
  }
}

export const Link = memo(function Link({
  node,
  children,
}: {
  node: LinkNode
  children: ReactNode
}) {
  if (/^(?:attach|session|file|skill|plugin):\/\//.test(node.url)) {
    return <a href={node.url} data-dc-result="" onClick={event=>{
      event.preventDefault()
      poolEvent({op:'activate',md:links.link(node.children.map(c=>'value' in c?c.value:'').join('')||'引用',node.url,node.title||undefined)})
    }}>{children}</a>
  }
  // 页内锚点显示链接文字。
  if (node.url.startsWith('#')) {
    return children
  }

  // 邮件地址显示链接文字。
  if (node.url.startsWith('mailto:')) {
    return children
  }

  // URL 解析失败时 href 为空，链接文字仍可显示。
  const href = sanitizeUrl(node.url)

  return (
    <a href={href} title={node.title || undefined} target="_blank" rel="noreferrer">
      {children}
    </a>
  )
})


export function ImageAsLink({ node }: { node: Image }) {
  const workspace=useNative()?.workspace
  const [loaded,setLoaded]=useState<{key:string;src:string}>()
  const key=JSON.stringify([workspace,node.url])
  useEffect(()=>{
    const match=/^attach:\/\/([a-f0-9]{64}\/content\.(png|jpe?g|gif|webp))$/i.exec(node.url)
    if(!workspace||!match)return
    let alive=true,src=''
    void poolEvent({op:'get',workspace,location:match[1]}).task?.then((file:any)=>{
      if(!alive||file?.location!==match[1])return
      const data=Uint8Array.from(atob(file.data),c=>c.charCodeAt(0))
      src=URL.createObjectURL(new Blob([data],{type:'image/'+match[2].toLowerCase().replace('jpg','jpeg')}))
      setLoaded({src,key})
    }).catch(()=>{})
    return ()=>{alive=false;if(src)URL.revokeObjectURL(src)}
  },[workspace,node.url,key])
  const src=loaded?.key===key?loaded.src:/^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=]+$/i.test(node.url)?node.url:undefined
  if(src)return <img src={src} alt={node.alt||''} loading="lazy" style={{maxWidth:'100%',borderRadius:10}}/>
  if(node.url.startsWith('attach://'))return <Link node={{type:'link',url:node.url,children:[]}}>{node.alt||'图片'}</Link>
  const url = sanitizeUrl(node.url)
  return (
    <a href={url} title={node.title ?? ''} target="_blank" rel="noreferrer">
      {url}
    </a>
  )
}
