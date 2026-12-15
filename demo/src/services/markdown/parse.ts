import type { Node as MdAstNode, Nodes, Parent, RootContent, Root, Text } from 'mdast'
import { findAndReplace } from 'mdast-util-find-and-replace'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { mathFromMarkdown } from 'mdast-util-math'
import { gfm } from 'micromark-extension-gfm'
import { math } from 'micromark-extension-llm-math'
import type { Source } from '../chat/view.js'

/** 正文里的 [citation:N]，已换成对应来源 */
export interface CitationNode extends MdAstNode {
  type: 'citation'
  source: Source
}

declare module 'mdast' {
  interface RootContentMap {
    citation: CitationNode
  }

  interface PhrasingContentMap {
    citation: CitationNode
  }
}

const text = (value: string): Text => ({ type: 'text', value })

/**
 * 解析正文，并把渲染器不单独处理的节点提前换掉，渲染时无需再读原文：
 * - 传入 sources 时，[citation:N] 换成角标节点，找不到来源的直接去掉
 * - disableLink 时链接只保留文字
 * - 删除线保留原样的 ~ 定界符，脚注、引用式链接与定义显示原文
 */
export function toMdAst(
  input: string,
  { sources, disableLink }: { sources: Source[] | undefined; disableLink: boolean }
): Root {
  const ast = fromMarkdown(input, {
    extensions: [
      // codeIndented 语法导致有前导空格的列表无法正常渲染
      { ...gfm(), disable: { null: ['codeIndented'] } },
      math({ singleDollarTextMath: true }),
    ],
    mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
  })
  if (sources) {
    const sourcesByIndex = new Map(sources.map((source) => [source.index, source]))
    findAndReplace(
      ast,
      [
        /\[citation:(\d+)\]/g,
        (_: string, index: string): CitationNode | '' => {
          const source = sourcesByIndex.get(Number(index))
          return source ? { type: 'citation', source } : ''
        },
      ],
      { ignore: ['linkReference'] }
    )
  }
  const raw = (node: Nodes) => input.slice(node.position?.start.offset, node.position?.end.offset)
  // 先处理子节点，再按需把当前节点换成若干节点
  const simplify = (node: Nodes): Nodes[] => {
    if (node.type === 'paragraph' && raw(node).includes('\\begin{') && !node.children.some(c => c.type === 'inlineCode' || c.type === 'html')) {
      // Read TeX before Markdown unescapes matrix row separators or treats subscripts as emphasis.
      const source = raw(node)
      const env = /^[ \t]*\\begin\{(align\*?|aligned|alignedat|gather\*?|gathered|equation\*?|cases|split|[pbBvV]?matrix|array)\}[\s\S]*?\\end\{\1\}[ \t]*$/gm
      const parts: RootContent[] = []
      let offset = 0
      for (const match of source.matchAll(env)) {
        const before = source.slice(offset, match.index).trim()
        if (before) parts.push(...toMdAst(before, { sources, disableLink }).children)
        parts.push({ type: 'math', value: match[0].trim() })
        offset = match.index + match[0].length
      }
      if (offset) {
        const after = source.slice(offset).trim()
        if (after) parts.push(...toMdAst(after, { sources, disableLink }).children)
        return parts
      }
    }
    if ('children' in node) {
      const children=node.children.flatMap(simplify) as RootContent[]
      // Inline HTML is tokenized as separate tags around Markdown nodes.
      const merged:RootContent[]=[]
      for(let i=0;i<children.length;i++){
        const c=children[i]
        const tag=c.type==='html'&&/^<(b|strong|em|i|mark|u|s|sup|sub|span|small|code)>$/i.exec(c.value)
        if(tag){
          const j=children.findIndex((end,n)=>n>i&&end.type==='html'&&end.value.toLowerCase()==='</'+tag[1].toLowerCase()+'>')
          if(j>i){
            merged.push({...c,value:input.slice(c.position?.start.offset,children[j].position?.end.offset)})
            i=j
            continue
          }
        }
        merged.push(c)
      }
      ;(node as Parent).children = merged
    }
    switch (node.type) {
      case 'inlineMath': {
        const source = raw(node)
        // The dollar tokenizer can pair two prices as one expression.
        if (/^\$\d[\d,.]*(?:\s|，|、|；)/.test(source) && /^\d[\d,.]*(?:\s|，|、|；)[^=+*/^_\\]*$/.test(node.value)
          && /\d/.test(input[node.position?.end.offset ?? input.length] ?? '')) return [text(source)]
        return [node]
      }
      case 'paragraph': {
        if (!node.children.some(c => c.type === 'inlineMath')) return [node]
        const blocks: RootContent[] = []
        let line: typeof node.children = []
        const flush = () => {
          // A display block already supplies its own vertical spacing.
          const first = line[0], last = line.at(-1)
          if (first?.type === 'text') first.value = first.value.trimStart()
          if (last?.type === 'text') last.value = last.value.trimEnd()
          if (line.some(c => c.type !== 'text' || c.value)) blocks.push({ type: 'paragraph', children: line })
          line = []
        }
        for (const child of node.children) {
          if (child.type === 'inlineMath' && /^(?:\$\$|\\\[)/.test(raw(child))) {
            flush()
            blocks.push({ type: 'math', value: child.value })
          } else line.push(child)
        }
        if (!blocks.length) return [node]
        flush()
        return blocks
      }
      case 'math': {
        // A closing delimiter beside TeX or punctuation can make the fence
        // tokenizer consume the rest of the answer. Recover that suffix as Markdown.
        const s = raw(node)
        const delimiter = s.startsWith('\\[') ? '\\]' : '$$'
        const close = s.indexOf(delimiter, 2)
        const tail = close < 0 ? '' : s.slice(close + 2).trim()
        if (tail || node.meta) {
          const value = s.slice(2, close < 0 ? undefined : close).trim()
          return [{ type: 'math', value }, ...(tail ? toMdAst(tail, { sources, disableLink }).children : [])]
        }
        return [node]
      }
      case 'code':
        if (node.lang?.toLowerCase() === 'math') return [{ type: 'math', value: node.value }]
        return [node]
      case 'link':
        return disableLink ? node.children : [node]
      case 'delete': {
        // 解析器保证首尾定界符等长
        const delimiter = raw(node).match(/^~+/)?.[0] ?? ''
        return [text(delimiter), ...node.children, text(delimiter)]
      }
      case 'footnoteReference':
      case 'imageReference':
      case 'linkReference':
        return [text(raw(node))]
      case 'footnoteDefinition':
      case 'definition':
        return [{ type: 'paragraph', children: [text(raw(node))] }]
      default:
        return [node]
    }
  }
  simplify(ast)
  return ast
}
