import { open, save } from '@tauri-apps/plugin-dialog'
import { readTextFile, writeTextFile } from '@tauri-apps/plugin-fs'
import type { JSONContent } from '@tiptap/react'
import { exportFileName, toPlainText } from './export'

function memoFileType(path: string) {
  const extension = /\.([^.\\/]+)$/.exec(path)?.[1].toLowerCase()
  if (extension === 'txt') return 'txt'
  if (extension === 'md' || extension === 'markdown') return 'md'
  throw new Error('TXT 또는 Markdown 파일을 선택하세요.')
}

export async function openMemoFile() {
  const path = await open({
    title: '메모 파일 불러오기',
    filters: [{ name: '텍스트 및 Markdown', extensions: ['txt', 'md', 'markdown'] }],
  })
  if (!path) return null

  const extension = memoFileType(path)
  const text = (await readTextFile(path)).replace(/^\uFEFF/, '')
  if (extension === 'txt') {
    const content: JSONContent = {
      type: 'doc',
      content: text.split(/\r\n?|\n/).map((line) => ({
        type: 'paragraph',
        ...(line ? { content: [{ type: 'text', text: line }] } : {}),
      })),
    }
    return { path, content }
  }
  const { default: MarkdownIt } = await import('markdown-it')
  const parser = new MarkdownIt({ html: false })
  parser.inline.ruler.before('html_inline', 'memo_highlight', (state, silent) => {
    const tag = ['<mark data-complement-highlight="">', '</mark>'].find(
      (value) => state.src.startsWith(value, state.pos),
    )
    if (!tag) return false
    if (!silent) state.push('html_inline', '', 0).content = tag
    state.pos += tag.length
    return true
  })
  return { path, html: parser.render(text) }
}

export async function saveMemoFile(
  title: string,
  content: JSONContent,
  html: string,
  originalPath: string | null | undefined,
  saveAs: boolean,
) {
  const format = originalPath ? memoFileType(originalPath) : 'md'
  const txt = { name: '일반 텍스트', extensions: ['txt'] }
  const md = { name: 'Markdown', extensions: ['md', 'markdown'] }
  const path = originalPath && !saveAs ? originalPath : await save({
    title: '다른 이름으로 저장',
    defaultPath: originalPath ?? exportFileName(title, format),
    filters: format === 'txt' ? [txt, md] : [md, txt],
  })
  if (!path) return null

  const target = memoFileType(path)
  const text = target === 'txt'
    ? toPlainText(content, false, true)
    : await (await import('./memoMarkdown')).memoMarkdown(html)
  await writeTextFile(path, text)
  return path
}
