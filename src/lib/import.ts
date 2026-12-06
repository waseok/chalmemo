import { open } from '@tauri-apps/plugin-dialog'
import { readTextFile } from '@tauri-apps/plugin-fs'
import type { JSONContent } from '@tiptap/react'

export async function openMemoFile() {
  const path = await open({
    title: '메모 파일 불러오기',
    filters: [{ name: '텍스트 및 Markdown', extensions: ['txt', 'md', 'markdown'] }],
  })
  if (!path) return null

  const extension = path.split('.').pop()?.toLowerCase()
  if (extension !== 'txt' && extension !== 'md' && extension !== 'markdown') {
    throw new Error('TXT 또는 Markdown 파일을 선택하세요.')
  }
  const text = (await readTextFile(path)).replace(/^\uFEFF/, '')
  if (extension === 'txt') {
    const content: JSONContent = {
      type: 'doc',
      content: text.split(/\r\n?|\n/).map((line) => ({
        type: 'paragraph',
        ...(line ? { content: [{ type: 'text', text: line }] } : {}),
      })),
    }
    return { content }
  }
  const { default: MarkdownIt } = await import('markdown-it')
  return { html: new MarkdownIt({ html: false }).render(text) }
}
