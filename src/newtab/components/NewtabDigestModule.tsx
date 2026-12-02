import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { Button } from '../../ui/base/Button'
import { TabsIndicator, TabsList, TabsRoot, TabsTab } from '../../ui/base/Tabs'
import { EmptyState } from '../../ui/base/EmptyState'
import { Icon } from '../../ui/icons/Icon'
import { useDirectionalPanelEntrance } from '../../ui/motion/useTabSlideDirection'
import {
  DEFAULT_RECENTLY_ADDED_LIMIT,
  DEFAULT_REDISCOVER_LIMIT,
  getRecentlyAddedBookmarks,
  pickRediscoverBookmarks
} from '../newtab-widgets-data'
import {
  readPersistedModuleSubTab,
  writePersistedModuleSubTab
} from '../module-settings'
import { NewtabGlassSurface } from './NewtabGlassSurface'
import { NewtabWidgetHeaderButton } from './NewtabWidgetHeaderButton'
import {
  NewtabWidgetToastOverlay,
  type NewtabWidgetToastTone
} from './NewtabWidgetToastOverlay'
import { DigestFrequentTab } from './widgets/DigestFrequentTab'
import { getOptionsInboxUrl } from '../../shared/inbox-client'
import { DigestInboxTab, useDigestInboxState, type DigestToastOptions } from './widgets/DigestInboxTab'
import {
  NEWTAB_FOCUS_MODULE_TAB_EVENT,
  extractFocusModuleTab,
  openHttpLinkFromWidget,
  stopModuleContextMenu,
  type NewTabBookmarkItem,
  type NewTabRecordOpenHandler
} from './widgets/types'

export type { NewTabBookmarkItem }

export type DigestTabKey = 'inbox' | 'rediscover' | 'recent' | 'frequent'

export interface NewtabDigestModuleProps {
  bookmarks?: readonly NewTabBookmarkItem[]
  onOpenInbox?: () => void
  onRecordOpen?: NewTabRecordOpenHandler
  onBookmarkCreated?: () => void
  openInNewTab?: boolean
  initialTabHint?: 'inbox' | 'frequent' | null
  onConsumeInitialTabHint?: () => void
}

const FEEDBACK_CLEAR_MS = 4000
const DIGEST_TAB_ORDER: readonly DigestTabKey[] = ['inbox', 'rediscover', 'recent', 'frequent']

const TAB_BUTTON_BASE_CLASS =
  'relative z-[1] inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-ds-xs bg-transparent px-2 text-ds-text-secondary hover:text-ds-text-primary aria-selected:text-ds-text-primary text-xs font-medium leading-none transition-colors duration-ds-fast ease-ds-standard focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]'

function isDigestTabKey(value: string | null | undefined): value is DigestTabKey {
  return value === 'inbox' || value === 'rediscover' || value === 'recent' || value === 'frequent'
}

function readPersistedDigestTab(): DigestTabKey | null {
  const stored = readPersistedModuleSubTab('digest')
  return isDigestTabKey(stored) ? stored : null
}

function openDefaultInboxPage(): void {
  const targetUrl = getOptionsInboxUrl()
  if (targetUrl.startsWith('#')) {
    window.location.hash = targetUrl
    return
  }
  if (typeof chrome !== 'undefined' && typeof chrome.tabs?.create === 'function') {
    void chrome.tabs.create({ url: targetUrl })
    return
  }
  window.open(targetUrl, '_blank', 'noopener,noreferrer')
}

