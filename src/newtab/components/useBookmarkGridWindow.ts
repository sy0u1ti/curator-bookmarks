import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties
} from 'react'

const BOOKMARK_GRID_WINDOW_OVERSCAN_ROWS = 3
const BOOKMARK_GRID_WINDOW_MARGIN_PX = 240

export interface BookmarkGridWindow {
  columns: number
  end: number
  pitch: number
  rowGap: number
  start: number
}

type BookmarkGridMetrics = Pick<BookmarkGridWindow, 'columns' | 'pitch' | 'rowGap'>

interface ShellViewportSnapshot {
  clientHeight: number
  shellTop: number
  scrollTop: number
}

interface ShellViewportCoordinator {
  frame: number
  observer: ResizeObserver | null
  schedule: () => void
  subscribers: Set<(snapshot: ShellViewportSnapshot) => void>
}

const shellViewportCoordinators = new WeakMap<HTMLElement, ShellViewportCoordinator>()

function subscribeShellViewport(
  shell: HTMLElement,
  listener: (snapshot: ShellViewportSnapshot) => void
): () => void {
  let coordinator = shellViewportCoordinators.get(shell)
  if (!coordinator) {
    const subscribers = new Set<(snapshot: ShellViewportSnapshot) => void>()
    const entry: ShellViewportCoordinator = {
      frame: 0,
      observer: null,
      schedule: () => {
        if (entry.frame) return
        entry.frame = window.requestAnimationFrame(() => {
          entry.frame = 0
          if (document.hidden || !shell.isConnected) return
          const rect = shell.getBoundingClientRect()
          const snapshot: ShellViewportSnapshot = {
            clientHeight: shell.clientHeight || window.innerHeight || 800,
            shellTop: rect.top,
            scrollTop: shell.scrollTop
          }
          for (const subscriber of subscribers) {
            subscriber(snapshot)
          }
        })
      },
      subscribers
    }
    shell.addEventListener('scroll', entry.schedule, { passive: true })
    window.addEventListener('resize', entry.schedule)
    document.addEventListener('visibilitychange', entry.schedule)
    if (typeof ResizeObserver !== 'undefined') {
      entry.observer = new ResizeObserver(entry.schedule)
      entry.observer.observe(shell)
    }
    shellViewportCoordinators.set(shell, entry)
    coordinator = entry
  }
  coordinator.subscribers.add(listener)
  return () => {
    coordinator.subscribers.delete(listener)
    if (coordinator.subscribers.size > 0) return
    if (coordinator.frame) {
      window.cancelAnimationFrame(coordinator.frame)
      coordinator.frame = 0
    }
    shell.removeEventListener('scroll', coordinator.schedule)
    window.removeEventListener('resize', coordinator.schedule)
    document.removeEventListener('visibilitychange', coordinator.schedule)
    coordinator.observer?.disconnect()
    shellViewportCoordinators.delete(shell)
  }
}

/** Row-level windowing for a bookmark grid: only the rows around the viewport
 * stay mounted, and spacer padding keeps the page height exact so scrolling
 * never jumps. Replaces the old grow-only incremental renderer, which kept
 * every tile it had ever shown (thousands of nodes at large catalogs).
 */
