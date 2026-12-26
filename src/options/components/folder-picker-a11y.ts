import { normalizeText } from '../../shared/text.js'
import type { FolderPickerTreeOptionViewModel } from './folder-picker-results-types.js'

export const T06_PICKER_TRIGGER_ARIA = '选择目标文件夹'
export const T06_PICKER_SEARCH_ARIA = '搜索文件夹名称或路径'
export const T06_PICKER_CLEAR_SEARCH_ARIA = '清空搜索词并返回输入框'
export const T06_PICKER_TREE_ARIA = '文件夹列表，可用上下方向键切换，左右方向键展开或收起，按回车确认'
export const T06_PICKER_DIALOG_CLOSE_ARIA = '关闭文件夹选择器并返回原位置'
export const T06_PICKER_SR_FILTER_EMPTY = '没有匹配的文件夹，可修改关键词或清空筛选'
export const T06_PICKER_OPTION_DISABLED_REASON_BUSY = '检测或移动操作正在进行'

const TABBABLE_SELECTOR = [
  'a[href]',
  'button',
  'input',
  'select',
  'textarea',
  '[tabindex]:not([tabindex="-1"])'
].join(', ')

export function formatPickerTriggerSelectedAria(target: string): string {
  return `当前已选文件夹：${target}，点击更改`
}

export function formatPickerToggleExpandAria(target: string): string {
  return `展开文件夹「${target}」`
}

export function formatPickerToggleCollapseAria(target: string): string {
  return `收起文件夹「${target}」`
}

export function formatPickerOptionAria(target: string, count: number): string {
  return `${target}，共 ${count} 条书签`
}

export function formatPickerOptionSelectedAria(target: string): string {
  return `${target}（当前已选）`
}

export function formatPickerOptionDisabledAria(target: string, reason: string): string {
  return `${target}（不可选：${reason}）`
}

export function formatPickerNewFolderOptionAria(target: string): string {
  return `新建文件夹「${target}」`
}

export function formatPickerSrFilterResults(count: number): string {
  return `找到 ${count} 个匹配的文件夹`
}

export function formatPickerSrSelected(target: string): string {
  return `已选择文件夹「${target}」`
}

export function formatPickerSrExpanded(target: string, count: number): string {
  return `已展开「${target}」，包含 ${count} 个子文件夹`
}

export function formatPickerSrCollapsed(target: string): string {
  return `已收起「${target}」`
}

export function formatFocusReturnAnnouncement(target: string): string {
  return `已关闭弹窗，焦点返回「${target}」`
}

export function countDirectFolderPickerMatches(
  options: readonly Pick<FolderPickerTreeOptionViewModel, 'id' | 'title' | 'path' | 'folder'>[],
  query: string
): number {
  const normalizedQuery = normalizeText(query)
  if (!normalizedQuery) {
    return 0
  }
  return options.filter((option) => {
    if (!option.id) {
      return false
    }
    const normalizedTitle = normalizeText(option.title || option.folder?.title || '')
    const normalizedPath = normalizeText(option.path || option.folder?.path || '')
    return normalizedTitle.includes(normalizedQuery) || normalizedPath.includes(normalizedQuery)
  }).length
}

export function isOperableTabbableElement(element: HTMLElement): boolean {
  if (!element.isConnected) return false
  if (element.tabIndex < 0) return false
  if (element.matches(':disabled')) return false
  if (element.getAttribute('aria-disabled') === 'true') return false
  if (element.inert || element.closest('[inert], [hidden], [aria-hidden="true"]')) return false
  if (element.getClientRects().length === 0) return false
  return getComputedStyle(element).visibility !== 'hidden'
}

/** Scrolls only the row's own tree so a focused row is visible, never the dialog or page. */
export function revealRowInTree(target: HTMLElement): void {
  const tree = target.closest<HTMLElement>('[role="tree"]')
  if (!tree) return
  const viewport = tree.getBoundingClientRect()
  const row = target.getBoundingClientRect()
  const top = viewport.top + tree.clientTop
  const bottom = top + tree.clientHeight
  const delta = row.top < top ? row.top - top : row.bottom > bottom ? row.bottom - bottom : 0
  if (delta) tree.scrollBy({ top: delta, behavior: 'instant' })
}

export function getOperableTabbableElements(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR)].filter(isOperableTabbableElement)
}

export function handleContainerTabLoop(
  event: {
    key: string
    shiftKey: boolean
    altKey: boolean
    ctrlKey: boolean
    metaKey: boolean
    preventDefault: () => void
  },
  container: HTMLElement | null
): void {
  if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey || !container) {
    return
  }
  const tabbables = getOperableTabbableElements(container)
  event.preventDefault()
  if (!tabbables.length) {
    container.focus({ preventScroll: true })
    return
  }
  const active = document.activeElement
  const currentIndex = active instanceof HTMLElement ? tabbables.indexOf(active) : -1
  if (event.shiftKey) {
    const prevIndex = currentIndex <= 0 ? tabbables.length - 1 : currentIndex - 1
    tabbables[prevIndex].focus({ preventScroll: true })
    return
  }
  const nextIndex = currentIndex < 0 || currentIndex >= tabbables.length - 1 ? 0 : currentIndex + 1
  tabbables[nextIndex].focus({ preventScroll: true })
}
