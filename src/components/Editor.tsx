import { TableKit } from '@tiptap/extension-table'
import Bold from '@tiptap/extension-bold'
import Link from '@tiptap/extension-link'
import Placeholder from '@tiptap/extension-placeholder'
import TaskItem from '@tiptap/extension-task-item'
import TaskList from '@tiptap/extension-task-list'
import { EditorContent, useEditor, type JSONContent } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { invoke } from '@tauri-apps/api/core'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { tryEvaluateBeforeEquals } from '../lib/calc'
import { contentFromPlainTextWithTables } from '../lib/tablePaste'
import { toPlainText } from '../lib/export'
import {
  externalUrlFromTarget,
  openExternalUrlInBackground,
} from '../lib/externalLink'
import {
  extractSingleUrl,
  extractClipboardLinkTitle,
  isGenericLinkTitle,
  resolveLinkMetadata,
  type LinkMetadata,
} from '../lib/linkMetadata'
import { LinkCard, linkCardWithTrailingParagraph } from './LinkCard'
import { DeletableTable } from './DeletableTable'
import { ResizableImage } from './ResizableImage'
import { Mark } from '@tiptap/core'
import { DOMParser as ProseMirrorDOMParser } from '@tiptap/pm/model'

const ComplementHighlight = Mark.create({
  name: 'complementHighlight',
  parseHTML: () => [{ tag: 'mark[data-complement-highlight]' }],
  renderHTML: () => ['mark', { 'data-complement-highlight': '' }, 0],
})

interface EditorProps {
  content: Record<string, unknown>
  fontSize: number
  textColor: string
  mutedColor: string
  /** 용지 배경색 — sticky 블록이 아래 내용을 가릴 때 씀 */
  paperBg: string
  paperBorder: string
  /** 고정할 최상위 문단의 1부터 시작하는 번호. 0이면 고정 없음 */
  stickyBlockIndex: number
  onStickyChange: (index: number) => void
  onChange: (json: Record<string, unknown>) => void
  onReady?: (api: EditorApi) => void
}

export interface EditorApi {
  insertCapture: (opts: {
    text?: string
    imageSrc?: string
    linkCard?: LinkMetadata
  }) => void
  insertDate: () => void
  toggleBold: () => void
  toggleHighlight: () => void
  parseMemoHtml: (html: string) => JSONContent
  toggleTask: () => void
  focusFind: (query: string) => void
  getJSON: () => JSONContent
  getHTML: () => string
  getText: () => string
  getCopyText: () => string
}

interface EditorContextMenu {
  x: number
  y: number
  blockIndex: number
  linkUrl: string | null
}

function openLinkFromEvent(event: MouseEvent | ReactMouseEvent): boolean {
  const href = externalUrlFromTarget(event.target)
  if (!href) return false

  event.preventDefault()
  event.stopPropagation()
  openExternalUrlInBackground(href)
  return true
}

function todayLabel() {
  return new Date().toLocaleDateString('ko-KR')
}

