import { createUiViewStoreSlice, useUiViewStoreSlice } from '../../shared/ui-view-store.js'
import type { ReactNode } from 'react'

export interface OptionsChannelToastItem {
  action?: string
  actionLabel?: ReactNode
  actions?: ReactNode
  countdownMs?: number
  description: ReactNode
  id: string
  priority?: 'high' | 'low'
  timeout?: number
  title?: ReactNode
  type?: string
}

export interface OptionsUndoToastView {
  actionLabel?: string
  busy: boolean
  detail: string
  id: string
  restored?: boolean
  title: string
  tone: 'success' | 'error'
  undoable: boolean
}

const RESTORED_CONFIRM_MS = 1400

let sequence = 0
let undoHandler: (() => Promise<void> | void) | null = null
let actionHandler: (() => Promise<void> | void) | null = null
let restoredDismissTimer = 0
const undoToastStore = createUiViewStoreSlice<OptionsUndoToastView | null>('options', 'undo-toast', null)
const channelToastsStore = createUiViewStoreSlice<Record<string, OptionsChannelToastItem[]>>('options', 'toast-channels', {})
const toastHostCountStore = createUiViewStoreSlice<number>('options', 'toast-host-count', 0)

function clearRestoredTimer(): void {
  if (restoredDismissTimer) {
    window.clearTimeout(restoredDismissTimer)
    restoredDismissTimer = 0
  }
}

export function showOptionsUndoToast({
  actionLabel,
  detail = '',
  onAction,
  onUndo,
  title,
  tone = 'success'
}: {
  actionLabel?: string
  detail?: string
  onAction?: () => Promise<void> | void
  onUndo?: () => Promise<void> | void
  title: string
  tone?: 'success' | 'error'
}): void {
  clearRestoredTimer()
  undoHandler = onUndo || null
  actionHandler = onAction || null
  sequence += 1
  undoToastStore.setState({
    ...(actionLabel && onAction ? { actionLabel } : {}),
    busy: false,
    detail,
    id: `options-undo-${sequence}`,
    title,
    tone,
    undoable: Boolean(onUndo)
  })
}

export function dismissOptionsUndoToast(): void {
  clearRestoredTimer()
  undoHandler = null
  actionHandler = null
  undoToastStore.setState(null)
}

export async function dispatchOptionsToastAction(expectedId: string): Promise<void> {
  const handler = actionHandler
  const view = undoToastStore.getState()
  if (!handler || !view || view.busy || view.id !== expectedId) return
  clearRestoredTimer()
  actionHandler = null
  undoHandler = null
  undoToastStore.setState(null)
  await handler()
}

export async function dispatchOptionsUndo(expectedId: string): Promise<void> {
  const handler = undoHandler
  const view = undoToastStore.getState()
  if (!handler || !view || view.busy || view.id !== expectedId) return
  clearRestoredTimer()
  undoHandler = null
  undoToastStore.setState({ ...view, busy: true })
  let succeeded = false
  try {
    await handler()
    succeeded = true
  } finally {
    const current = undoToastStore.getState()
    if (current?.id === view.id) {
      if (succeeded) {
        undoToastStore.setState({
          ...current,
          busy: false,
          restored: true,
          undoable: false,
          title: '已恢复',
          detail: ''
        })
        restoredDismissTimer = window.setTimeout(() => {
          restoredDismissTimer = 0
          if (undoToastStore.getState()?.id === view.id) {
            undoToastStore.setState(null)
          }
        }, RESTORED_CONFIRM_MS)
      } else {
        undoToastStore.setState(null)
      }
    }
  }
}

export function useOptionsUndoToastView(): OptionsUndoToastView | null {
  return useUiViewStoreSlice(undoToastStore)
}

export function publishOptionsToastChannel(channel: string, items: OptionsChannelToastItem[]): void {
  const current = channelToastsStore.getState()
  if (!items.length) {
    if (!(channel in current)) return
    const next = { ...current }
    delete next[channel]
    channelToastsStore.setState(next)
    return
  }
  channelToastsStore.setState({ ...current, [channel]: items })
}

export function useOptionsChannelToasts(): OptionsChannelToastItem[] {
  const channels = useUiViewStoreSlice(channelToastsStore)
  return Object.values(channels).flat()
}

export function registerOptionsToastHost(): () => void {
  toastHostCountStore.setState(toastHostCountStore.getState() + 1)
  return () => {
    toastHostCountStore.setState(Math.max(0, toastHostCountStore.getState() - 1))
  }
}

export function useHasOptionsToastHost(): boolean {
  return useUiViewStoreSlice(toastHostCountStore) > 0
}

export function useOptionsHasActiveToast(): boolean {
  const undoView = useOptionsUndoToastView()
  const channelItems = useOptionsChannelToasts()
  return Boolean(undoView) || channelItems.length > 0
}
