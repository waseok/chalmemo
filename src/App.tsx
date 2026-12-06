import { invoke } from '@tauri-apps/api/core'
import { getVersion } from '@tauri-apps/api/app'
import { listen } from '@tauri-apps/api/event'
import { WebviewWindow } from '@tauri-apps/api/webviewWindow'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { disable, enable } from '@tauri-apps/plugin-autostart'
import { readImage, readText, writeText } from '@tauri-apps/plugin-clipboard-manager'
import { openUrl } from '@tauri-apps/plugin-opener'
import { FloppyDisk, FloppyDiskBack, FolderOpen } from '@phosphor-icons/react'
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { MemoEditor, type EditorApi } from './components/Editor'
import { FindBar } from './components/FindBar'
import { SettingsPanel } from './components/Settings'
import { TabBar } from './components/TabBar'
import { TitleBar } from './components/TitleBar'
import { exportMd, exportPdf, exportTxt } from './lib/export'
import { openMemoFile, saveMemoFile } from './lib/import'
import { automaticTabTitle, restoreTabTitles } from './lib/tabTitle'
import { extractSingleUrl, resolveLinkMetadata } from './lib/linkMetadata'
import { contentFromPlainTextWithTables } from './lib/tablePaste'
import { isRestorableWindowBounds } from './lib/windowBounds'
import {
  EMPTY_DOC,
  PAPER_HIGHLIGHTS,
  PAPER_COLORS,
  type AppState,
  type PasteRequest,
  type PaperColor,
  type Settings,
  type Tab,
} from './lib/types'
import './App.css'

function uid() {
  return crypto.randomUUID()
}

const CURRENT_WINDOW_LABEL = (() => {
  try {
    return getCurrentWindow().label
  } catch {
    return 'main'
  }
})()
const DETACHED_TAB_ID = CURRENT_WINDOW_LABEL.startsWith('memo-')
  ? CURRENT_WINDOW_LABEL.slice('memo-'.length)
  : null

function logDetachedWindowStage(stage: string, label: string, detail?: string) {
  void invoke('log_detached_window_stage', { stage, label, detail: detail ?? null })
}

async function openDetachedWindow(tab: Tab, alwaysOnTop: boolean) {
  const label = `memo-${tab.id}`
  logDetachedWindowStage('requested', label)

  const existing = await WebviewWindow.getByLabel(label)
  if (existing) {
    await existing.show()
    await existing.unminimize()
    await existing.setFocus()
    logDetachedWindowStage('focused-existing', label)
    return
  }

  const detached = new WebviewWindow(label, {
    url: 'index.html',
    title: `찰메모 · ${tab.title}`,
    width: 380,
    height: 520,
    minWidth: 280,
    minHeight: 320,
    decorations: false,
    resizable: true,
    alwaysOnTop,
    skipTaskbar: false,
    focus: true,
  })

  await new Promise<void>((resolve, reject) => {
    let settled = false
    const finish = (callback: () => void) => {
      if (settled) return
      settled = true
      window.clearTimeout(timeout)
      callback()
    }
    const timeout = window.setTimeout(() => {
      finish(() => {
        const message = '새창 생성이 15초 안에 완료되지 않았습니다.'
        logDetachedWindowStage('timeout', label, message)
        reject(new Error(message))
      })
    }, 15_000)

    void detached.once('tauri://created', () => {
      finish(() => {
        logDetachedWindowStage('created', label)
        resolve()
      })
    })
    void detached.once<string>('tauri://error', (event) => {
      finish(() => {
        const message = String(event.payload)
        logDetachedWindowStage('error', label, message)
        reject(new Error(message))
      })
    })
  })
}