export function MemoEditor({
  content,
  fontSize,
  textColor,
  mutedColor,
  paperBg,
  paperBorder,
  stickyBlockIndex,
  onStickyChange,
  onChange,
  onReady,
}: EditorProps) {
  const composing = useRef(false)
  const spaceStreak = useRef(0)
  const recentLocalSnapshots = useRef<string[]>([])
  const metadataRefreshAttempted = useRef<Set<string>>(new Set())
  const stickyIndexRef = useRef(stickyBlockIndex)
  const onStickyChangeRef = useRef(onStickyChange)
  const [contextMenu, setContextMenu] = useState<EditorContextMenu | null>(null)
  const [pinnedPreview, setPinnedPreview] = useState<string | null>(null)

  useEffect(() => {
    onStickyChangeRef.current = onStickyChange
  }, [onStickyChange])

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        link: false,
        bold: false,
      }),
      Bold.extend({ addKeyboardShortcuts: () => ({}) }),
      Link.configure({
        openOnClick: false,
        autolink: true,
        linkOnPaste: true,
        HTMLAttributes: {
          class: 'memo-link',
        },
      }),
      LinkCard,
      ComplementHighlight,
      ResizableImage,
      TableKit.configure({
        table: false,
      }),
      DeletableTable,
      Placeholder.configure({
        placeholder: '메모를 입력하세요…  23*5=  후 스페이스 두 번으로 계산',
      }),
      TaskList,
      TaskItem.configure({ nested: true }),
    ],
    content: content as JSONContent,
    editorProps: {
      attributes: {
        class: 'memo-editor',
      },
      handleKeyDown: (view, event) => {
        if (composing.current) {
          spaceStreak.current = 0
          return false
        }

        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault()
          editor?.chain().focus().toggleTaskList().run()
          return true
        }

        if (event.key === ';' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault()
          editor?.chain().focus().insertContent(todayLabel()).run()
          return true
        }

        if (event.key === ' ' || event.code === 'Space') {
          spaceStreak.current += 1
          if (spaceStreak.current >= 2) {
            const { from } = view.state.selection
            const textBefore = view.state.doc.textBetween(Math.max(0, from - 200), from, '\n', '\n')
            const hit = tryEvaluateBeforeEquals(textBefore)
            if (hit && editor) {
              event.preventDefault()
              spaceStreak.current = 0
              const spacesAfterEq = textBefore.length - hit.end
              const deleteFrom = from - spacesAfterEq
              editor
                .chain()
                .focus()
                .deleteRange({ from: deleteFrom, to: from })
                .insertContent(hit.result)
                .run()
              return true
            }
          }
          return false
        }

        spaceStreak.current = 0
        return false
      },
      handlePaste: (_view, event) => {
        const html = event.clipboardData?.getData('text/html') ?? ''
        const plain = event.clipboardData?.getData('text/plain') ?? ''
        // HTML 표는 앞뒤 본문까지 TipTap 기본 파서가 보존하도록 그대로 맡깁니다.
        const hasHtmlTable = /<table[\s>]/i.test(html)
        const mixedContent = hasHtmlTable ? null : contentFromPlainTextWithTables(plain)
        if (mixedContent) {
          event.preventDefault()
          editor?.chain().focus().insertContent(mixedContent).run()
          return true
        }

        const items = event.clipboardData?.items
        if (items) {
          for (const item of items) {
            if (item.type.startsWith('image/')) {
              event.preventDefault()
              const file = item.getAsFile()
              if (!file) return true
              void (async () => {
                const buf = await file.arrayBuffer()
                const bytes = new Uint8Array(buf)
                let binary = ''
                bytes.forEach((b) => {
                  binary += String.fromCharCode(b)
                })
                const b64 = btoa(binary)
                const ext = item.type.split('/')[1] || 'png'
                const saved = await invoke<{ path: string; dataUrl: string }>('save_image_bytes', {
                  base64Data: b64,
                  ext,
                })
                editor?.chain().focus().setImage({ src: saved.dataUrl }).run()
              })()
              return true
            }
          }
        }

        // URL만 붙여넣으면 페이지 제목·도메인 카드로 삽입합니다.
        const pasted = event.clipboardData?.getData('text/plain') ?? ''
        const url = extractSingleUrl(pasted)
        if (url) {
          event.preventDefault()
          void (async () => {
            const clipboardTitle = extractClipboardLinkTitle(html, url)
            const linkCard = await resolveLinkMetadata(url, clipboardTitle)
            editor
              ?.chain()
              .focus()
              .insertContent(
                linkCardWithTrailingParagraph({
                  href: linkCard.url,
                  title: linkCard.title,
                  domain: linkCard.domain,
                }),
              )
              .run()
          })()
          return true
        }
        return false
      },
    },
    onUpdate: ({ editor: ed }) => {
      // 문서가 링크 카드로 끝나면 빈 문단을 붙여 아래에 입력할 수 있게 합니다.
      const last = ed.state.doc.lastChild
      if (last?.type.name === 'linkCard') {
        ed.commands.insertContentAt(ed.state.doc.content.size, { type: 'paragraph' })
        return
      }
      const next = ed.getJSON() as Record<string, unknown>
      const snapshot = JSON.stringify(next)
      recentLocalSnapshots.current.push(snapshot)
      if (recentLocalSnapshots.current.length > 32) recentLocalSnapshots.current.shift()
      onChange(next)
    },
  })

  /** 지정한 문단을 본문 스크롤과 분리된 제목 영역에 즉시 복제합니다. */
  const syncPinnedPreview = useCallback(() => {
    if (!editor) return
    const root = editor.view.dom
    const indexToPin = Math.max(0, stickyIndexRef.current) - 1
    const target = indexToPin >= 0 ? (root.children.item(indexToPin) as HTMLElement | null) : null
    const next = target?.outerHTML ?? null
    setPinnedPreview((current) => (current === next ? current : next))
  }, [editor])

  useEffect(() => {
    stickyIndexRef.current = stickyBlockIndex
    syncPinnedPreview()
  }, [stickyBlockIndex, syncPinnedPreview])

  useEffect(() => {
    if (!editor) return
    const rerun = () => {
      requestAnimationFrame(syncPinnedPreview)
    }
    editor.on('update', rerun)
    rerun()
    return () => {
      editor.off('update', rerun)
    }
  }, [editor, syncPinnedPreview])

  useEffect(() => {
    if (!editor) return
    const current = JSON.stringify(editor.getJSON())
    const next = JSON.stringify(content)
    if (current === next) return

    // 저장 응답이나 다른 상태 변경이 과거의 로컬 문서를 되돌려 보내도
    // 편집 DOM을 다시 만들지 않습니다. 특히 한글 조합 중 setContent가
    // 실행되면 커서가 이동하거나 의도하지 않은 문단이 생길 수 있습니다.
    if (recentLocalSnapshots.current.includes(next)) return
    if (editor.isFocused || composing.current) return

    editor.commands.setContent(content as JSONContent, { emitUpdate: false })
    requestAnimationFrame(syncPinnedPreview)
  }, [content, editor, syncPinnedPreview])

  useEffect(() => {
    if (!editor) return
    const el = editor.view.dom
    const onStart = () => {
      composing.current = true
    }
    const onEnd = () => {
      composing.current = false
    }
    el.addEventListener('compositionstart', onStart)
    el.addEventListener('compositionend', onEnd)
    return () => {
      el.removeEventListener('compositionstart', onStart)
      el.removeEventListener('compositionend', onEnd)
    }
  }, [editor])

  useEffect(() => {
    if (!contextMenu) return
    const close = () => setContextMenu(null)
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    window.addEventListener('pointerdown', close)
    window.addEventListener('blur', close)
    window.addEventListener('keydown', closeOnEscape)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('blur', close)
      window.removeEventListener('keydown', closeOnEscape)
    }
  }, [contextMenu])

  useEffect(() => {
    if (!editor || !onReady) return
    const api: EditorApi = {
      insertCapture: ({ text, imageSrc, linkCard }) => {
        const insertLinkCard = (meta: LinkMetadata) => {
          editor
            .chain()
            .focus('end')
            .insertContent(
              linkCardWithTrailingParagraph({
                href: meta.url,
                title: meta.title,
                domain: meta.domain,
              }),
            )
            .run()
        }

        if (linkCard) {
          insertLinkCard(linkCard)
          return
        }
        if (imageSrc) {
          editor
            .chain()
            .focus('end')
            .insertContent({ type: 'image', attrs: { src: imageSrc, width: 280 } })
            .run()
          return
        }
        if (!text) return

        const mixedContent = contentFromPlainTextWithTables(text)
        if (mixedContent) {
          editor.chain().focus('end').insertContent(mixedContent).run()
          return
        }

        const trimmed = text.trim()
        // 단일 URL이면 페이지 제목을 조회한 뒤 카드로 넣습니다.
        if (extractSingleUrl(trimmed)) {
          void resolveLinkMetadata(trimmed).then(insertLinkCard)
          return
        }

        void Promise.all(
          trimmed.split(/\r?\n/).map(async (line): Promise<JSONContent[]> => {
            const lineUrl = extractSingleUrl(line)
            if (lineUrl) {
              const metadata = await resolveLinkMetadata(lineUrl)
              return linkCardWithTrailingParagraph({
                href: metadata.url,
                title: metadata.title,
                domain: metadata.domain,
              })
            }
            return [
              {
                type: 'paragraph',
                content: line ? [{ type: 'text', text: line }] : undefined,
              },
            ]
          }),
        ).then((groups) => {
          const nodes = groups.flat()
          if (nodes.length) editor.chain().focus('end').insertContent(nodes).run()
        })
      },
      insertDate: () => {
        editor.chain().focus().insertContent(todayLabel() + ' ').run()
      },
      toggleBold: () => {
        editor.chain().focus().toggleBold().run()
      },
      toggleHighlight: () => {
        editor.chain().focus().toggleMark('complementHighlight').run()
      },
      parseMemoHtml: (html) => {
        const template = document.createElement('template')
        template.innerHTML = html
        return ProseMirrorDOMParser.fromSchema(editor.schema).parse(template.content).toJSON()
      },
      toggleTask: () => {
        editor.chain().focus().toggleTaskList().run()
      },
      focusFind: (query) => {
        if (!query) return
        const findFn = (
          window as unknown as {
            find?: (
              a: string,
              b: boolean,
              c: boolean,
              d: boolean,
              e: boolean,
              f: boolean,
              g: boolean,
            ) => boolean
          }
        ).find
        findFn?.(query, false, false, true, false, true, false)
      },
      getJSON: () => editor.getJSON(),
      getHTML: () => editor.getHTML(),
      getText: () => editor.getText(),
      getCopyText: () => toPlainText(editor.getJSON()),
    }
    onReady(api)
  }, [editor, onReady])

  useEffect(() => {
    if (!editor) return
    const hrefs: string[] = []
    editor.state.doc.descendants((node) => {
      if (node.type.name !== 'linkCard') return
      const meta: LinkMetadata = {
        url: String(node.attrs.href ?? ''),
        title: String(node.attrs.title ?? ''),
        domain: String(node.attrs.domain ?? ''),
      }
      if (
        meta.url &&
        isGenericLinkTitle(meta) &&
        !metadataRefreshAttempted.current.has(meta.url)
      ) {
        metadataRefreshAttempted.current.add(meta.url)
        hrefs.push(meta.url)
      }
    })
    if (!hrefs.length) return

    void Promise.all(
      hrefs.map(async (href) => [href, await resolveLinkMetadata(href)] as const),
    ).then((results) => {
      const byHref = new Map(results)
      const transaction = editor.state.tr
      editor.state.doc.descendants((node, position) => {
        if (node.type.name !== 'linkCard') return
        const href = String(node.attrs.href ?? '')
        const metadata = byHref.get(href)
        if (!metadata || metadata.title === node.attrs.title) return
        transaction.setNodeMarkup(position, undefined, {
          ...node.attrs,
          title: metadata.title,
          domain: metadata.domain,
        })
      })
      if (transaction.docChanged) editor.view.dispatch(transaction)
    })
  }, [content, editor])

  const clearPinnedParagraph = () => {
    stickyIndexRef.current = 0
    setPinnedPreview(null)
    onStickyChangeRef.current(0)
  }

  const showContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    const linkUrl = externalUrlFromTarget(event.target)
    const position = editor?.view.posAtCoords({ left: event.clientX, top: event.clientY })
    if (!position && !linkUrl) return

    const resolved = position ? editor?.state.doc.resolve(position.pos) : null
    const blockIndex = resolved
      ? Math.min(Math.max(resolved.index(0) + 1, 1), editor?.state.doc.childCount ?? 1)
      : 1
    event.preventDefault()
    event.stopPropagation()
    setContextMenu({
      x: Math.min(event.clientX, window.innerWidth - 210),
      y: Math.min(event.clientY, window.innerHeight - (linkUrl ? 150 : 104)),
      blockIndex,
      linkUrl,
    })
  }

  return (
    <div
      className="memo-editor-shell"
      style={{ display: 'flex', flex: 1, minHeight: 0, flexDirection: 'column' }}
      onClickCapture={(event) => {
        openLinkFromEvent(event)
      }}
      onContextMenuCapture={showContextMenu}
    >
      {pinnedPreview ? (
        <div
          className="memo-pinned-header"
          aria-label="상단 고정 문단"
          style={{ color: textColor, background: paperBg, borderColor: paperBorder }}
        >
          <div className="memo-pinned-toolbar">
            <span>고정 문단</span>
            <button type="button" onClick={clearPinnedParagraph}>
              고정 취소
            </button>
          </div>
          <div
            className="memo-editor memo-pinned-preview"
            dangerouslySetInnerHTML={{ __html: pinnedPreview }}
          />
        </div>
      ) : null}
      <div
        className="memo-scroll-host"
        style={{
          flex: 1,
          minHeight: 0,
          minWidth: 0,
          overflowX: 'hidden',
          overflowY: 'scroll',
          scrollbarGutter: 'stable',
          padding: '10px 14px 20px',
        }}
        onScroll={() => setContextMenu(null)}
      >
        <EditorContent editor={editor} />
      </div>
      {contextMenu ? (
        <div
          className="memo-context-menu"
          role="menu"
          style={{
            left: contextMenu.x,
            top: contextMenu.y,
            color: textColor,
            background: paperBg,
            borderColor: paperBorder,
          }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          {contextMenu.linkUrl ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const linkUrl = contextMenu.linkUrl
                setContextMenu(null)
                if (!linkUrl) return
                void writeText(linkUrl).catch((error: unknown) => {
                  console.error('링크 복사 실패:', error)
                  window.alert(`링크를 복사하지 못했습니다.\n${String(error)}`)
                })
              }}
            >
              링크 복사
            </button>
          ) : null}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              stickyIndexRef.current = contextMenu.blockIndex
              onStickyChangeRef.current(contextMenu.blockIndex)
              setContextMenu(null)
              requestAnimationFrame(syncPinnedPreview)
            }}
          >
            이 문단을 상단 고정
          </button>
          {stickyBlockIndex > 0 ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                clearPinnedParagraph()
                setContextMenu(null)
              }}
            >
              상단 고정 해제
            </button>
          ) : null}
        </div>
      ) : null}
      <style>{`
        .memo-editor {
          outline: none;
          min-height: 100%;
          color: ${textColor};
          font-size: ${fontSize}px;
          line-height: 1.55;
          font-family: "Malgun Gothic", "Segoe UI", sans-serif;
          caret-color: ${textColor};
          overflow-wrap: break-word;
          word-break: normal;
        }
        .memo-editor p { margin: 0 0 0.4em; }
        .memo-pinned-header {
          flex: 0 1 45%;
          display: flex;
          flex-direction: column;
          max-height: 45%;
          padding: 6px 14px;
          overflow: hidden;
          border-bottom: 1px solid ${paperBorder};
          box-shadow: 0 3px 8px rgba(47, 52, 55, 0.08);
        }
        .memo-pinned-toolbar {
          display: flex;
          flex: 0 0 auto;
          align-items: center;
          justify-content: space-between;
          margin-bottom: 4px;
          color: ${mutedColor};
          font-size: 11px;
        }
        .memo-pinned-toolbar button {
          padding: 2px 7px;
          color: inherit;
          font: inherit;
          background: transparent;
          border: 1px solid ${paperBorder};
          border-radius: 5px;
          cursor: pointer;
        }
        .memo-pinned-toolbar button:hover,
        .memo-pinned-toolbar button:focus-visible {
          color: ${textColor};
          background: rgba(127, 127, 127, 0.12);
          outline: none;
        }
        .memo-pinned-preview {
          flex: 1 1 auto;
          min-height: 0;
          overflow: auto;
        }
        .memo-pinned-preview > :first-child {
          margin-top: 0;
        }
        .memo-pinned-preview > :last-child {
          margin-bottom: 0;
        }
        .memo-context-menu {
          position: fixed;
          z-index: 100;
          display: grid;
          min-width: 190px;
          padding: 5px;
          border: 1px solid;
          border-radius: 8px;
          box-shadow: 0 10px 28px rgba(47, 52, 55, 0.2);
        }
        .memo-context-menu button {
          padding: 8px 10px;
          color: inherit;
          font: inherit;
          text-align: left;
          background: transparent;
          border: 0;
          border-radius: 5px;
          cursor: pointer;
        }
        .memo-context-menu button:hover,
        .memo-context-menu button:focus-visible {
          background: rgba(127, 127, 127, 0.14);
          outline: none;
        }
        .memo-editor a.memo-link,
        .memo-editor a {
          color: #1F6C9F;
          text-decoration: underline;
          cursor: pointer;
        }
        .memo-link-card {
          margin: 8px 0;
        }
        .memo-link-card.is-selected .memo-link-card-button {
          outline: 2px solid #1F6C9F;
          outline-offset: 1px;
        }
        .memo-link-card-row {
          display: flex;
          align-items: stretch;
          gap: 2px;
          width: 100%;
        }
        .memo-link-card-button {
          display: flex;
          flex: 1 1 auto;
          min-width: 0;
          flex-direction: column;
          gap: 3px;
          padding: 10px 12px;
          overflow: hidden;
          color: inherit;
          text-align: left;
          background: rgba(255, 255, 255, 0.28);
          border: 1px solid rgba(0, 0, 0, 0.12);
          border-radius: 7px;
          cursor: pointer;
        }
        .memo-link-card-gutter {
          flex: 0 0 1ch;
          align-self: stretch;
          user-select: none;
        }
        .memo-link-card-remove {
          flex: 0 0 auto;
          min-width: 1.6em;
          padding: 0 6px;
          color: ${mutedColor};
          font-size: 1.1em;
          line-height: 1;
          background: transparent;
          border: 1px solid transparent;
          border-radius: 6px;
          cursor: pointer;
          opacity: 0.55;
        }
        .memo-link-card-remove:hover {
          color: inherit;
          background: rgba(0, 0, 0, 0.06);
          opacity: 1;
        }
        .memo-link-card-button:hover {
          background: rgba(255, 255, 255, 0.48);
        }
        .memo-link-card-title {
          width: 100%;
          overflow: hidden;
          font-weight: 600;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .memo-link-card-domain {
          width: 100%;
          overflow: hidden;
          color: ${mutedColor};
          font-size: 0.82em;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .memo-img-wrap {
          display: block;
          margin: 8px 0;
          line-height: 0;
        }
        .memo-img-row {
          display: inline-flex;
          align-items: flex-start;
          gap: 2px;
          max-width: 100%;
        }
        .memo-img-box {
          position: relative;
          display: inline-block;
          max-width: calc(100% - 1.8em);
        }
        .memo-img-box.is-selected {
          outline: 2px solid #1F6C9F;
          outline-offset: 2px;
        }
        .memo-img-handle {
          position: absolute;
          right: 0;
          bottom: 0;
          width: 14px;
          height: 14px;
          cursor: nwse-resize;
          background: #2F3437;
          border: 2px solid #fff;
          border-radius: 2px 0 4px 0;
          opacity: 0.85;
        }
        .memo-img-remove {
          flex: 0 0 auto;
          min-width: 1.6em;
          padding: 0 6px;
          color: ${mutedColor};
          font-size: 1.1em;
          line-height: 1.4;
          background: transparent;
          border: 1px solid transparent;
          border-radius: 6px;
          cursor: pointer;
          opacity: 0.55;
        }
        .memo-img-remove:hover {
          color: inherit;
          background: rgba(0, 0, 0, 0.06);
          opacity: 1;
        }
        .memo-editor table {
          width: 100%;
          margin: 0.5em 0;
          border-collapse: collapse;
          table-layout: fixed;
        }
        .memo-table-wrap {
          position: relative;
          padding-right: 28px;
        }
        .memo-table-remove {
          position: absolute;
          top: 0.5em;
          right: 0;
          min-width: 1.6em;
          padding: 0 6px;
          color: ${mutedColor};
          font-size: 1.1em;
          line-height: 1.4;
          background: transparent;
          border: 1px solid transparent;
          border-radius: 6px;
          cursor: pointer;
          opacity: 0.55;
        }
        .memo-table-remove:hover,
        .memo-table-remove:focus-visible {
          color: ${textColor};
          background: rgba(0, 0, 0, 0.06);
          outline: none;
          opacity: 1;
        }
        .memo-pinned-preview .memo-table-remove {
          display: none;
        }
        .memo-editor th,
        .memo-editor td {
          padding: 4px 6px;
          overflow: hidden;
          font-size: inherit;
          text-align: left;
          vertical-align: top;
          word-break: break-word;
          border: 1px solid rgba(47, 52, 55, 0.28);
        }
        .memo-editor ul[data-type="taskList"] {
          list-style: none;
          padding-left: 0;
        }
        .memo-editor ul[data-type="taskList"] li {
          display: flex;
          align-items: flex-start;
          gap: 8px;
        }
        .memo-editor .is-empty::before {
          color: ${mutedColor};
          content: attr(data-placeholder);
          float: left;
          height: 0;
          pointer-events: none;
        }
      `}</style>
    </div>
  )
}