export function useBookmarkGridWindow({
  dragging,
  initialWindowSize,
  metricsKey,
  onGridElement,
  totalSlots
}: {
  dragging: boolean
  initialWindowSize: number
  metricsKey: string
  onGridElement?: (element: HTMLElement | null) => void
  totalSlots: number
}): { gridWindow: BookmarkGridWindow; setGridElement: (element: HTMLElement | null) => void } {
  const elementRef = useRef<HTMLElement | null>(null)
  const metricsRef = useRef<BookmarkGridMetrics | null>(null)
  const [gridWindow, setGridWindow] = useState<BookmarkGridWindow>(() => ({
    columns: 1,
    end: Math.max(0, initialWindowSize),
    pitch: 0,
    rowGap: 0,
    start: 0
  }))
  const draggingRef = useRef(dragging)

  const setGridElement = useCallback((element: HTMLElement | null) => {
    elementRef.current = element
    metricsRef.current = null
    onGridElement?.(element)
  }, [onGridElement])

  const readMetrics = useCallback((element: HTMLElement): BookmarkGridMetrics => {
    const cached = metricsRef.current
    if (cached) return cached
    // Use the resolved tracks, including auto-fill and narrow screen overrides.
    // The same CSS row size applies even when all tiles are offscreen.
    const styles = getComputedStyle(element)
    const tracks = styles.gridTemplateColumns.split(/\s+/).map(Number.parseFloat).filter(Number.isFinite)
    const columns = tracks.length || Number(styles.getPropertyValue('--icon-columns')) || 1
    const rowGap = Number.parseFloat(styles.rowGap) || 0
    const height = Number.parseFloat(styles.gridAutoRows) ||
      (Number.parseFloat(styles.getPropertyValue('--icon-shell-size')) || 48) + 16
    const nextMetrics = { columns, pitch: height + rowGap, rowGap }
    metricsRef.current = nextMetrics
    return nextMetrics
  }, [])

  const measureWindow = useCallback((shellSnapshot?: ShellViewportSnapshot) => {
    const element = elementRef.current
    if (!element || document.hidden) {
      return
    }
    const gridRect = element.getBoundingClientRect()
    const { columns, pitch, rowGap } = readMetrics(element)
    const totalRows = Math.max(1, Math.ceil(totalSlots / columns))
    let viewportHeight = shellSnapshot?.clientHeight || window.innerHeight || 800
    let scrollTop = shellSnapshot?.scrollTop ?? 0
    let viewTop = 0
    let gridHeight = totalRows * pitch
    if (shellSnapshot) {
      viewTop = shellSnapshot.shellTop - gridRect.top
      gridHeight = gridRect.height || gridHeight
    } else {
      const shell = element.closest<HTMLElement>('.newtab-shell')
      if (shell) {
        const shellRect = shell.getBoundingClientRect()
        viewportHeight = shell.clientHeight || viewportHeight
        scrollTop = shell.scrollTop
        viewTop = shellRect.top - gridRect.top
        gridHeight = gridRect.height || gridHeight
      }
    }
    const viewBottom = viewTop + viewportHeight
    // A small margin mounts the next grid just before it scrolls into view
    // without rendering whole screens of off-screen tiles at startup.
    const margin = BOOKMARK_GRID_WINDOW_MARGIN_PX
    let startRow: number
    let endRow: number
    if (viewBottom < -margin || viewTop > gridHeight + margin) {
      // Far outside the viewport: keep the layout height, mount no tiles.
      startRow = 0
      endRow = 0
    } else {
      startRow = Math.max(0, Math.floor(Math.max(0, viewTop) / pitch) - BOOKMARK_GRID_WINDOW_OVERSCAN_ROWS)
      endRow = Math.min(
        totalRows,
        Math.ceil(Math.max(0, viewBottom) / pitch) + BOOKMARK_GRID_WINDOW_OVERSCAN_ROWS
      )
    }
    // An empty window must not reserve a final row or its trailing gap.
    let start = startRow < endRow ? startRow * columns : 0
    let end = startRow < endRow ? Math.min(totalSlots, endRow * columns) : 0
    if (initialWindowSize > 0 && scrollTop === 0) {
      // The snapshot needs the first tiles only at the top. Pinning start to
      // zero during scrolling would mount every row the user has passed.
      start = 0
      end = Math.max(end, Math.min(totalSlots, initialWindowSize))
    }
    setGridWindow((previous) => {
      const keepDragWindow = draggingRef.current && previous.end > previous.start
      const next: BookmarkGridWindow = keepDragWindow
        // A drag keeps every tile it has mounted: insertion-index math walks
        // the rendered tiles, so the window may only grow until the drop.
        ? { columns, end: Math.max(previous.end, end), pitch, rowGap, start: end ? Math.min(previous.start, start) : previous.start }
        : { columns, end, pitch, rowGap, start }
      if (
        previous.start === next.start &&
        previous.end === next.end &&
        previous.pitch === next.pitch &&
        previous.rowGap === next.rowGap &&
        previous.columns === next.columns
      ) {
        return previous
      }
      return next
    })
  }, [initialWindowSize, readMetrics, totalSlots])

  useLayoutEffect(() => {
    const wasDragging = draggingRef.current
    draggingRef.current = dragging
    if (wasDragging && !dragging && initialWindowSize < totalSlots) measureWindow()
  }, [dragging, initialWindowSize, measureWindow, totalSlots])

  useLayoutEffect(() => {
    metricsRef.current = null
    if (initialWindowSize >= totalSlots) return
    const element = elementRef.current
    if (!element) {
      return
    }
    const shell = element.closest<HTMLElement>('.newtab-shell')
    let resizeFrame = 0
    const scheduleElementResize = () => {
      metricsRef.current = null
      if (resizeFrame) return
      resizeFrame = window.requestAnimationFrame(() => {
        resizeFrame = 0
        measureWindow()
      })
    }
    measureWindow()
    const unsubscribeShell = shell
      ? subscribeShellViewport(shell, (snapshot) => {
          measureWindow(snapshot)
        })
      : null
    const handleWindowResize = !shell ? scheduleElementResize : null
    if (handleWindowResize) {
      window.addEventListener('resize', handleWindowResize)
    }
    const observer = typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(scheduleElementResize)
    observer?.observe(element, { box: 'border-box' })
    return () => {
      if (resizeFrame) {
        window.cancelAnimationFrame(resizeFrame)
      }
      unsubscribeShell?.()
      if (handleWindowResize) {
        window.removeEventListener('resize', handleWindowResize)
      }
      observer?.disconnect()
    }
  }, [initialWindowSize, measureWindow, metricsKey, totalSlots])

  // Returning to a folder via the breadcrumb needs its cards in this commit
  // so the navigation effect can restore the clicked card's focus.
  return {
    gridWindow: initialWindowSize >= totalSlots ? { ...gridWindow, start: 0, end: totalSlots } : gridWindow,
    setGridElement
  }
}

export function getGridWindowPadding(gridWindow: BookmarkGridWindow, totalSlots: number): CSSProperties | undefined {
  const columns = Math.max(1, gridWindow.columns)
  const pitch = gridWindow.pitch
  const totalRows = Math.ceil(totalSlots / columns)
  const startRow = Math.floor(gridWindow.start / columns)
  const mountedRows = Math.max(0, Math.ceil(gridWindow.end / columns) - startRow)
  // The last grid row carries no trailing gap, so the exact content height is
  // one gap short of totalRows * pitch; keeping that exact avoids a few pixels
  // of page-height drift as grids mount and unmount.
  const contentHeight = Math.max(0, totalRows * pitch - gridWindow.rowGap)
  const paddingTop = startRow * pitch
  const mountedHeight = mountedRows > 0 ? mountedRows * pitch - gridWindow.rowGap : 0
  const paddingBottom = Math.max(0, contentHeight - paddingTop - mountedHeight)
  return paddingTop || paddingBottom ? { paddingBottom, paddingTop } : undefined
}