export function NewtabDigestModule({
  bookmarks: hostBookmarks,
  onOpenInbox,
  onRecordOpen,
  onBookmarkCreated,
  openInNewTab = false,
  initialTabHint = null,
  onConsumeInitialTabHint
}: NewtabDigestModuleProps) {
  const [activeTab, setActiveTab] = useState<DigestTabKey>(() => {
    if (initialTabHint === 'inbox' || initialTabHint === 'frequent') {
      return initialTabHint
    }
    return readPersistedDigestTab() ?? 'rediscover'
  })
  const [rotation, setRotation] = useState(0)
  const [announcement, setAnnouncement] = useState('')
  const [frequentRefreshNonce, setFrequentRefreshNonce] = useState(0)
  const [frequentStatus, setFrequentStatus] = useState({
    canRefresh: false,
    refreshing: false
  })
  const [toast, setToast] = useState<{
    tone: NewtabWidgetToastTone
    text: string
    actionLabel?: string
    onAction?: () => void
  } | null>(null)

  const mountedRef = useRef(true)
  const digestPanelRef = useRef<HTMLDivElement | null>(null)
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useDirectionalPanelEntrance(digestPanelRef, activeTab, DIGEST_TAB_ORDER)
  const onConsumeInitialTabHintRef = useRef(onConsumeInitialTabHint)
  onConsumeInitialTabHintRef.current = onConsumeInitialTabHint

  const bookmarks = hostBookmarks ?? []
  const inbox = useDigestInboxState(hostBookmarks)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current)
        toastTimerRef.current = null
      }
    }
  }, [])

  const selectTab = useCallback((nextTab: DigestTabKey) => {
    setActiveTab(nextTab)
    writePersistedModuleSubTab('digest', nextTab)
    onConsumeInitialTabHintRef.current?.()
  }, [])

  useEffect(() => {
    if (initialTabHint === 'inbox' || initialTabHint === 'frequent') {
      selectTab(initialTabHint)
    }
  }, [initialTabHint, selectTab])

  useEffect(() => {
    const handleFocusTab = (event: Event) => {
      const requestedTab = extractFocusModuleTab(event, 'digest')
      if (isDigestTabKey(requestedTab)) {
        selectTab(requestedTab)
      }
    }
    window.addEventListener(NEWTAB_FOCUS_MODULE_TAB_EVENT, handleFocusTab)
    return () => {
      window.removeEventListener(NEWTAB_FOCUS_MODULE_TAB_EVENT, handleFocusTab)
    }
  }, [selectTab])

  const showToast = useCallback((tone: NewtabWidgetToastTone, text: string, options?: DigestToastOptions) => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current)
      toastTimerRef.current = null
    }
    if (!text) {
      setToast(null)
      return
    }
    setToast({ tone, text, actionLabel: options?.actionLabel, onAction: options?.onAction })
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null
      if (mountedRef.current) {
        setToast(null)
      }
    }, options?.durationMs ?? FEEDBACK_CLEAR_MS)
  }, [])

  const rediscoverItems = useMemo(
    () =>
      pickRediscoverBookmarks(bookmarks, {
        limit: DEFAULT_REDISCOVER_LIMIT,
        rotation
      }),
    [bookmarks, rotation]
  )

  const recentItems = useMemo(
    () => getRecentlyAddedBookmarks(bookmarks, DEFAULT_RECENTLY_ADDED_LIMIT),
    [bookmarks]
  )

  const handleShuffle = useCallback(() => {
    setRotation((previous) => previous + 1)
    setAnnouncement('已刷新每日重温书签')
  }, [])

  const handleOpenInbox = useCallback(() => {
    if (onOpenInbox) {
      onOpenInbox()
      return
    }
    openDefaultInboxPage()
  }, [onOpenInbox])

  const handleTriggerFrequentRefresh = useCallback(() => {
    setFrequentRefreshNonce((previous) => previous + 1)
  }, [])

  const handleFrequentStatusChange = useCallback(
    (nextStatus: { canRefresh: boolean; refreshing: boolean }) => {
      setFrequentStatus((previous) =>
        previous.canRefresh === nextStatus.canRefresh &&
        previous.refreshing === nextStatus.refreshing
          ? previous
          : nextStatus
      )
    },
    []
  )

  const activeTabLabelId =
    activeTab === 'inbox'
      ? 'newtab-digest-tab-inbox'
      : activeTab === 'rediscover'
        ? 'newtab-digest-tab-rediscover'
        : activeTab === 'recent'
          ? 'newtab-digest-tab-recent'
          : 'newtab-digest-tab-frequent'

  const digestListItems = activeTab === 'rediscover' ? rediscoverItems : recentItems

  return (
    <NewtabGlassSurface
      as="section"
      tone="surface"
      id="newtab-digest-module"
      aria-labelledby="newtab-digest-heading"
      onContextMenu={stopModuleContextMenu}
      className="newtab-widget-card relative flex h-full w-full min-w-0 flex-col gap-2.5 overflow-hidden rounded-ds-lg border p-3.5 text-ds-text-primary"
    >
      <header
        data-widget-drag-handle="true"
        className="flex h-7 shrink-0 min-w-0 items-center justify-between gap-2"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <Icon
            name="Sparkles"
            size={14}
            className="shrink-0 text-ds-text-secondary"
            aria-hidden="true"
          />
          <h2
            id="newtab-digest-heading"
            className="m-0 truncate text-[13px] font-semibold leading-5 text-ds-text-primary"
          >
            书签动态
          </h2>
        </div>

        <div className="flex h-7 min-w-[88px] shrink-0 items-center justify-end">
          {activeTab === 'inbox' ? (
            <Button
              type="button"
              unstyled
              onClick={handleOpenInbox}
              className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-ds-sm border border-ds-border bg-ds-surface-2 px-2.5 text-xs font-medium leading-none text-ds-text-primary transition-colors duration-ds-fast ease-ds-standard hover:border-ds-border-hover hover:bg-ds-hover focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
            >
              前往整理
            </Button>
          ) : activeTab === 'rediscover' ? (
            <NewtabWidgetHeaderButton
              id="newtab-digest-shuffle"
              disabled={rediscoverItems.length === 0}
              onClick={handleShuffle}
              aria-label="换一批每日重温书签"
              title="换一批"
            >
              <Icon name="RefreshCw" size={13} aria-hidden="true" />
            </NewtabWidgetHeaderButton>
          ) : activeTab === 'recent' ? (
            <span className="inline-flex h-5 shrink-0 items-center rounded-full bg-ds-surface-2 px-2 text-xs font-medium tabular-nums leading-none text-ds-text-secondary">
              {`最近 ${recentItems.length} 条`}
            </span>
          ) : (
            <NewtabWidgetHeaderButton
              disabled={!frequentStatus.canRefresh || frequentStatus.refreshing}
              onClick={handleTriggerFrequentRefresh}
              aria-label="刷新常访站点"
              title="刷新常访站点"
            >
              <Icon
                name="RefreshCw"
                size={13}
                className={frequentStatus.refreshing ? 'animate-spin' : undefined}
                aria-hidden="true"
              />
            </NewtabWidgetHeaderButton>
          )}
        </div>
      </header>

      <div className="flex h-7 shrink-0 min-w-0 items-center overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <TabsRoot
          value={activeTab}
          onValueChange={(nextValue) => {
            if (isDigestTabKey(String(nextValue))) {
              selectTab(nextValue as DigestTabKey)
            }
          }}
        >
          <TabsList
            aria-label="书签动态视图"
            className="relative inline-flex w-max items-center gap-1 rounded-ds-sm bg-ds-surface-1"
          >
            <TabsTab
              value="inbox"
              id="newtab-digest-tab-inbox"
              aria-controls="newtab-digest-panel"
              className={TAB_BUTTON_BASE_CLASS}
            >
              <span>待整理</span>
              <span
                aria-label={inbox.pendingCount > 0 ? `${inbox.pendingCount} 条待整理` : undefined}
                aria-hidden={inbox.pendingCount === 0 || undefined}
                className={`inline-flex h-4 min-w-[22px] shrink-0 items-center justify-center rounded-full bg-ds-accent-soft px-1 text-[11px] font-medium tabular-nums leading-none text-ds-accent-text transition-opacity duration-ds-fast ease-ds-standard ${inbox.pendingCount > 0 ? 'opacity-100' : 'invisible opacity-0'}`}
              >
                {inbox.pendingCount > 0 ? (inbox.pendingCount > 99 ? '99+' : inbox.pendingCount) : ''}
              </span>
            </TabsTab>
            <TabsTab
              value="rediscover"
              id="newtab-digest-tab-rediscover"
              aria-controls="newtab-digest-panel"
              className={TAB_BUTTON_BASE_CLASS}
            >
              每日重温
            </TabsTab>
            <TabsTab
              value="recent"
              id="newtab-digest-tab-recent"
              aria-controls="newtab-digest-panel"
              className={TAB_BUTTON_BASE_CLASS}
            >
              近期收藏
            </TabsTab>
            <TabsTab
              value="frequent"
              id="newtab-digest-tab-frequent"
              aria-controls="newtab-digest-panel"
              className={TAB_BUTTON_BASE_CLASS}
            >
              常访发现
            </TabsTab>
            <TabsIndicator className="curator-tab-indicator rounded-ds-xs bg-ds-surface-3" />
          </TabsList>
        </TabsRoot>
      </div>

      <div
        ref={digestPanelRef}
        id="newtab-digest-panel"
        role="tabpanel"
        aria-labelledby={activeTabLabelId}
        className="min-h-0 flex-1 overflow-y-auto pr-0.5"
      >
        {activeTab === 'inbox' ? (
          <DigestInboxTab
            loaded={inbox.loaded}
            loadError={inbox.loadError}
            visibleItems={inbox.visibleItems}
            openInNewTab={openInNewTab}
            onRecordOpen={onRecordOpen}
            onReload={inbox.reloadInbox}
            onNotify={showToast}
          />
        ) : activeTab === 'frequent' ? (
          <DigestFrequentTab
            bookmarks={bookmarks}
            openInNewTab={openInNewTab}
            refreshNonce={frequentRefreshNonce}
            onRecordOpen={onRecordOpen}
            onBookmarkCreated={onBookmarkCreated}
            onNotify={showToast}
            onStatusChange={handleFrequentStatusChange}
          />
        ) : digestListItems.length === 0 ? (
          <div className="flex h-full min-h-[84px] items-center justify-center">
            <EmptyState
              size="card"
              icon="Bookmark"
              title={activeTab === 'rediscover' ? '暂无可重温的网页书签' : '暂无近期收藏的网页书签'}
              description={activeTab === 'rediscover' ? '收藏网页后，这里会定期挑出值得重温的内容。' : undefined}
            />
          </div>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {digestListItems.map((item) => (
              <li key={item.id} className="min-w-0">
                <a
                  href={item.url}
                  target={openInNewTab ? '_blank' : undefined}
                  rel={openInNewTab ? 'noopener noreferrer' : undefined}
                  onClick={(event) =>
                    openHttpLinkFromWidget(event, item.url, {
                      openInNewTab,
                      recordPayload: { id: item.id, url: item.url, title: item.title },
                      onRecordOpen,
                      onError: (message) => showToast('error', message)
                    })
                  }
                  title={item.title || item.url}
                  className="group flex min-w-0 items-center justify-between gap-2 rounded-ds-md border border-ds-border-subtle bg-ds-surface-1 px-2.5 py-1.5 text-left no-underline transition-colors duration-ds-fast ease-ds-standard hover:border-ds-border hover:bg-ds-surface-2 focus-visible:border-ds-border focus-visible:bg-ds-surface-2 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-medium leading-4 text-ds-text-primary">
                      {item.title}
                    </span>
                    <span className="mt-0.5 block truncate text-xs leading-4 text-ds-text-muted">
                      {item.domain}
                    </span>
                  </span>

                  <span className="flex shrink-0 items-center gap-1.5">
                    {item.relativeDateLabel ? (
                      <span className="text-xs tabular-nums leading-4 text-ds-text-muted">
                        {item.relativeDateLabel}
                      </span>
                    ) : null}
                    <Icon
                      name="ExternalLink"
                      size={12}
                      className="shrink-0 text-ds-text-muted opacity-0 transition-opacity duration-ds-fast group-hover:opacity-100 group-focus-visible:opacity-100"
                      aria-hidden="true"
                    />
                  </span>
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>

      <NewtabWidgetToastOverlay
        message={toast?.text}
        tone={toast?.tone ?? 'info'}
        actionLabel={toast?.actionLabel}
        onAction={toast?.onAction ? () => {
          if (toastTimerRef.current) {
            clearTimeout(toastTimerRef.current)
            toastTimerRef.current = null
          }
          const action = toast.onAction
          setToast(null)
          action?.()
        } : undefined}
        onDismiss={toast ? () => {
          if (toastTimerRef.current) {
            clearTimeout(toastTimerRef.current)
            toastTimerRef.current = null
          }
          setToast(null)
        } : undefined}
      />

      <span className="sr-only" role="status" aria-live="polite">
        {announcement}
      </span>
    </NewtabGlassSurface>
  )
}
