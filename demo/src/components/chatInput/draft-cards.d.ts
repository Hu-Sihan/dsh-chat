import type { DraftFile } from '../../services/chat/drafts.js'
type View = {value:string; chips:{left:number;right:number;url:string;raw:string}[]}
export function draftSurface(ink:HTMLElement,rail:HTMLElement,editor:HTMLElement,activate:(md:string)=>boolean):{
  update(view:View,files:DraftFile[],remove:(entry:DraftFile)=>void,transfer:((entry:DraftFile)=>void)|null,en?:boolean):void
  dispose():void
}
