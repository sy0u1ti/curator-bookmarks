import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { cx } from '../../ui/base/utils'
import {
  SIDEPANEL_FOLDER_HEIGHT_MIN,
  clampSidepanelFolderHeight,
  getSidepanelFolderMaxHeight
} from '../../shared/popup-preferences'

const KEYBOARD_STEP_PX = 24

export function SidepanelFolderSplitter({
  collapsed,
  currentHeight,
  folderPaneRef,
  onDraggingChange,
  onHeightCommit,
  onHeightPreview
}: {
  collapsed: boolean
  currentHeight: number | null
  folderPaneRef: RefObject<HTMLElement | null>
  onDraggingChange?: (dragging: boolean) => void
  onHeightCommit: (height: number | null) => void
  onHeightPreview: (height: number | null | undefined) => void
}) {
  const [dragging, setDragging] = useState(false)
  const dragSessionRef = useRef<{
    pointerId: number
    startY: number
    startHeight: number
    latestHeight: number
  } | null>(null)
  const onCommitRef = useRef(onHeightCommit)
  onCommitRef.current = onHeightCommit
  const onPreviewRef = useRef(onHeightPreview)
  onPreviewRef.current = onHeightPreview
  const onDraggingChangeRef = useRef(onDraggingChange)
  onDraggingChangeRef.current = onDraggingChange

  const getCurrentPaneHeight = useCallback(() => {
    const measured = folderPaneRef.current?.getBoundingClientRect().height
    if (typeof measured === 'number' && measured > 0) {
      return Math.round(measured)
    }
    return currentHeight ?? 240
  }, [currentHeight, folderPaneRef])

  const finishDrag = useCallback((commit: boolean) => {
    const session = dragSessionRef.current
    if (!session) {
      return
    }
    dragSessionRef.current = null
    setDragging(false)
    onDraggingChangeRef.current?.(false)
    if (commit) {
      onCommitRef.current(session.latestHeight)
    } else {
      onPreviewRef.current(undefined)
    }
  }, [])

  useLayoutEffect(() => {
    if (!dragging) {
      return
    }
    const handlePointerMove = (event: PointerEvent) => {
      const session = dragSessionRef.current
      if (!session || event.pointerId !== session.pointerId) {
        return
      }
      if (event.pointerType === 'mouse' && (event.buttons & 1) === 0) {
        finishDrag(false)
        return
      }
      event.preventDefault()
      const viewportHeight = window.innerHeight || 900
      const clamped = clampSidepanelFolderHeight(
        session.startHeight + (event.clientY - session.startY),
        viewportHeight
      ) ?? SIDEPANEL_FOLDER_HEIGHT_MIN
      session.latestHeight = clamped
      onPreviewRef.current(clamped)
    }
    const handlePointerUp = (event: PointerEvent) => {
      const session = dragSessionRef.current
      if (!session || event.pointerId !== session.pointerId) {
        return
      }
      finishDrag(true)
    }
    const handlePointerCancel = (event: PointerEvent) => {
      const session = dragSessionRef.current
      if (!session || event.pointerId !== session.pointerId) {
        return
      }
      finishDrag(false)
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      finishDrag(false)
    }
    const handleBlur = () => finishDrag(false)

    window.addEventListener('pointermove', handlePointerMove, { passive: false })
    window.addEventListener('pointerup', handlePointerUp)
    window.addEventListener('pointercancel', handlePointerCancel)
    window.addEventListener('keydown', handleKeyDown, true)
    window.addEventListener('blur', handleBlur)
    return () => {
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', handlePointerCancel)
      window.removeEventListener('keydown', handleKeyDown, true)
      window.removeEventListener('blur', handleBlur)
    }
  }, [dragging, finishDrag])

  const handlePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (collapsed || event.button !== 0) {
      return
    }
    event.preventDefault()
    const viewportHeight = window.innerHeight || 900
    const startHeight = clampSidepanelFolderHeight(getCurrentPaneHeight(), viewportHeight) ?? SIDEPANEL_FOLDER_HEIGHT_MIN
    dragSessionRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startHeight,
      latestHeight: startHeight
    }
    setDragging(true)
    onDraggingChangeRef.current?.(true)
    onPreviewRef.current(startHeight)
  }, [collapsed, getCurrentPaneHeight])

  const handleKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (collapsed) {
      return
    }
    const viewportHeight = window.innerHeight || 900
    const maxHeight = getSidepanelFolderMaxHeight(viewportHeight)
    const baseHeight = getCurrentPaneHeight()
    let nextHeight: number | null | undefined

    if (event.key === 'ArrowUp') {
      nextHeight = clampSidepanelFolderHeight(baseHeight - KEYBOARD_STEP_PX, viewportHeight)
    } else if (event.key === 'ArrowDown') {
      nextHeight = clampSidepanelFolderHeight(baseHeight + KEYBOARD_STEP_PX, viewportHeight)
    } else if (event.key === 'Home') {
      nextHeight = SIDEPANEL_FOLDER_HEIGHT_MIN
    } else if (event.key === 'End') {
      nextHeight = maxHeight
    } else if (event.key === 'Enter' || event.key === '0') {
      nextHeight = null
    }
    if (nextHeight === undefined) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    onPreviewRef.current(nextHeight)
    onCommitRef.current(nextHeight)
  }, [collapsed, getCurrentPaneHeight])

  const viewportHeight = typeof window !== 'undefined' ? (window.innerHeight || 900) : 900
  const maxHeight = getSidepanelFolderMaxHeight(viewportHeight)
  const ariaValueNow = currentHeight ?? getCurrentPaneHeight()

  return (
    <div
      className={cx(
        'sidepanel-folder-splitter group relative flex h-2 w-full select-none items-center justify-center outline-none',
        'before:absolute before:-inset-y-1.5 before:inset-x-0 before:content-[""]',
        collapsed ? 'pointer-events-none opacity-0' : 'cursor-row-resize opacity-100'
      )}
      role={collapsed ? undefined : 'separator'}
      aria-hidden={collapsed ? 'true' : undefined}
      aria-orientation={collapsed ? undefined : 'horizontal'}
      aria-label={collapsed ? undefined : '调整文件夹树高度'}
      aria-valuemin={collapsed ? undefined : SIDEPANEL_FOLDER_HEIGHT_MIN}
      aria-valuemax={collapsed ? undefined : maxHeight}
      aria-valuenow={collapsed ? undefined : ariaValueNow}
      tabIndex={collapsed ? -1 : 0}
      data-dragging={dragging ? 'true' : undefined}
      onPointerDown={handlePointerDown}
      onDoubleClick={() => {
        if (collapsed) return
        onPreviewRef.current(null)
        onCommitRef.current(null)
      }}
      onKeyDown={handleKeyDown}
    >
      <span
        aria-hidden="true"
        className={cx(
          'pointer-events-none h-[3px] w-8 origin-center rounded-full bg-ds-border transition-[transform,background-color] duration-ds-fast ease-ds-standard motion-reduce:transition-none',
          'group-hover:scale-x-125 group-hover:bg-ds-text-muted group-focus-visible:scale-x-125 group-focus-visible:bg-ds-accent-text',
          dragging ? 'scale-x-150 bg-ds-accent-text' : ''
        )}
      />
    </div>
  )
}