export default function App() {
  const [state, setState] = useState<AppState | null>(null)
  const [bootError, setBootError] = useState('')
  const [showSettings, setShowSettings] = useState(false)
  const [showFind, setShowFind] = useState(false)
  const [showExport, setShowExport] = useState(false)
  const [fileStatus, setFileStatus] = useState<{ tabId: string; message: string } | null>(null)
  const [fileBusy, setFileBusy] = useState(false)
  const fileBusyRef = useRef(false)
  const [actionError, setActionError] = useState('')
  const [editorReady, setEditorReady] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [charCount, setCharCount] = useState(0)
  const [copied, setCopied] = useState(false)
  const [appVersion, setAppVersion] = useState('')
  const [updateInfo, setUpdateInfo] = useState<{
    available: boolean
    latestVersion: string
    notes: string
    downloadUrl?: string | null
  } | null>(null)
  const [updating, setUpdating] = useState(false)
  const [updateError, setUpdateError] = useState<string | null>(null)
  const [detachedWindowError, setDetachedWindowError] = useState<string | null>(null)
  const editorApi = useRef<EditorApi | null>(null)
  const saveTimer = useRef<number | null>(null)
  const tabSaveTimers = useRef(new Map<string, number>())
  const stateRef = useRef<AppState | null>(null)

  useEffect(() => {
    void getVersion().then(setAppVersion).catch(() => setAppVersion('개발 빌드'))
  }, [])

  useEffect(() => {
    stateRef.current = state
  }, [state])

  const persist = useCallback((next: AppState) => {
    stateRef.current = next
    setState(next)
    if (saveTimer.current) window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => {
      void invoke('save_app_state', { data: next })
    }, 400)
  }, [])

  const persistTab = useCallback((tab: Tab) => {
    const current = stateRef.current
    if (!current || !current.tabs.some((item) => item.id === tab.id)) return
    const next = {
      ...current,
      tabs: current.tabs.map((item) => (item.id === tab.id ? tab : item)),
    }
    stateRef.current = next
    setState(next)
    window.clearTimeout(tabSaveTimers.current.get(tab.id))
    tabSaveTimers.current.set(tab.id, window.setTimeout(() => {
      tabSaveTimers.current.delete(tab.id)
      if (!stateRef.current?.tabs.some((item) => item.id === tab.id)) return
      void invoke('save_tab_state', { tab }).catch((error) => setActionError(String(error)))
    }, 400))
  }, [])

  useEffect(() => {
    void (async () => {
      try {
        const loaded = restoreTabTitles(await invoke<AppState>('load_app_state'))
        stateRef.current = loaded
        setState(loaded)
        if (DETACHED_TAB_ID) return
        if (await invoke<boolean>('detached_window_smoke_test')) {
          const smokeTab =
            loaded.tabs.find((tab) => tab.id === loaded.activeTabId) ?? loaded.tabs[0]
          if (smokeTab) await openDetachedWindow(smokeTab, loaded.settings.alwaysOnTop)
        }
        // 서명되지 않은 앱이 시작하자마자 인터넷에 접속하면 V3 같은 보안
        // 프로그램이 실행을 가로막을 수 있습니다. 업데이트는 설정에서
        // 사용자가 「지금 확인」을 눌렀을 때만 조회합니다.
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (!stateRef.current) setBootError(message)
      }
    })()
  }, [])

  useEffect(() => {
    let alive = true
    let unlisten: (() => void) | undefined
    void listen<{ sourceWindowLabel: string; state: AppState }>('app-state-changed', (event) => {
      if (!alive) return
      // 저장을 요청한 창은 이미 최신 상태입니다. 같은 내용을 400ms 뒤 다시
      // 주입하면 IME 조합과 커서가 흔들릴 수 있으므로 다른 창의 변경만 받습니다.
      if (event.payload.sourceWindowLabel === CURRENT_WINDOW_LABEL) return
      const next = restoreTabTitles(event.payload.state)
      stateRef.current = next
      setState(next)
    }).then((fn) => {
      if (!alive) fn()
      else unlisten = fn
    })
    return () => {
      alive = false
      unlisten?.()
    }
  }, [])

  const viewTabId = DETACHED_TAB_ID ?? state?.activeTabId
  const activeTab = useMemo(
    () =>
      state?.tabs.find((tab) => tab.id === viewTabId) ??
      (DETACHED_TAB_ID ? undefined : state?.tabs[0]),
    [state, viewTabId],
  )
  const currentPaperColor = activeTab?.paperColor ?? state?.settings.paperColor ?? 'yellow'
  const paper = PAPER_COLORS[currentPaperColor]

  const updateSettings = async (partial: Partial<Settings>) => {
    if (partial.autostart !== undefined && !import.meta.env.DEV) {
      try {
        if (partial.autostart) await enable()
        else await disable()
      } catch (error) {
        setShowSettings(false)
        setActionError(`Windows 시작 설정을 변경하지 못했습니다. ${String(error)}`)
        return
      }
    }
    const current = stateRef.current
    if (!current) return
    const settings = { ...current.settings, ...partial }
    const next = { ...current, settings }
    persist(next)

    if (partial.alwaysOnTop !== undefined) {
      await invoke('set_always_on_top', { enabled: settings.alwaysOnTop })
    }
    if (partial.opacity !== undefined) {
      await invoke('set_window_opacity', { opacity: settings.opacity })
    }
  }

  const updateTabContent = useCallback((content: Record<string, unknown>) => {
    const current = stateRef.current
    if (!current) return
    const tab = current.tabs.find((item) => item.id === (DETACHED_TAB_ID ?? current.activeTabId))
    if (!tab) return
    const title = tab.manualTitle ? tab.title : automaticTabTitle(content, tab.order)
    persistTab({ ...tab, content, title })
    const text = editorApi.current?.getText() ?? ''
    setCharCount(text.replace(/\s/g, '').length)
  }, [persistTab])

  const addTab = () => {
    if (!state) return
    const tab: Tab = {
      id: uid(),
      title: `메모 ${state.tabs.length + 1}`,
      manualTitle: false,
      content: EMPTY_DOC,
      order: state.tabs.length,
      paperColor: activeTab?.paperColor ?? state.settings.paperColor,
      stickyBlockIndex: 0,
    }
    persist({ ...state, tabs: [...state.tabs, tab], activeTabId: tab.id })
  }

  const importMemo = async () => {
    if (fileBusyRef.current) return
    fileBusyRef.current = true
    setFileBusy(true)
    setActionError('')
    setFileStatus(null)
    try {
      const file = await openMemoFile()
      if (!file) return
      const current = stateRef.current
      const editor = editorApi.current
      if (!current || !editor) throw new Error('편집기가 준비된 뒤 다시 시도하세요.')
      const content = file.html !== undefined ? editor.parseMemoHtml(file.html) : file.content
      const order = current.tabs.length
      const tab: Tab = {
        id: uid(),
        title: automaticTabTitle(content, order),
        manualTitle: false,
        filePath: file.path,
        content,
        order,
        paperColor: current.tabs.find((item) => item.id === current.activeTabId)?.paperColor ?? current.settings.paperColor,
        stickyBlockIndex: 0,
      }
      persist({ ...current, tabs: [...current.tabs, tab], activeTabId: tab.id })
    } catch (error) {
      setActionError(`파일을 불러오지 못했습니다. ${String(error)}`)
    } finally {
      fileBusyRef.current = false
      setFileBusy(false)
    }
  }

  const saveMemo = async (saveAs = false) => {
    const current = stateRef.current
    const tab = current?.tabs.find((item) => item.id === (DETACHED_TAB_ID ?? current.activeTabId))
    const editor = editorApi.current
    if (!tab || !editor || fileBusyRef.current) return
    fileBusyRef.current = true
    setFileBusy(true)
    setActionError('')
    setFileStatus(null)
    try {
      const path = await saveMemoFile(tab.title, editor.getJSON(), editor.getHTML(), tab.filePath, saveAs)
      if (!path) return
      const latest = stateRef.current?.tabs.find((item) => item.id === tab.id)
      if (latest && latest.filePath !== path) persistTab({ ...latest, filePath: path })
      setFileStatus({ tabId: tab.id, message: `${path.split(/[\\/]/).pop()} 저장됨` })
    } catch (error) {
      setActionError(`파일을 저장하지 못했습니다. ${String(error)}`)
    } finally {
      fileBusyRef.current = false
      setFileBusy(false)
    }
  }

  const changePaperColor = (id: string, paperColor: PaperColor) => {
    const tab = stateRef.current?.tabs.find((item) => item.id === id)
    if (tab) persistTab({ ...tab, paperColor })
  }

  const closeTab = (id: string) => {
    if (!state || state.tabs.length <= 1) return
    const target = state.tabs.find((tab) => tab.id === id)
    if (!target || !window.confirm(`“${target.title}” 탭을 삭제할까요?\n삭제한 메모는 되돌릴 수 없습니다.`)) {
      return
    }
    const tabs = state.tabs.filter((t) => t.id !== id).map((t, i) => ({ ...t, order: i }))
    const activeTabId = state.activeTabId === id ? tabs[0].id : state.activeTabId
    persist({ ...state, tabs, activeTabId })
  }

  const setStickyBlockIndex = useCallback((index: number) => {
    const current = stateRef.current
    if (!current) return
    const tab = current.tabs.find((item) => item.id === (DETACHED_TAB_ID ?? current.activeTabId))
    if (!tab) return
    persistTab({ ...tab, stickyBlockIndex: Math.max(0, index) })
  }, [persistTab])

  const handlePasteToMemo = useCallback(async (_unused?: boolean, payload?: PasteRequest) => {
    try {
      const insertText = async (text: string) => {
        const url = extractSingleUrl(text)
        if (url) {
          const linkCard = await resolveLinkMetadata(url)
          editorApi.current?.insertCapture({ linkCard })
        } else {
          editorApi.current?.insertCapture({ text })
        }
      }

      // Rust에서 이미 캡처한 내용이 있으면 그걸 씁니다 (스테일 클립보드 방지)
      if (payload?.error) {
        setActionError(payload.error)
        return
      }
      if (payload?.contentKind === 'text' && payload.text?.trim()) {
        await insertText(payload.text)
        return
      }
      if (payload?.contentKind === 'image' && payload.imageBase64) {
        const saved = await invoke<{ path: string; dataUrl: string }>('save_image_bytes', {
          base64Data: payload.imageBase64,
          ext: 'png',
        })
        editorApi.current?.insertCapture({ imageSrc: saved.dataUrl })
        return
      }

      // 창의「붙여넣기」버튼: 텍스트 우선, 없으면 이미지
      try {
        const text = await readText()
        if (text?.trim()) {
          const looksHtml =
            text.trim().startsWith('<html') || text.trim().startsWith('<!--StartFragment')
          const isTable = Boolean(contentFromPlainTextWithTables(text))
          if (!looksHtml || isTable) {
            await insertText(text)
            return
          }
        }
      } catch {
        /* 텍스트 없음 */
      }

      try {
        const img = await readImage()
        const rgba = await img.rgba()
        const size = await img.size()
        const canvas = document.createElement('canvas')
        canvas.width = size.width
        canvas.height = size.height
        const ctx = canvas.getContext('2d')
        if (ctx) {
          ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), size.width, size.height), 0, 0)
          const dataUrl = canvas.toDataURL('image/png')
          const saved = await invoke<{ path: string; dataUrl: string }>('save_image_bytes', {
            base64Data: dataUrl,
            ext: 'png',
          })
          editorApi.current?.insertCapture({ imageSrc: saved.dataUrl })
        }
      } catch {
        /* 이미지 없음 */
      }
    } catch (err) {
      setActionError(`내용을 넣지 못했습니다. ${String(err)}`)
    }
  }, [])

  const handlePasteRef = useRef(handlePasteToMemo)
  handlePasteRef.current = handlePasteToMemo

  // 편집기가 준비되기 전에 들어온 요청도 백엔드 큐에서 받아 처리합니다.
  useEffect(() => {
    if (DETACHED_TAB_ID || !editorReady) return
    let alive = true
    let unlisten: (() => void) | undefined
    let pending = Promise.resolve()
    const drain = () => {
      pending = pending.then(async () => {
        if (!alive) return
        const requests = await invoke<PasteRequest[]>('take_pending_pastes')
        for (const request of requests) await handlePasteRef.current(undefined, request)
      }).catch((error) => setActionError(String(error)))
    }
    void listen('memo-paste-request', drain).then((fn) => {
      if (!alive) {
        fn()
        return
      }
      unlisten = fn
      drain()
    }).catch((error) => setActionError(String(error)))
    return () => {
      alive = false
      unlisten?.()
    }
  }, [editorReady])

  // 앱 단축키
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!state || e.isComposing || e.defaultPrevented) return
      const alt = e.altKey && !e.ctrlKey && !e.metaKey
      const ctrl = e.ctrlKey && !e.altKey && !e.metaKey
      if (alt && e.code === 'KeyB' && !showSettings) {
        e.preventDefault()
        if (!e.repeat && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)) {
          if (e.shiftKey) editorApi.current?.toggleBold()
          else editorApi.current?.toggleHighlight()
        }
        return
      }
      if (!e.shiftKey && ((alt && (e.code === 'KeyS' || e.code === 'KeyV')) || (ctrl && e.code === 'KeyS'))) {
        e.preventDefault()
        if (!e.repeat) void saveMemo(alt && e.code === 'KeyV')
        return
      }
      if (DETACHED_TAB_ID && e.ctrlKey && e.key.toLowerCase() === 'w') {
        e.preventDefault()
        void getCurrentWindow().close()
        return
      }
      if (e.ctrlKey && e.key.toLowerCase() === 'n') {
        e.preventDefault()
        addTab()
      }
      if (e.ctrlKey && e.key.toLowerCase() === 'w') {
        e.preventDefault()
        closeTab(DETACHED_TAB_ID ?? state.activeTabId)
      }
      if (e.ctrlKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        setShowFind(true)
      }
      if (!DETACHED_TAB_ID && e.ctrlKey && e.key === 'Tab') {
        e.preventDefault()
        const sorted = [...state.tabs].sort((a, b) => a.order - b.order)
        const idx = sorted.findIndex((t) => t.id === state.activeTabId)
        const next = sorted[(idx + 1) % sorted.length]
        persist({ ...state, activeTabId: next.id })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, showSettings])

  // 창 위치/크기 저장
  useEffect(() => {
    if (DETACHED_TAB_ID) return
    const win = getCurrentWindow()
    let timer: number | null = null
    const saveBounds = async () => {
      if (!stateRef.current) return
      try {
        const pos = await win.outerPosition()
        const size = await win.outerSize()
        const factor = await win.scaleFactor()
        const bounds = {
          x: Math.round(pos.x / factor),
          y: Math.round(pos.y / factor),
          width: Math.round(size.width / factor),
          height: Math.round(size.height / factor),
        }
        if (!isRestorableWindowBounds(bounds)) return
        const next: AppState = {
          ...stateRef.current,
          window: bounds,
        }
        persist(next)
      } catch {
        /* ignore */
      }
    }
    const unsubs = Promise.all([
      win.onMoved(() => {
        if (timer) window.clearTimeout(timer)
        timer = window.setTimeout(() => void saveBounds(), 500)
      }),
      win.onResized(() => {
        if (timer) window.clearTimeout(timer)
        timer = window.setTimeout(() => void saveBounds(), 500)
      }),
    ])
    return () => {
      void unsubs.then((fns) => fns.forEach((u) => u()))
    }
  }, [persist])

  useEffect(() => {
    if (DETACHED_TAB_ID && state && !state.tabs.some((tab) => tab.id === DETACHED_TAB_ID)) {
      void getCurrentWindow().close()
    }
  }, [state])

  useEffect(() => {
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey || !stateRef.current) return
      event.preventDefault()
      const current = stateRef.current.settings.fontSize
      const next = Math.min(36, Math.max(10, current + (event.deltaY < 0 ? 1 : -1)))
      if (next === current) return
      persist({
        ...stateRef.current,
        settings: { ...stateRef.current.settings, fontSize: next },
      })
    }
    window.addEventListener('wheel', onWheel, { passive: false })
    return () => window.removeEventListener('wheel', onWheel)
  }, [persist])

  if (!state || !activeTab) {
    return (
      <div className="boot" style={{ background: '#FBF3DB', color: '#2F3437' }}>
        {bootError ? `메모를 불러오지 못했습니다: ${bootError}` : '불러오는 중…'}
      </div>
    )
  }

  return (
    <div
      className="app-shell"
      style={{
        background: paper.bg,
        color: paper.text,
        opacity: state.settings.opacity,
        '--memo-border': paper.border,
        '--memo-highlight': PAPER_HIGHLIGHTS[currentPaperColor],
        '--memo-highlight-text': '#171824',
      } as CSSProperties}
    >
      <TitleBar
        alwaysOnTop={state.settings.alwaysOnTop}
        muted={paper.muted}
        text={paper.text}
        border={paper.border}
        onTogglePin={() => void updateSettings({ alwaysOnTop: !state.settings.alwaysOnTop })}
        onOpenSettings={() => setShowSettings(true)}
        onFind={() => setShowFind(true)}
        onExportMenu={() => setShowExport((v) => !v)}
        onPasteToMemo={() => void handlePasteToMemo()}
        onCopyAll={() => {
          const body = editorApi.current?.getCopyText?.() ?? editorApi.current?.getText() ?? ''
          const text = [activeTab.title, body].filter(Boolean).join('\n\n')
          void writeText(text).then(() => {
            setCopied(true)
            window.setTimeout(() => setCopied(false), 1500)
          })
        }}
        onInsertDate={() => editorApi.current?.insertDate()}
        onToggleBold={() => editorApi.current?.toggleBold()}
        onToggleHighlight={() => editorApi.current?.toggleHighlight()}
        onMinimize={() => void getCurrentWindow().hide()}
        onToggleMaximize={() => void getCurrentWindow().toggleMaximize()}
        onClose={() =>
          void (DETACHED_TAB_ID ? getCurrentWindow().close() : getCurrentWindow().hide())
        }
      />

      <div className="file-actions" role="group" aria-label="메모 파일">
        {!DETACHED_TAB_ID && <button type="button" className="chip" disabled={fileBusy} onClick={() => void importMemo()}>
          <FolderOpen size={14} aria-hidden="true" /> 불러오기
        </button>}
        <button type="button" className="chip" title="저장 (Ctrl+S / Alt+S)" disabled={fileBusy} onClick={() => void saveMemo()}>
          <FloppyDisk size={14} aria-hidden="true" /> 저장
        </button>
        <button type="button" className="chip" title="다른 이름으로 저장 (Alt+V)" disabled={fileBusy} onClick={() => void saveMemo(true)}>
          <FloppyDiskBack size={14} aria-hidden="true" /> 다른 이름으로 저장
        </button>
      </div>

      {!DETACHED_TAB_ID && updateInfo?.available && (
        <div
          style={{
            display: 'flex',
            gap: 8,
            alignItems: 'center',
            padding: '6px 10px',
            borderBottom: `1px solid ${paper.border}`,
            fontSize: 12,
          }}
        >
          <span style={{ flex: 1 }}>
            새 버전 {updateInfo.latestVersion}이 있습니다.
            {updateError ? ` (${updateError})` : ''}
          </span>
          <button
            type="button"
            className="chip"
            disabled={updating}
            onClick={() => {
              if (!updateInfo.downloadUrl) return
              setUpdating(true)
              setUpdateError(null)
              void invoke('install_app_update', { url: updateInfo.downloadUrl }).catch((err) => {
                setUpdating(false)
                setUpdateError(err instanceof Error ? err.message : String(err))
              })
            }}
          >
            {updating ? '받는 중…' : '업데이트'}
          </button>
          {updateInfo.downloadUrl ? (
            <button
              type="button"
              className="chip"
              onClick={() => {
                if (updateInfo.downloadUrl) void openUrl(updateInfo.downloadUrl)
              }}
            >
              브라우저에서 받기
            </button>
          ) : null}
          <button type="button" className="chip" onClick={() => setUpdateInfo(null)}>
            나중에
          </button>
        </div>
      )}

      {showExport && (
        <div
          style={{
            display: 'flex',
            gap: 6,
            padding: '6px 10px',
            borderBottom: `1px solid ${paper.border}`,
            fontSize: 12,
          }}
        >
          <button type="button" className="chip" title="TXT 내보내기" onClick={() => void exportTxt(activeTab.title, activeTab.content as never)}>
            TXT
          </button>
          <button type="button" className="chip" onClick={() => void exportMd(activeTab.title, activeTab.content as never)}>
            MD
          </button>
          <button type="button" className="chip" onClick={() => exportPdf()}>
            PDF
          </button>
          <button type="button" className="chip" onClick={() => setShowExport(false)}>
            닫기
          </button>
        </div>
      )}

      <TabBar
        tabs={state.tabs}
        activeTabId={activeTab.id}
        text={paper.text}
        muted={paper.muted}
        border={paper.border}
        detached={Boolean(DETACHED_TAB_ID)}
        defaultColor={state.settings.paperColor}
        onColorChange={changePaperColor}
        onSelect={(id) => {
          if (!DETACHED_TAB_ID) persist({ ...state, activeTabId: id })
        }}
        onAdd={addTab}
        onClose={closeTab}
        onDetach={(id) => {
          const tab = state.tabs.find((item) => item.id === id)
          if (!tab) return
          setDetachedWindowError(null)
          void openDetachedWindow(tab, state.settings.alwaysOnTop).catch((error) => {
            setDetachedWindowError(error instanceof Error ? error.message : String(error))
          })
        }}
        onRename={(id, title) => {
          const tab = stateRef.current?.tabs.find((item) => item.id === id)
          if (tab) persistTab({ ...tab, title, manualTitle: true })
        }}
      />

      {(actionError || detachedWindowError) && (
        <div
          style={{
            display: 'flex',
            gap: 8,
            alignItems: 'center',
            padding: '6px 10px',
            borderBottom: `1px solid ${paper.border}`,
            color: '#9f2d20',
            fontSize: 12,
          }}
        >
          <span role="alert" style={{ flex: 1 }}>{actionError || detachedWindowError}</span>
          <button type="button" className="chip" onClick={() => { setActionError(''); setDetachedWindowError(null) }}>
            닫기
          </button>
        </div>
      )}

      {showFind && (
        <FindBar
          query={findQuery}
          onChange={setFindQuery}
          onFind={() => editorApi.current?.focusFind(findQuery)}
          onClose={() => setShowFind(false)}
          text={paper.text}
          muted={paper.muted}
          border={paper.border}
          bg={paper.bg}
        />
      )}

      <MemoEditor
        key={activeTab.id}
        content={activeTab.content}
        fontSize={state.settings.fontSize}
        textColor={paper.text}
        mutedColor={paper.muted}
        paperBg={paper.bg}
        paperBorder={paper.border}
        stickyBlockIndex={activeTab.stickyBlockIndex ?? 0}
        onStickyChange={setStickyBlockIndex}
        onChange={updateTabContent}
        onReady={(api) => {
          editorApi.current = api
          setEditorReady(true)
          setCharCount(api.getText().replace(/\s/g, '').length)
        }}
      />

      <footer
        style={{
          padding: '4px 12px',
          borderTop: `1px solid ${paper.border}`,
          fontSize: 11,
          color: paper.muted,
          display: 'flex',
          justifyContent: 'space-between',
        }}
      >
        <span role="status" title={activeTab.filePath ?? undefined}>
          {copied
            ? '복사됨'
            : fileStatus?.tabId === activeTab.id ? fileStatus.message : `${charCount}자${(activeTab.stickyBlockIndex ?? 0) > 0 ? ` · ${activeTab.stickyBlockIndex}번째 문단 고정` : ''}`}
        </span>
        <span>{state.settings.alwaysOnTop ? '항상 위' : '일반'}</span>
      </footer>

      {showSettings && (
        <SettingsPanel
          appVersion={appVersion}
          settings={state.settings}
          currentPaperColor={currentPaperColor}
          text={paper.text}
          muted={paper.muted}
          border={paper.border}
          bg={paper.bg}
          onChange={(p) => void updateSettings(p)}
          onPaperColorChange={(color) => changePaperColor(activeTab.id, color)}
          onClose={() => setShowSettings(false)}
          onCheckUpdate={async () => {
            const info = await invoke<{
              available: boolean
              currentVersion: string
              latestVersion: string
              notes: string
              downloadUrl?: string | null
            }>('check_app_update')
            if (info.available) {
              setUpdateInfo(info)
              setShowSettings(false)
              return `새 버전 ${info.latestVersion}이 있습니다.`
            }
            return `이미 최신입니다. (현재 ${info.currentVersion}, GitHub ${info.latestVersion})`
          }}
        />
      )}
    </div>
  )
}
