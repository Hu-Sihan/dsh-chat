import {referenceKit} from './references.js'
export const links=referenceKit()
export function poolEvent(detail:any){
  window.frameElement?.dispatchEvent(new CustomEvent('dc-pool',{detail}))
  return detail
}
const fallback=new WeakMap<File,string>()
export function identify(raw:File){
  const result=poolEvent({op:'address',file:raw})
  if(!result.address){
    if(!fallback.has(raw))fallback.set(raw,'memory:'+crypto.randomUUID())
    result.address=fallback.get(raw)
  }
  return {address:result.address}
}
