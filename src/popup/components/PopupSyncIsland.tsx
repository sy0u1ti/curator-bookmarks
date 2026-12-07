import { useEffect, useLayoutEffect, useRef, useState, type ComponentType } from 'react'
import { Button } from '../../ui/base/Button'
import { ErrorState } from '../../ui/base/ErrorState'
import { Icon } from '../../ui/icons/Icon'
import { animateElementFlip, readBoxRect, type BoxRect } from '../../ui/motion/continuity'
import { formatSyncTime, syncStatusDetail, syncStatusLabel } from '../../shared/sync/sync-status'
import { popupActivities, usePopupActivity } from '../popup-activity-store'
import { isPopupSyncOpen, setPopupSyncOpen, usePopupSyncOpen, usePopupSyncStatus } from '../popup-sync-state'
import { PopupSmartClassifierHost } from './PopupSmartClassifierHost'
import { PopupContentHost } from './PopupContentHost'
import { setPopupInboxOpen, usePopupInboxOpen } from './PopupInboxBar'
import { setPopupOpenTabsOpen, usePopupOpenTabsOpen } from '../popup-open-tabs-state'
import { setPopupReadLaterOpen, usePopupReadLaterOpen } from '../popup-read-later-state'
import { PopupWorkspaceOverlayHost, type PopupWorkspaceOverlayKind } from './PopupWorkspaceOverlayHost'
import '../popup-sync.css'

type SyncWorkspace = ComponentType<{
  active: boolean
  onBackToBookmarks: () => void
  onHeaderModeChange?: (mode: 'summary' | 'quiet') => void
}>
let workspace: SyncWorkspace | null = null
let workspacePromise: Promise<SyncWorkspace> | null = null
function loadWorkspace() {
  return workspacePromise ??= import('./PopupSyncWorkspace').then(module => (workspace = module.PopupSyncWorkspace)).catch(error => {
    workspacePromise = null
    throw error
  })
}

export function PopupSyncTrigger() {
  const { status, error } = usePopupSyncStatus()
  const open = usePopupSyncOpen()
  if (!error && !status?.count) return null
  const text = error ? '需处理' : syncStatusLabel(status!)
  const detail = error || (status?.state === 'idle' ? `上次成功 ${formatSyncTime(status.lastSync)}` : syncStatusDetail(status!))
  const running = !error && status?.state === 'running'
  return <Button
    id="popup-sync-toggle" type="button" className="popup-sync-toggle"
    aria-label={error ? '同步状态读取失败，打开同步面板查看详情' : `${detail}，打开同步面板`}
    aria-expanded={open} aria-controls="popup-sync-workspace"
    title={`打开同步面板 · ${detail}`}
    data-tone={error ? 'error' : status?.tone}
    onClick={() => setPopupSyncOpen(!open)} unstyled
  >
    <Icon name={error || status?.attention ? 'AlertTriangle' : status?.waiting ? 'Clock' : 'RefreshCw'}
      size={14} className={running ? 'animate-spin motion-reduce:animate-none' : undefined} aria-hidden="true" />
    <span>{text}</span>
  </Button>
}

