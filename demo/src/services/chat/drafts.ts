import {identify,poolEvent} from './pool.js'
import { create } from 'zustand'

export type DraftFile = { order?:number; name:string; size:number; raw:File; image:boolean; nativeId?:string; address?:string; poolId?:string; location?:string; pathRef?:string;pathToken?:string }
type Draft = { text: string; attachments: DraftFile[] }

export const EMPTY_DRAFT: Draft = { text: '', attachments: [] }

/** 草稿只保存在本次页面的内存中，独立于会话详情缓存；null 是新对话的草稿。 */
export const useDrafts = create<{ drafts: Map<string | null, Draft> }>(() => ({
  drafts: new Map(),
}))

export const getDraft = (sessionId: string | null): Draft =>
  useDrafts.getState().drafts.get(sessionId) ?? EMPTY_DRAFT

const updateDraft = (sessionId: string | null, update: (draft: Draft) => Draft) =>
  useDrafts.setState((state) => {
    const draft = update(state.drafts.get(sessionId) ?? EMPTY_DRAFT)
    const drafts = new Map(state.drafts)
    if (draft.text || draft.attachments.length) {
      drafts.set(sessionId, draft)
    } else {
      drafts.delete(sessionId)
    }
    return { drafts }
  })

export const setDraftText = (sessionId: string | null, text: string) =>
  updateDraft(sessionId, (draft) => ({ ...draft, text }))

export const clearDraft = (sessionId: string | null) => updateDraft(sessionId, () => EMPTY_DRAFT)
export const clearSentDraft = clearDraft
export const clearAllDrafts = () => useDrafts.setState({ drafts: new Map() })

export const setDraftFiles = (key: string | null, attachments: DraftFile[]) =>
  updateDraft(key, draft => {
    const sorted=typeof window==='undefined'?null:poolEvent({op:'order',files:attachments}).sorted
    return {...draft,attachments:sorted??attachments}
  })

export async function readDraftFiles(files: File[], attachments: DraftFile[], en = false) {
  const used=new Set(attachments.filter(f=>!f.image).map(f=>f.address??identify(f.raw).address))
  files=files.filter(file=>{
    if(file.type.startsWith('image/'))return true
    const {address}=identify(file)
    if(used.has(address))return false
    used.add(address);return true
  })
  const all=[...attachments,...files]
  if(all.length>5 || all.reduce((sum,f)=>sum+f.size,0)>20*1024*1024)
    throw Error(en?'Up to 5 files, 20 MB total.':'最多 5 个文件，合计不超过 20 MB。')
  const added:DraftFile[]=[]
  for(const raw of files) {
    const {name,size,type}=raw
    const image=/^image\/(png|jpeg|webp|gif)$/i.test(type)
    const entry:DraftFile={name,size,image,raw}
    if(image){
      const url=URL.createObjectURL(raw)
      try {
        const img=new Image()
        img.src=url
        await img.decode()
      } catch { throw Error(en?'Invalid image.':'图片无法解码，请选择有效的图片。') }
      finally { URL.revokeObjectURL(url) }
    } else {
      Object.assign(entry,identify(raw))
    }
    added.push(entry)
  }
  return [...attachments,...added]
}
