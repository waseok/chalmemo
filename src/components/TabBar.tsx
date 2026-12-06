import { ArrowSquareOut, CaretDown, Palette, Plus, X } from '@phosphor-icons/react'
import { PAPERS, PAPER_COLORS, type PaperColor, type Tab } from '../lib/types'

interface TabBarProps {
  tabs: Tab[]
  activeTabId: string
  onSelect: (id: string) => void
  onAdd: () => void
  onClose: (id: string) => void
  onDetach: (id: string) => void
  onRename: (id: string, title: string) => void
  onColorChange: (id: string, color: PaperColor) => void
  defaultColor: PaperColor
  text: string
  muted: string
  border: string
  detached?: boolean
}

export function TabBar({
  tabs,
  activeTabId,
  onSelect,
  onAdd,
  onClose,
  onDetach,
  onRename,
  onColorChange,
  defaultColor,
  text,
  muted,
  border,
  detached = false,
}: TabBarProps) {
  const sorted = [...tabs]
    .filter((tab) => !detached || tab.id === activeTabId)
    .sort((a, b) => a.order - b.order)

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 2,
        padding: '4px 8px',
        borderBottom: `1px solid ${border}`,
        overflowX: 'auto',
      }}
    >
      {sorted.map((tab) => {
        const active = tab.id === activeTabId
        return (
          <div
            key={tab.id}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '4px 8px',
              borderBottom: active ? `2px solid ${text}` : '2px solid transparent',
              color: active ? text : muted,
              fontSize: 12,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
            onClick={() => onSelect(tab.id)}
            onDoubleClick={() => {
              const next = window.prompt('탭 이름', tab.title)
              if (next != null && next.trim()) onRename(tab.id, next.trim())
            }}
          >
            <span className="tab-title" title={tab.title}>{tab.title}</span>
            <label className="tab-color"
              onClick={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}>
              <Palette size={14} aria-hidden="true" />
              <span aria-hidden="true">색</span>
              <span className="tab-color-swatch" aria-hidden="true" style={{ background: PAPER_COLORS[tab.paperColor ?? defaultColor].bg }} />
              <CaretDown size={9} aria-hidden="true" />
              <select
                aria-label={`${tab.title} 메모지 색`}
                title="메모지 색 변경"
                value={tab.paperColor ?? defaultColor}
                onChange={(event) => onColorChange(tab.id, event.target.value as PaperColor)}
              >
                {PAPERS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
            {!detached ? (
              <button
                type="button"
                title="새창으로 열기"
                onClick={(e) => {
                  e.stopPropagation()
                  onDetach(tab.id)
                }}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: muted,
                  cursor: 'pointer',
                  padding: 0,
                  display: 'inline-flex',
                }}
              >
                <ArrowSquareOut size={12} weight="bold" />
              </button>
            ) : null}
            {!detached && tabs.length > 1 && (
              <button
                type="button"
                title="탭 닫기"
                onClick={(e) => {
                  e.stopPropagation()
                  onClose(tab.id)
                }}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: muted,
                  cursor: 'pointer',
                  padding: 0,
                  display: 'inline-flex',
                }}
              >
                <X size={12} weight="bold" />
              </button>
            )}
          </div>
        )
      })}
      {!detached ? (
        <button
          type="button"
          title="새 탭"
          onClick={onAdd}
          style={{
            background: 'transparent',
            border: 'none',
            color: muted,
            cursor: 'pointer',
            padding: '4px 6px',
            display: 'inline-flex',
          }}
        >
          <Plus size={14} weight="bold" />
        </button>
      ) : null}
    </div>
  )
}