/** The bookmark DOM keeps its size and identity while the island reveals over it. */
export function PopupSyncIsland({ hidden }: { hidden: boolean }) {
  const open = usePopupSyncOpen()
  const inboxOpen = usePopupInboxOpen()
  const openTabsOpen = usePopupOpenTabsOpen()
  const readLaterOpen = usePopupReadLaterOpen()
  const { status, error } = usePopupSyncStatus()
  const activity = usePopupActivity()
  const [Workspace, setWorkspace] = useState<SyncWorkspace | null>(() => workspace)
  const [loadError, setLoadError] = useState('')
  const [workspaceHeaderMode, setWorkspaceHeaderMode] = useState<'summary' | 'quiet'>('quiet')
  const root = useRef<HTMLElement>(null)
  const returnFocus = useRef(false)
  const initialActivities = useRef(new Map<string, string>())
  const lastOpen = useRef(false)
  const toggleRectRef = useRef<BoxRect | null>(null)
  const toggleIconRectRef = useRef<BoxRect | null>(null)
  const collapseRectRef = useRef<BoxRect | null>(null)
  const headerIconRectRef = useRef<BoxRect | null>(null)

  const close = (focus = true) => {
    collapseRectRef.current = readBoxRect(root.current?.querySelector('#popup-sync-collapse'))
    headerIconRectRef.current = readBoxRect(root.current?.querySelector('.popup-sync-header-icon'))
    returnFocus.current = focus
    setPopupSyncOpen(false)
  }
  const load = () => {
    setLoadError('')
    void loadWorkspace().then(component => setWorkspace(() => component))
      .catch(() => setLoadError('同步页面加载失败，请重试。'))
  }
  useEffect(() => { if (open && !Workspace) load() }, [open, Workspace])
  useLayoutEffect(() => {
    popupActivities.pause('sync-workspace', open && !hidden, true)
    const isNarrow = typeof window !== 'undefined' && window.innerWidth < 520
    const morphDuration = isNarrow ? 420 : 300
    if (open && !lastOpen.current) {
      initialActivities.current = new Map(activity.items.map(item => [item.id, JSON.stringify(item)]))
      const collapseBtn = root.current?.querySelector<HTMLButtonElement>('#popup-sync-collapse')
      const headerIcon = root.current?.querySelector<HTMLElement>('.popup-sync-header-icon')
      const toggleEl = document.getElementById('popup-sync-toggle')
      const sourceToggleRect = toggleRectRef.current ?? readBoxRect(toggleEl)
      const sourceIconRect = toggleIconRectRef.current ?? readBoxRect(toggleEl?.querySelector('svg'))
      toggleRectRef.current = null
      toggleIconRectRef.current = null
      if (collapseBtn && sourceToggleRect) {
        animateElementFlip(collapseBtn, sourceToggleRect, {
          duration: morphDuration,
          keyboardDuration: 150,
          scaleMode: 'both'
        })
      }
      if (headerIcon && sourceIconRect) {
        animateElementFlip(headerIcon, sourceIconRect, {
          duration: morphDuration,
          keyboardDuration: 150,
          scaleMode: 'both'
        })
      }
      collapseBtn?.focus({ preventScroll: true })
    } else if (!open && lastOpen.current) {
      const toggleEl = document.getElementById('popup-sync-toggle')
      const sourceCollapseRect = collapseRectRef.current
      const sourceHeaderIconRect = headerIconRectRef.current
      collapseRectRef.current = null
      headerIconRectRef.current = null
      if (toggleEl && sourceCollapseRect) {
        animateElementFlip(toggleEl, sourceCollapseRect, {
          duration: isNarrow ? 340 : 240,
          keyboardDuration: 140,
          scaleMode: 'both'
        })
      }
      const toggleIcon = toggleEl?.querySelector<HTMLElement>('svg')
      if (toggleIcon && sourceHeaderIconRect) {
        animateElementFlip(toggleIcon, sourceHeaderIconRect, {
          duration: isNarrow ? 340 : 240,
          keyboardDuration: 140,
          scaleMode: 'both'
        })
      }
      if (returnFocus.current) {
        toggleEl?.focus({ preventScroll: true })
        returnFocus.current = false
      }
    }
    lastOpen.current = open
  }, [open, hidden])
  useEffect(() => () => popupActivities.pause('sync-workspace', false), [])
  useEffect(() => {
    if (hidden && open) close(false)
  }, [hidden, open])
  useEffect(() => {
    if ((open || hidden) && inboxOpen) setPopupInboxOpen(false)
    if ((open || hidden) && openTabsOpen) setPopupOpenTabsOpen(false)
    if ((open || hidden) && readLaterOpen) setPopupReadLaterOpen(false)
  }, [open, hidden, inboxOpen, openTabsOpen, readLaterOpen])
  useEffect(() => {
    const focus = (event: FocusEvent) => {
      if (isPopupSyncOpen() && (event.target as HTMLElement)?.closest('#search-input')) close(false)
    }
    const keydown = (event: KeyboardEvent) => {
      if (!isPopupSyncOpen() || event.defaultPrevented) return
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        close(false)
        document.getElementById('search-input')?.focus({ preventScroll: true })
      } else if (event.key === 'Escape' &&
        !(event.target as HTMLElement)?.closest('[role="menu"], [role="listbox"], [role="dialog"], [data-popup-sync-overlay]')) {
        event.preventDefault()
        const back = root.current?.querySelector<HTMLButtonElement>('.popup-sync-subview-layer:not([data-phase="closing"]) [data-sync-back]')
        if (back) back.click()
        else close()
      }
    }
    document.addEventListener('focusin', focus)
    document.addEventListener('keydown', keydown)
    return () => {
      document.removeEventListener('focusin', focus)
      document.removeEventListener('keydown', keydown)
    }
  }, [])
  const latest = [...activity.items].reverse().find(item => initialActivities.current.get(item.id) !== JSON.stringify(item))
    || activity.items.find(item => item.id === activity.activeId)
  const quietHeader = !Workspace || Boolean(loadError) || workspaceHeaderMode === 'quiet'
  const headerTone = quietHeader
    ? 'neutral'
    : error || status?.tone === 'error'
      ? 'error'
      : status?.tone === 'warning'
        ? 'warning'
        : status?.state === 'idle'
          ? 'success'
          : 'neutral'
  const headerIcon = quietHeader
    ? 'RefreshCw'
    : error || status?.attention
      ? 'AlertTriangle'
      : status?.state === 'idle'
        ? 'Check'
        : 'RefreshCw'
  const activeOverlayKind: PopupWorkspaceOverlayKind | null = inboxOpen
    ? 'inbox'
    : openTabsOpen
      ? 'open-tabs'
      : readLaterOpen
        ? 'read-later'
        : null
  return <section ref={root} className="popup-sync-stage" hidden={hidden} data-sync-open={open ? 'true' : 'false'}>
    <div className="popup-sync-bookmarks" inert={open} aria-hidden={open || undefined}>
      <PopupWorkspaceOverlayHost activeKind={activeOverlayKind}>
        <PopupContentHost />
      </PopupWorkspaceOverlayHost>
    </div>
    <div className="popup-sync-surface">
      <div className="popup-sync-page" inert={open} aria-hidden={open || undefined}>
        <PopupSmartClassifierHost mode="page" covered={open} pageActionAccessory={<PopupSyncTrigger />} />
      </div>
      <section id="popup-sync-workspace" className="popup-sync-view" aria-label="书签同步"
        inert={!open} aria-hidden={!open || undefined}>
        <header className="popup-sync-header">
          <span
            className="popup-sync-header-icon"
            data-tone={headerTone}
            aria-hidden="true"
          >
            <Icon
              name={headerIcon}
              size={14}
              className={!quietHeader && !error && status?.state === 'running' ? 'animate-spin motion-reduce:animate-none' : undefined}
            />
          </span>
          <div className="popup-sync-header-copy">
            <h2>同步{!quietHeader && status && status.count > 1 ? ` · ${status.count} 项` : ''}</h2>
            {!quietHeader ? (
              <p title={error || undefined}>{error ? '状态读取失败' : status ? syncStatusDetail(status) : '正在读取同步状态'}</p>
            ) : null}
          </div>
          {latest ? <Button className="popup-sync-feedback" size="sm" variant="secondary" title={latest.message} onClick={() => {
            popupActivities.select(latest.id)
            close()
          }}>操作反馈</Button> : null}
          <Button id="popup-sync-collapse" className="popup-sync-toggle" aria-label="收起同步面板，返回书签"
            onClick={() => close()} unstyled>收起</Button>
        </header>
        {Workspace ? <Workspace active={open && !hidden} onBackToBookmarks={() => close()} onHeaderModeChange={setWorkspaceHeaderMode} /> :
          loadError ? <div className="popup-sync-loading popup-sync-loading--error">
            <ErrorState
              size="compact"
              title="同步面板加载失败"
              detail={loadError}
              actions={<Button size="sm" variant="primary" onClick={load}>重试</Button>}
            />
          </div> :
          <div className="popup-sync-loading" role="status">
            正在读取同步配置…
          </div>}
      </section>
    </div>
  </section>
}
