import {
  useCallback,
  useEffect,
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

interface BookmarkGridMetrics {
  columns: number
  measuredTileHeight: number
  pitch: number
  rowGap: number
}

interface ShellViewportSnapshot {
  clientHeight: number
  shellTop: number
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
            shellTop: rect.top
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
  fixedLayout,
  initialWindowSize,
  metricsKey,
  onGridElement,
  showTitles,
  totalSlots
}: {
  dragging: boolean
  fixedLayout: boolean
  initialWindowSize: number
  metricsKey: string
  onGridElement?: (element: HTMLElement | null) => void
  showTitles: boolean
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

  useLayoutEffect(() => {
    draggingRef.current = dragging
  }, [dragging])

  const setGridElement = useCallback((element: HTMLElement | null) => {
    elementRef.current = element
    metricsRef.current = null
    onGridElement?.(element)
  }, [onGridElement])

  const readMetrics = useCallback((element: HTMLElement, gridWidth: number): BookmarkGridMetrics => {
    const cached = metricsRef.current
    if (cached && cached.measuredTileHeight > 0) {
      return cached
    }
    const firstTile = element.querySelector<HTMLElement>(':scope > .bookmark-tile:not(.bookmark-drag-ghost)')
    const measuredTileHeight = firstTile?.offsetHeight || 0
    if (cached && measuredTileHeight === 0) {
      return cached
    }
    const styles = getComputedStyle(element)
    const configuredColumns = Math.max(1, Math.round(Number(styles.getPropertyValue('--icon-columns')) || 1))
    const rowGap = Number.parseFloat(styles.rowGap) || 0
    const shellSize = Number.parseFloat(styles.getPropertyValue('--icon-shell-size')) || 48
    const pitch = (measuredTileHeight || shellSize + (showTitles ? 18 : 16)) + rowGap
    const columnGap = Number.parseFloat(styles.getPropertyValue('--icon-column-gap')) || 0
    const tileWidth = Number.parseFloat(styles.getPropertyValue('--icon-tile-width')) || 0
    const columns = fixedLayout
      ? configuredColumns
      : Math.max(1, tileWidth > 0 && gridWidth > 0
        ? Math.floor((gridWidth + columnGap) / (tileWidth + columnGap))
        : configuredColumns)
    const nextMetrics: BookmarkGridMetrics = {
      columns,
      measuredTileHeight,
      pitch,
      rowGap
    }
    metricsRef.current = nextMetrics
    return nextMetrics
  }, [fixedLayout, showTitles])

  const measureWindow = useCallback((shellSnapshot?: ShellViewportSnapshot) => {
    const element = elementRef.current
    if (!element || document.hidden) {
      return
    }
    const gridRect = element.getBoundingClientRect()
    const { columns, pitch, rowGap } = readMetrics(element, gridRect.width)
    const totalRows = Math.max(1, Math.ceil(totalSlots / columns))
    let viewportHeight = shellSnapshot?.clientHeight || window.innerHeight || 800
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
    let start = Math.max(0, Math.min(startRow * columns, totalSlots))
    let end = Math.min(totalSlots, Math.max(start, endRow * columns))
    if (initialWindowSize > 0) {
      // The preboot snapshot covers the first rendered grid; keep its window
      // pinned to the top so the handoff always finds matching tiles.
      start = 0
      end = Math.max(end, Math.min(totalSlots, initialWindowSize))
    }
    setGridWindow((previous) => {
      const next: BookmarkGridWindow = draggingRef.current
        // A drag keeps every tile it has mounted: insertion-index math walks
        // the rendered tiles, so the window may only grow until the drop.
        ? { columns, end: Math.max(previous.end, end), pitch, rowGap, start: Math.min(previous.start, start) }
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
    metricsRef.current = null
    const allPinnedVisible = initialWindowSize >= totalSlots
    if (allPinnedVisible) {
      setGridWindow((previous) => {
        if (previous.start === 0 && previous.end === totalSlots) {
          return previous
        }
        return {
          columns: previous.columns,
          end: totalSlots,
          pitch: previous.pitch,
          rowGap: previous.rowGap,
          start: 0
        }
      })
      return
    }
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
    observer?.observe(element)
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

  const pinnedEnd = Math.min(initialWindowSize, totalSlots)
  if (pinnedEnd > 0 && (gridWindow.start !== 0 || gridWindow.end < pinnedEnd)) {
    return { gridWindow: { ...gridWindow, start: 0, end: Math.max(gridWindow.end, pinnedEnd) }, setGridElement }
  }
  return { gridWindow, setGridElement }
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
