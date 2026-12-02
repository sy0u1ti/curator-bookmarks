import { readBoxRect, type BoxRect } from '../ui/motion/continuity'

interface PendingTitleSource {
  rect: BoxRect
  timestamp: number
}

const TITLE_SOURCE_MAX_AGE_MS = 1200

let pendingSource: PendingTitleSource | null = null

export function captureOptionsNavigationSource(element: Element | null | undefined): void {
  const rect = readBoxRect(element)
  if (!rect) {
    pendingSource = null
    return
  }
  pendingSource = {
    rect,
    timestamp: Date.now()
  }
}

export function consumeOptionsNavigationSource(): BoxRect | null {
  const current = pendingSource
  pendingSource = null
  if (!current) return null
  if (Date.now() - current.timestamp > TITLE_SOURCE_MAX_AGE_MS) {
    return null
  }
  return current.rect
}
