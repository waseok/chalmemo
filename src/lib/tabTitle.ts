import type { JSONContent } from '@tiptap/react'
import { toPlainText } from './export'
import type { AppState } from './types'

export function automaticTabTitle(content: JSONContent, order: number): string {
  const firstWord = toPlainText(content, true).match(/\S+/u)?.[0]
  return firstWord ?? `메모 ${order + 1}`
}

export function restoreTabTitles(state: AppState): AppState {
  return {
    ...state,
    tabs: state.tabs.map((tab) => {
      if (tab.manualTitle != null) return tab
      // 이전 버전에서 기본 제목을 쓴 탭만 자동 제목으로 전환합니다.
      const manualTitle = !/^메모 \d+$/.test(tab.title)
      return manualTitle
        ? { ...tab, manualTitle }
        : { ...tab, manualTitle, title: automaticTabTitle(tab.content, tab.order) }
    }),
  }
}
