import { createElement, useMemo, useState } from 'react'
import { ChevronRight, Copy, Check, Download, FileCode2, FileJson, FileText, Braces } from 'lucide-react'
import { cn } from '@/lib/utils'
import { CodeBlock } from '@/components/code-block'
import { resolveLanguage } from '@/lib/highlight'
import type { StudioFile } from './studio-api'

function iconFor(path: string) {
  const extension = path.split('.').pop()?.toLowerCase() ?? ''
  if (['js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs'].includes(extension)) return FileCode2
  if (['json', 'lock'].includes(extension)) return FileJson
  if (['css', 'scss', 'html', 'htm', 'svg'].includes(extension)) return Braces
  return FileText
}

interface TreeNode {
  name: string
  path: string
  children: TreeNode[]
}

function buildTree(files: StudioFile[]): TreeNode[] {
  const root: TreeNode = { name: '', path: '', children: [] }
  for (const file of files) {
    const segments = file.path.split('/')
    let node = root
    segments.forEach((segment, index) => {
      const path = segments.slice(0, index + 1).join('/')
      let child = node.children.find(item => item.name === segment && item.path === path)
      if (!child) {
        child = { name: segment, path, children: [] }
        node.children.push(child)
      }
      node = child
    })
  }
  const sort = (nodes: TreeNode[]): TreeNode[] => nodes
    .sort((a, b) => {
      const aFolder = a.children.length > 0
      const bFolder = b.children.length > 0
      if (aFolder !== bFolder) return aFolder ? -1 : 1
      return a.name.localeCompare(b.name)
    })
    .map(item => ({ ...item, children: sort(item.children) }))
  return sort(root.children)
}

function TreeRow({ node, depth, selected, onSelect }: {
  node: TreeNode
  depth: number
  selected: string | null
  onSelect: (path: string) => void
}) {
  const [open, setOpen] = useState(true)
  const isFolder = node.children.length > 0

  if (isFolder) {
    return (
      <div>
        <button
          type="button"
          onClick={() => setOpen(value => !value)}
          className="flex w-full items-center gap-1 rounded-md py-1 pr-2 text-left text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          style={{ paddingLeft: 8 + depth * 12 }}
        >
          <ChevronRight className={cn('size-3 shrink-0 transition-transform', open && 'rotate-90')} />
          <span className="truncate font-medium">{node.name}</span>
        </button>
        {open && node.children.map(child => (
          <TreeRow key={child.path} node={child} depth={depth + 1} selected={selected} onSelect={onSelect} />
        ))}
      </div>
    )
  }

  return (
    <button
      type="button"
      onClick={() => onSelect(node.path)}
      className={cn(
        'flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-xs transition-colors',
        selected === node.path ? 'bg-accent font-medium text-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
      )}
      style={{ paddingLeft: 20 + depth * 12 }}
    >
      {createElement(iconFor(node.path), { className: 'size-3.5 shrink-0 opacity-70' })}
      <span className="truncate">{node.name}</span>
    </button>
  )
}

export function FileList({ files, selected, onSelect, className }: {
  files: StudioFile[]
  selected: string | null
  onSelect: (path: string) => void
  className?: string
}) {
  const tree = useMemo(() => buildTree(files), [files])
  return (
    <div className={cn('overflow-y-auto py-2', className)}>
      {tree.map(node => (
        <TreeRow key={node.path} node={node} depth={0} selected={selected} onSelect={onSelect} />
      ))}
    </div>
  )
}

export function CodePane({ file }: { file: StudioFile | null }) {
  const [copied, setCopied] = useState(false)
  const language = file ? resolveLanguage(file.path.split('.').pop() ?? '') : null
  const lineCount = file ? file.content.split('\n').length : 0

  if (!file) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-center text-sm text-muted-foreground">
        Select a file to read its source.
      </div>
    )
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(file.content)
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    } catch {
      /* clipboard may be blocked; the button simply does nothing */
    }
  }

  const download = () => {
    const blob = new Blob([file.content], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = file.path.split('/').pop() ?? 'file.txt'
    anchor.click()
    setTimeout(() => URL.revokeObjectURL(url), 5000)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <span className="truncate font-mono text-xs text-muted-foreground">{file.path}</span>
        <span className="ml-auto text-[11px] text-muted-foreground/70">{lineCount} lines</span>
        <button type="button" onClick={copy} title="Copy file" className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        </button>
        <button type="button" onClick={download} title="Download file" className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
          <Download className="size-3.5" />
        </button>
      </div>
      <div className="flex min-h-0 flex-1 overflow-auto bg-muted/20">
        <div aria-hidden className="select-none border-r bg-muted/30 px-2 py-3 text-right font-mono text-[11.5px] leading-[1.65] text-muted-foreground/50">
          {Array.from({ length: lineCount }, (_, index) => (
            <div key={index}>{index + 1}</div>
          ))}
        </div>
        <pre className="min-w-0 flex-1 overflow-x-auto px-3 py-3">
          <CodeBlock code={file.content} language={language} className="text-[11.5px] leading-[1.65]" />
        </pre>
      </div>
    </div>
  )
}
