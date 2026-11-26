import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent
} from 'react'
import { Button } from '../../ui/base/Button'
import { Input } from '../../ui/base/Input'
import { Popover } from '../../ui/base/Popover'
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import type { NewTabWorkspaceSettings } from '../../shared/newtab-workspace-settings'
import {
  collectSaveableWindowTabs,
  openBookmarksInChromeTabGroup,
  openBookmarksInTabGroup
} from '../../shared/tab-session-bookmarks'
import { hasBlockingNewtabOverlay } from '../newtab-overlay-guard'
import {
  readPersistedModuleSubTab,
  writePersistedModuleSubTab
} from '../module-settings'
import {
  DEFAULT_NEWTAB_SPACES_STATE,
  MAX_NEWTAB_SPACES,
  MAX_NEWTAB_SPACE_ITEMS,
  MAX_NEWTAB_SPACE_NAME_LENGTH,
  NEWTAB_SPACES_STORAGE_KEY,
  addItemToNewtabSpace,
  addItemsToNewtabSpace,
  createNewtabSpace,
  deleteNewtabSpace,
  extractNewtabSpaceHostname,
  loadNewtabSpacesDetailed,
  mutateNewtabSpaces,
  normalizeNewtabSpaceUrl,
  normalizeNewtabSpacesState,
  removeItemFromNewtabSpace,
  renameNewtabSpace,
  restoreNewtabSpace,
  setActiveNewtabSpace,
  type NewtabSpace,
  type NewtabSpaceItem,
  type NewtabSpacesState
} from '../newtab-spaces'
import { getNewtabZenMode } from '../newtab-zen-store'
import { NewtabGlassSurface } from './NewtabGlassSurface'
import { useNewtabWidgetZone } from '../newtab-widget-layout'
import { NewtabWidgetHeaderButton } from './NewtabWidgetHeaderButton'
import {
  NewtabWidgetToastOverlay,
  type NewtabWidgetToastTone
} from './NewtabWidgetToastOverlay'
import {
  SpacesPinnedTab,
  useSpacesPinnedState,
  type PinnedUndoUnpinSnapshot
} from './widgets/SpacesPinnedTab'
import { SpacesReadLaterAddPopover } from './widgets/SpacesReadLaterAddPopover'
import {
  SpacesReadLaterTab,
  useSpacesReadLaterState
} from './widgets/SpacesReadLaterTab'
import {
  NEWTAB_FOCUS_MODULE_TAB_EVENT,
  createChromeTab,
  extractFocusModuleTab,
  getExtensionFaviconUrl,
  openHttpLinkFromWidget,
  stopModuleContextMenu,
  type NewTabBookmarkItem,
  type NewTabRecordOpenHandler
} from './widgets/types'

export type { NewTabBookmarkItem }

export type SpacesSystemTabId = '__pinned__' | '__read_later__'

export interface NewtabSpacesModuleProps {
  bookmarks?: readonly NewTabBookmarkItem[]
  workspaceSettings?: NewTabWorkspaceSettings
  onOpenBookmarkMenu?: (bookmark: NewTabBookmarkItem, event: ReactMouseEvent<HTMLElement>) => void
  onRecordOpen?: NewTabRecordOpenHandler
  openInNewTab?: boolean
  initialTabHint?: SpacesSystemTabId | null
  onConsumeInitialTabHint?: () => void
}

type InlinePanelMode = 'none' | 'create' | 'rename' | 'add-item'

const PINNED_TAB_ID: SpacesSystemTabId = '__pinned__'
const READ_LATER_TAB_ID: SpacesSystemTabId = '__read_later__'
const CUSTOM_SPACE_TAB_SENTINEL = '__custom__'

function readPersistedSpacesSystemTab(): SpacesSystemTabId | null {
  const stored = readPersistedModuleSubTab('spaces')
  if (stored === PINNED_TAB_ID || stored === READ_LATER_TAB_ID) {
    return stored
  }
  return null
}

function writePersistedSpacesSystemTab(tab: SpacesSystemTabId | null): void {
  writePersistedModuleSubTab('spaces', tab ?? CUSTOM_SPACE_TAB_SENTINEL)
}

interface SpacesStatusState {
  tone: NewtabWidgetToastTone
  text: string
}

interface PendingSpaceUndoDelete {
  space: NewtabSpace
  index: number
}

const STATUS_CLEAR_MS = 4200
const SPACE_DELETE_UNDO_MS = 8000
const SHORTCUT_DIGIT_CODES = [
  'Digit1',
  'Digit2',
  'Digit3',
  'Digit4',
  'Digit5',
  'Digit6'
] as const
const SHORTCUT_NUMPAD_CODES = [
  'Numpad1',
  'Numpad2',
  'Numpad3',
  'Numpad4',
  'Numpad5',
  'Numpad6'
] as const

const ACTION_CHIP_CLASS =
  'inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-ds-sm border border-ds-border bg-ds-surface-2 px-2 text-xs font-medium leading-none text-ds-text-primary transition-colors duration-ds-fast ease-ds-standard hover:border-ds-border-hover hover:bg-ds-hover focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-40'
const PRIMARY_CHIP_CLASS =
  'inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-ds-sm border border-ds-accent-line bg-ds-accent-soft px-2.5 text-xs font-medium leading-none text-ds-accent-text transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-active focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-40'
const INLINE_INPUT_CLASS =
  'h-8 min-w-0 w-full rounded-ds-sm border border-ds-border bg-ds-surface-2 px-2.5 text-xs text-ds-text-primary outline-none placeholder:text-ds-text-muted focus-visible:border-ds-accent-line'

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false
  }
  if (target.isContentEditable) {
    return true
  }
  const tagName = target.tagName
  return tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT'
}

function resolveDraftUrl(rawInput: string): string {
  const trimmed = rawInput.trim()
  if (!trimmed) {
    return ''
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    return normalizeNewtabSpaceUrl(trimmed)
  }
  if (trimmed.includes('.')) {
    return normalizeNewtabSpaceUrl(`https://${trimmed}`)
  }
  return ''
}

function resolveSpaceShortcutIndex(code: string): number {
  const digitIndex = (SHORTCUT_DIGIT_CODES as readonly string[]).indexOf(code)
  if (digitIndex >= 0) {
    return digitIndex
  }
  return (SHORTCUT_NUMPAD_CODES as readonly string[]).indexOf(code)
}

function queryCurrentWindowTabs(): Promise<chrome.tabs.Tab[]> {
  if (typeof chrome === 'undefined' || typeof chrome.tabs?.query !== 'function') {
    return Promise.resolve([])
  }
  return new Promise((resolve, reject) => {
    chrome.tabs.query({ currentWindow: true }, (tabs) => {
      const runtimeError = chrome.runtime?.lastError
      if (runtimeError) {
        reject(new Error(runtimeError.message))
        return
      }
      resolve(Array.isArray(tabs) ? tabs : [])
    })
  })
}

function requestTabsOptionalPermission(): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.permissions) {
    return Promise.resolve(true)
  }
  if (typeof chrome.permissions.request !== 'function') {
    return Promise.resolve(false)
  }
  return new Promise<boolean>((resolve) => {
    chrome.permissions.request({ permissions: ['tabs'] }, (granted) => {
      resolve(!chrome.runtime?.lastError && Boolean(granted))
    })
  })
}

function SpaceItemIcon({ url }: { url: string }) {
  const [failed, setFailed] = useState(false)
  const faviconSrc = useMemo(() => getExtensionFaviconUrl(url), [url])

  if (!faviconSrc || failed) {
    return (
      <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-ds-xs bg-ds-surface-2 text-ds-text-secondary">
        <Icon name="Globe" size={13} aria-hidden="true" />
      </span>
    )
  }

  return (
    <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden rounded-ds-xs bg-ds-surface-2">
      <img
        src={faviconSrc}
        alt=""
        width={16}
        height={16}
        className="h-4 w-4 rounded-ds-xs object-contain"
        onError={() => setFailed(true)}
      />
    </span>
  )
}

export function NewtabSpacesModule({
  bookmarks,
  workspaceSettings,
  onOpenBookmarkMenu,
  onRecordOpen,
  openInNewTab = false,
  initialTabHint = null,
  onConsumeInitialTabHint
}: NewtabSpacesModuleProps) {
  const [activeSystemTab, setActiveSystemTab] = useState<SpacesSystemTabId | null>(() => {
    if (initialTabHint === PINNED_TAB_ID || initialTabHint === READ_LATER_TAB_ID) {
      return initialTabHint
    }
    return readPersistedSpacesSystemTab()
  })
  const [spacesState, setSpacesState] = useState<NewtabSpacesState>(DEFAULT_NEWTAB_SPACES_STATE)
  const widgetZone = useNewtabWidgetZone()
  const popoverSide = widgetZone === 'footer' ? 'top' : 'bottom'
  const [hydrated, setHydrated] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [inlineMode, setInlineMode] = useState<InlinePanelMode>('none')
  const [spaceNameDraft, setSpaceNameDraft] = useState('')
  const [itemTitleDraft, setItemTitleDraft] = useState('')
  const [itemUrlDraft, setItemUrlDraft] = useState('')
  const [busyAction, setBusyAction] = useState<'none' | 'open-all' | 'capture'>('none')
  const [status, setStatus] = useState<SpacesStatusState>({ tone: 'info', text: '' })
  const [pendingUndoDelete, setPendingUndoDelete] = useState<PendingSpaceUndoDelete | null>(null)
  const [pendingUndoUnpin, setPendingUndoUnpin] = useState<PinnedUndoUnpinSnapshot | null>(null)

  const spacesStateRef = useRef<NewtabSpacesState>(DEFAULT_NEWTAB_SPACES_STATE)
  const hydratedRef = useRef(false)
  const loadErrorRef = useRef('')
  const inFlightWritesRef = useRef(0)
  const missedExternalSyncRef = useRef(false)
  const statusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingUndoDeleteRef = useRef<PendingSpaceUndoDelete | null>(null)
  const pendingUndoUnpinRef = useRef<PinnedUndoUnpinSnapshot | null>(null)
  const mountedRef = useRef(true)
  const onConsumeInitialTabHintRef = useRef(onConsumeInitialTabHint)
  onConsumeInitialTabHintRef.current = onConsumeInitialTabHint
  const safeBookmarks = bookmarks ?? []
  const bookmarkIdByNormalizedUrl = useMemo(() => {
    const map = new Map<string, string>()
    for (const bookmark of safeBookmarks) {
      const normalizedUrl = normalizeNewtabSpaceUrl(bookmark.url || '')
      if (normalizedUrl && !map.has(normalizedUrl)) {
        map.set(normalizedUrl, bookmark.id)
      }
    }
    return map
  }, [safeBookmarks])

  const clearStatusAndUndo = useCallback(() => {
    if (statusTimerRef.current) {
      clearTimeout(statusTimerRef.current)
      statusTimerRef.current = null
    }
    pendingUndoDeleteRef.current = null
    pendingUndoUnpinRef.current = null
    setPendingUndoDelete(null)
    setPendingUndoUnpin(null)
    setStatus({ tone: 'info', text: '' })
  }, [])

  const announceStatus = useCallback(
    (
      text: string,
      tone: NewtabWidgetToastTone = 'info',
      options: {
        durationMs?: number
        undoDelete?: PendingSpaceUndoDelete | null
        undoUnpin?: PinnedUndoUnpinSnapshot | null
      } = {}
    ) => {
      if (statusTimerRef.current) {
        clearTimeout(statusTimerRef.current)
        statusTimerRef.current = null
      }
      const nextUndo = options.undoDelete ?? null
      const nextUndoUnpin = options.undoUnpin ?? null
      pendingUndoDeleteRef.current = nextUndo
      pendingUndoUnpinRef.current = nextUndoUnpin
      setPendingUndoDelete(nextUndo)
      setPendingUndoUnpin(nextUndoUnpin)
      setStatus({ tone, text })
      if (text) {
        const durationMs = options.durationMs ?? STATUS_CLEAR_MS
        statusTimerRef.current = setTimeout(() => {
          statusTimerRef.current = null
          pendingUndoDeleteRef.current = null
          pendingUndoUnpinRef.current = null
          setPendingUndoDelete(null)
          setPendingUndoUnpin(null)
          setStatus({ tone: 'info', text: '' })
        }, durationMs)
      }
    },
    []
  )

  const pinnedState = useSpacesPinnedState({
    bookmarks,
    workspaceSettings,
    onNotify: announceStatus
  })
  const readLater = useSpacesReadLaterState(bookmarks)

  useEffect(() => {
    if (initialTabHint === PINNED_TAB_ID || initialTabHint === READ_LATER_TAB_ID) {
      setActiveSystemTab(initialTabHint)
      writePersistedSpacesSystemTab(initialTabHint)
      setInlineMode('none')
      onConsumeInitialTabHintRef.current?.()
    }
  }, [initialTabHint])

  const reloadSpaces = useCallback(async () => {
    loadErrorRef.current = ''
    setLoadError('')
    const result = await loadNewtabSpacesDetailed()
    if (!mountedRef.current) {
      return
    }
    if (result.ok) {
      spacesStateRef.current = result.state
      hydratedRef.current = true
      loadErrorRef.current = ''
      setSpacesState(result.state)
      setHydrated(true)
      setLoadError('')
      return
    }
    const message = result.error || '读取场景工作区失败，请重试。'
    hydratedRef.current = false
    loadErrorRef.current = message
    setHydrated(false)
    setLoadError(message)
    setInlineMode('none')
  }, [])

  const commitSpacesMutation = useCallback(
    (updater: (current: NewtabSpacesState) => NewtabSpacesState): boolean => {
      if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
        return false
      }
      const nextState = updater(spacesStateRef.current)
      if (nextState === spacesStateRef.current) {
        return false
      }
      spacesStateRef.current = nextState
      setSpacesState(nextState)
      inFlightWritesRef.current += 1
      void mutateNewtabSpaces(updater, nextState)
        .then((persisted) => {
          if (!mountedRef.current || inFlightWritesRef.current > 1) {
            return
          }
          spacesStateRef.current = persisted
          setSpacesState(persisted)
        })
        .catch(() => {
          if (mountedRef.current) {
            announceStatus('保存场景工作区失败，请重试。', 'error')
          }
        })
        .finally(() => {
          inFlightWritesRef.current = Math.max(0, inFlightWritesRef.current - 1)
          if (inFlightWritesRef.current === 0 && missedExternalSyncRef.current && mountedRef.current) {
            missedExternalSyncRef.current = false
            void reloadSpaces()
          }
        })
      return true
    },
    [announceStatus, reloadSpaces]
  )

  useEffect(() => {
    mountedRef.current = true
    void reloadSpaces()

    const storageOnChanged = typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined
    if (!storageOnChanged) {
      return () => {
        mountedRef.current = false
      }
    }

    const handleStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (areaName !== 'local' || !(NEWTAB_SPACES_STORAGE_KEY in changes) || !mountedRef.current) {
        return
      }
      if (inFlightWritesRef.current > 0) {
        missedExternalSyncRef.current = true
        return
      }
      const normalized = normalizeNewtabSpacesState(changes[NEWTAB_SPACES_STORAGE_KEY]?.newValue)
      spacesStateRef.current = normalized
      hydratedRef.current = true
      loadErrorRef.current = ''
      setSpacesState(normalized)
      setHydrated(true)
      setLoadError('')
    }

    storageOnChanged.addListener(handleStorageChanged)
    return () => {
      mountedRef.current = false
      storageOnChanged.removeListener(handleStorageChanged)
    }
  }, [reloadSpaces])

  useEffect(() => {
    return () => {
      if (statusTimerRef.current) {
        clearTimeout(statusTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    const handleExternalFocusTab = (event: Event) => {
      const requestedTab = extractFocusModuleTab(event, 'spaces')
      if (!requestedTab) {
        return
      }
      if (requestedTab === PINNED_TAB_ID || requestedTab === READ_LATER_TAB_ID) {
        setActiveSystemTab(requestedTab)
        writePersistedSpacesSystemTab(requestedTab)
        setInlineMode('none')
        readLater.closeComposer()
        onConsumeInitialTabHintRef.current?.()
        return
      }
      const matchingSpace = spacesStateRef.current.spaces.find(
        (space) => space.id === requestedTab
      )
      if (matchingSpace) {
        setActiveSystemTab(null)
        writePersistedSpacesSystemTab(null)
        setInlineMode('none')
        readLater.closeComposer()
        onConsumeInitialTabHintRef.current?.()
        commitSpacesMutation((current) => setActiveNewtabSpace(current, matchingSpace.id))
      }
    }
    window.addEventListener(NEWTAB_FOCUS_MODULE_TAB_EVENT, handleExternalFocusTab)
    return () => {
      window.removeEventListener(NEWTAB_FOCUS_MODULE_TAB_EVENT, handleExternalFocusTab)
    }
  }, [commitSpacesMutation, readLater.closeComposer])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        !hydratedRef.current ||
        Boolean(loadErrorRef.current) ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.repeat ||
        !event.altKey ||
        !event.shiftKey ||
        event.ctrlKey ||
        event.metaKey ||
        getNewtabZenMode() ||
        hasBlockingNewtabOverlay() ||
        Boolean(document.querySelector('[role="menu"]'))
      ) {
        return
      }
      if (isEditableTarget(event.target)) {
        return
      }
      const targetIndex = resolveSpaceShortcutIndex(event.code)
      if (targetIndex < 0) {
        return
      }
      const current = spacesStateRef.current
      const targetSpace = current.spaces[targetIndex]
      if (!targetSpace) {
        return
      }
      event.preventDefault()
      setActiveSystemTab(null)
      writePersistedSpacesSystemTab(null)
      setInlineMode('none')
      onConsumeInitialTabHintRef.current?.()
      if (current.activeSpaceId !== targetSpace.id) {
        commitSpacesMutation((latest) => setActiveNewtabSpace(latest, targetSpace.id))
      }
      announceStatus(`已切换到「${targetSpace.name}」`)
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [announceStatus, commitSpacesMutation])

  const activeSpace = useMemo(() => {
    return (
      spacesState.spaces.find((space) => space.id === spacesState.activeSpaceId) ??
      spacesState.spaces[0]
    )
  }, [spacesState])

  const quickBookmarkSuggestions = useMemo(() => {
    if (inlineMode !== 'add-item' || !activeSpace || safeBookmarks.length === 0) {
      return []
    }
    const existingUrls = new Set(activeSpace.items.map((item) => item.url))
    const query = `${itemTitleDraft} ${itemUrlDraft}`.trim().toLowerCase()
    const candidates: Array<{ id: string; title: string; url: string }> = []

    for (const bookmark of safeBookmarks) {
      const normalizedUrl = normalizeNewtabSpaceUrl(bookmark.url)
      if (!normalizedUrl || existingUrls.has(normalizedUrl)) {
        continue
      }
      const displayTitle = String(bookmark.title || '').trim() || extractNewtabSpaceHostname(normalizedUrl)
      if (
        query &&
        !displayTitle.toLowerCase().includes(query) &&
        !normalizedUrl.toLowerCase().includes(query)
      ) {
        continue
      }
      candidates.push({
        id: bookmark.id || normalizedUrl,
        title: displayTitle,
        url: normalizedUrl
      })
      if (candidates.length >= 4) {
        break
      }
    }

    return candidates
  }, [activeSpace, inlineMode, itemTitleDraft, itemUrlDraft, safeBookmarks])

  const handleSelectSpace = useCallback(
    (spaceId: string) => {
      if (spaceId === PINNED_TAB_ID || spaceId === READ_LATER_TAB_ID) {
        setActiveSystemTab(spaceId)
        writePersistedSpacesSystemTab(spaceId)
        setInlineMode('none')
        if (spaceId !== READ_LATER_TAB_ID) {
          readLater.closeComposer()
        }
        onConsumeInitialTabHintRef.current?.()
        return
      }
      setActiveSystemTab(null)
      writePersistedSpacesSystemTab(null)
      setInlineMode('none')
      readLater.closeComposer()
      onConsumeInitialTabHintRef.current?.()
      if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
        return
      }
      commitSpacesMutation((current) => setActiveNewtabSpace(current, spaceId))
    },
    [commitSpacesMutation, readLater.closeComposer]
  )

  const handleTabListKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      const orderedTabIds: string[] = [
        PINNED_TAB_ID,
        ...spacesStateRef.current.spaces.map((space) => space.id),
        READ_LATER_TAB_ID
      ]
      const total = orderedTabIds.length
      if (total <= 1) {
        return
      }
      const currentTabId = activeSystemTab ?? spacesStateRef.current.activeSpaceId
      const currentIndex = Math.max(0, orderedTabIds.indexOf(currentTabId))
      let nextIndex = -1
      if (event.key === 'ArrowRight') {
        nextIndex = (currentIndex + 1 + total) % total
      } else if (event.key === 'ArrowLeft') {
        nextIndex = (currentIndex - 1 + total) % total
      } else if (event.key === 'Home') {
        nextIndex = 0
      } else if (event.key === 'End') {
        nextIndex = total - 1
      }
      if (nextIndex < 0) {
        return
      }
      event.preventDefault()
      const nextTabId = orderedTabIds[nextIndex]
      if (!nextTabId) {
        return
      }
      handleSelectSpace(nextTabId)
      const escapedTabId =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(nextTabId)
          : nextTabId.replace(/["\\]/g, '\\$&')
      const tabButton = event.currentTarget.querySelector<HTMLButtonElement>(
        `[data-space-tab-id="${escapedTabId}"]`
      )
      tabButton?.focus()
    },
    [activeSystemTab, handleSelectSpace]
  )

  const handleStartCreate = useCallback(() => {
    if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
      return
    }
    if (spacesStateRef.current.spaces.length >= MAX_NEWTAB_SPACES) {
      announceStatus(`最多可创建 ${MAX_NEWTAB_SPACES} 个场景。`, 'error')
      return
    }
    setSpaceNameDraft('')
    setInlineMode((previous) => (previous === 'create' ? 'none' : 'create'))
  }, [announceStatus])

  const handleStartRename = useCallback(() => {
    if (!hydratedRef.current || Boolean(loadErrorRef.current) || !activeSpace) {
      return
    }
    setSpaceNameDraft(activeSpace.name)
    setInlineMode((previous) => (previous === 'rename' ? 'none' : 'rename'))
  }, [activeSpace])

  const handleCreateSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
        return
      }
      const trimmed = spaceNameDraft.trim()
      if (!trimmed) {
        announceStatus('请输入场景名称。', 'error')
        return
      }
      const created = commitSpacesMutation((current) => createNewtabSpace(current, trimmed))
      if (!created) {
        announceStatus(`最多可创建 ${MAX_NEWTAB_SPACES} 个场景。`, 'error')
        return
      }
      setActiveSystemTab(null)
      setSpaceNameDraft('')
      setInlineMode('none')
      announceStatus(`已新建场景「${trimmed.slice(0, MAX_NEWTAB_SPACE_NAME_LENGTH)}」`, 'success')
    },
    [announceStatus, commitSpacesMutation, spaceNameDraft]
  )

  const handleRenameSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      if (!hydratedRef.current || Boolean(loadErrorRef.current) || !activeSpace) {
        return
      }
      const trimmed = spaceNameDraft.trim()
      if (!trimmed) {
        announceStatus('场景名称不能为空。', 'error')
        return
      }
      const renamed = commitSpacesMutation((current) =>
        renameNewtabSpace(current, activeSpace.id, trimmed)
      )
      if (renamed) {
        announceStatus(`已重命名为「${trimmed.slice(0, MAX_NEWTAB_SPACE_NAME_LENGTH)}」`, 'success')
      }
      setInlineMode('none')
    },
    [activeSpace, announceStatus, commitSpacesMutation, spaceNameDraft]
  )

  const handleDeleteSpace = useCallback(() => {
    if (!hydratedRef.current || Boolean(loadErrorRef.current) || !activeSpace || spacesStateRef.current.spaces.length <= 1) {
      return
    }
    const deletedIndex = spacesStateRef.current.spaces.findIndex(
      (space) => space.id === activeSpace.id
    )
    const deletedSpaceSnapshot: NewtabSpace = {
      ...activeSpace,
      items: activeSpace.items.map((item) => ({ ...item }))
    }
    const deleted = commitSpacesMutation((current) =>
      deleteNewtabSpace(current, deletedSpaceSnapshot.id)
    )
    if (!deleted) {
      return
    }
    setInlineMode('none')
    announceStatus(`已删除场景「${deletedSpaceSnapshot.name}」`, 'info', {
      durationMs: SPACE_DELETE_UNDO_MS,
      undoDelete: {
        space: deletedSpaceSnapshot,
        index: deletedIndex >= 0 ? deletedIndex : spacesStateRef.current.spaces.length
      }
    })
  }, [activeSpace, announceStatus, commitSpacesMutation])

  const handleUndoDeleteSpace = useCallback(() => {
    const pending = pendingUndoDeleteRef.current
    if (!pending || !hydratedRef.current || Boolean(loadErrorRef.current)) {
      return
    }
    const restored = commitSpacesMutation((current) =>
      restoreNewtabSpace(current, pending.space, pending.index, true)
    )
    if (!restored) {
      announceStatus(`无法恢复场景，已达 ${MAX_NEWTAB_SPACES} 个上限。`, 'error')
      return
    }
    setActiveSystemTab(null)
    writePersistedSpacesSystemTab(null)
    announceStatus(`已恢复场景「${pending.space.name}」`, 'success')
  }, [announceStatus, commitSpacesMutation])

  const handleUndoUnpin = useCallback(() => {
    const pending = pendingUndoUnpinRef.current
    if (!pending) {
      return
    }
    clearStatusAndUndo()
    void pinnedState.restorePinnedBookmark(pending)
  }, [clearStatusAndUndo, pinnedState])

  const handleAddItemSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      if (!hydratedRef.current || Boolean(loadErrorRef.current) || !activeSpace) {
        return
      }
      if (activeSpace.items.length >= MAX_NEWTAB_SPACE_ITEMS) {
        announceStatus(`单个场景最多保留 ${MAX_NEWTAB_SPACE_ITEMS} 个网址。`, 'error')
        return
      }
      const resolvedUrl = resolveDraftUrl(itemUrlDraft)
      if (!resolvedUrl) {
        announceStatus('请输入有效的 http:// 或 https:// 网址。', 'error')
        return
      }
      const added = commitSpacesMutation((current) =>
        addItemToNewtabSpace(current, activeSpace.id, {
          title: itemTitleDraft,
          url: resolvedUrl
        })
      )
      if (!added) {
        announceStatus('该网址已在当前场景中。', 'info')
        return
      }
      setItemTitleDraft('')
      setItemUrlDraft('')
      setInlineMode('none')
      announceStatus('已添加到当前场景', 'success')
    },
    [activeSpace, announceStatus, commitSpacesMutation, itemTitleDraft, itemUrlDraft]
  )

  const handleAddSuggestion = useCallback(
    (suggestion: { title: string; url: string }) => {
      if (!hydratedRef.current || Boolean(loadErrorRef.current) || !activeSpace) {
        return
      }
      const added = commitSpacesMutation((current) =>
        addItemToNewtabSpace(current, activeSpace.id, {
          title: suggestion.title,
          url: suggestion.url
        })
      )
      if (!added) {
        announceStatus(
          activeSpace.items.length >= MAX_NEWTAB_SPACE_ITEMS
            ? `单个场景最多保留 ${MAX_NEWTAB_SPACE_ITEMS} 个网址。`
            : '该网址已在当前场景中。',
          'info'
        )
        return
      }
      announceStatus(`已加入「${suggestion.title}」`, 'success')
    },
    [activeSpace, announceStatus, commitSpacesMutation]
  )

  const handleRemoveItem = useCallback(
    (itemId: string) => {
      if (!hydratedRef.current || Boolean(loadErrorRef.current) || !activeSpace) {
        return
      }
      const removed = commitSpacesMutation((current) =>
        removeItemFromNewtabSpace(current, activeSpace.id, itemId)
      )
      if (!removed) {
        return
      }
      announceStatus('已从当前场景移除')
    },
    [activeSpace, announceStatus, commitSpacesMutation]
  )

  const handleCaptureCurrentWindowTabs = useCallback(async () => {
    if (!hydratedRef.current || Boolean(loadErrorRef.current) || !activeSpace || busyAction !== 'none') {
      return
    }
    if (activeSpace.items.length >= MAX_NEWTAB_SPACE_ITEMS) {
      announceStatus(`当前场景已满（最多 ${MAX_NEWTAB_SPACE_ITEMS} 个网址）。`, 'error')
      return
    }

    setBusyAction('capture')
    try {
      const granted = await requestTabsOptionalPermission()
      if (!granted) {
        announceStatus('需要“标签页”权限才能收入当前窗口网页。', 'error')
        return
      }
      const rawTabs = await queryCurrentWindowTabs()
      const saveableTabs = collectSaveableWindowTabs(rawTabs)
      if (saveableTabs.length === 0) {
        announceStatus('当前窗口没有可收入的网页标签页。', 'info')
        return
      }
      const currentSpaceBefore = spacesStateRef.current.spaces.find(
        (space) => space.id === activeSpace.id
      )
      const previousCount = currentSpaceBefore?.items.length ?? activeSpace.items.length
      const changed = commitSpacesMutation((current) =>
        addItemsToNewtabSpace(current, activeSpace.id, saveableTabs)
      )
      const updatedSpace = spacesStateRef.current.spaces.find(
        (space) => space.id === activeSpace.id
      )
      const addedCount = (updatedSpace?.items.length ?? previousCount) - previousCount
      if (!changed || addedCount <= 0) {
        announceStatus('当前窗口网页已全部在场景中。', 'info')
        return
      }
      announceStatus(`已收入 ${addedCount} 个窗口标签页`, 'success')
    } catch {
      announceStatus('读取当前窗口标签页失败，请重试。', 'error')
    } finally {
      setBusyAction('none')
    }
  }, [activeSpace, announceStatus, busyAction, commitSpacesMutation])

  const handleOpenAllInTabGroup = useCallback(async () => {
    if (!hydratedRef.current || Boolean(loadErrorRef.current) || !activeSpace || activeSpace.items.length === 0 || busyAction !== 'none') {
      return
    }

    setBusyAction('open-all')
    try {
      const openOptions = {
        bookmarks: activeSpace.items.map((item) => ({ title: item.title, url: item.url })),
        groupTitle: activeSpace.name
      }
      const result = typeof chrome !== 'undefined' && typeof chrome.tabs?.create === 'function'
        ? await openBookmarksInChromeTabGroup(openOptions, createChromeTab)
        : await openBookmarksInTabGroup(openOptions, {
            createTab: async (tabOptions) => (await createChromeTab(tabOptions)) || {}
          })

      if (result.openedCount <= 0) {
        announceStatus('当前场景暂无可打开的网页。', 'error')
      } else if (result.grouped) {
        announceStatus(`已在标签页组「${activeSpace.name}」中打开 ${result.openedCount} 个网页`, 'success')
      } else {
        announceStatus(`已打开 ${result.openedCount} 个网页`, 'success')
      }
    } catch {
      announceStatus('整组打开失败，请重试。', 'error')
    } finally {
      setBusyAction('none')
    }
  }, [activeSpace, announceStatus, busyAction])

  if (!activeSpace) {
    return null
  }

  const isPinnedActive = activeSystemTab === PINNED_TAB_ID
  const isReadLaterActive = activeSystemTab === READ_LATER_TAB_ID
  const isCustomSpaceActive = activeSystemTab === null
  const isInteractive = hydrated && !loadError
  const canCreateMore = spacesState.spaces.length < MAX_NEWTAB_SPACES
  const canDeleteSpace = spacesState.spaces.length > 1
  const activeTabId = activeSystemTab ?? activeSpace.id

  const activeToast = isReadLaterActive
    ? {
        message: readLater.saveError
          ? readLater.saveError
          : readLater.doneUndo
            ? `已标为已读「${readLater.doneUndo.title}」`
            : readLater.statusNotice,
        tone: (readLater.saveError ? 'error' : 'info') as NewtabWidgetToastTone,
        actionLabel: readLater.saveError ? '重试保存' : readLater.doneUndo ? '撤销' : undefined,
        onAction: readLater.saveError
          ? readLater.handleRetrySave
          : readLater.doneUndo
            ? readLater.handleUndoMarkDone
            : undefined,
        onDismiss: readLater.saveError
          ? undefined
          : readLater.doneUndo
            ? readLater.clearDoneUndo
            : readLater.statusNotice
              ? () => readLater.setStatusNotice('')
              : undefined
      }
    : {
        message: status.text,
        tone: status.tone,
        actionLabel: pendingUndoDelete || pendingUndoUnpin ? '撤销' : undefined,
        onAction: pendingUndoDelete
          ? handleUndoDeleteSpace
          : pendingUndoUnpin
            ? handleUndoUnpin
            : undefined,
        onDismiss: status.text ? clearStatusAndUndo : undefined
      }

  return (
    <NewtabGlassSurface
      as="section"
      tone="surface"
      id="newtab-spaces-module"
      aria-labelledby="newtab-spaces-heading"
      onContextMenu={stopModuleContextMenu}
      className="@container/spaces newtab-widget-card relative flex h-full w-full min-w-0 flex-col gap-2.5 overflow-hidden rounded-ds-lg border p-3.5 text-ds-text-primary"
    >
      <header
        data-widget-drag-handle="true"
        className="flex h-7 shrink-0 min-w-0 items-center justify-between gap-2"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <Icon
            name="Layers"
            size={14}
            className="shrink-0 text-ds-text-secondary"
            aria-hidden="true"
          />
          <h2
            id="newtab-spaces-heading"
            className="m-0 truncate text-[13px] font-semibold leading-5 text-ds-text-primary"
          >
            场景工作区
          </h2>
          {isPinnedActive ? (
            pinnedState.pinnedItems.length > 0 ? (
              <span
                aria-label={`共 ${pinnedState.pinnedItems.length} 个固定入口`}
                className="inline-flex h-5 shrink-0 items-center rounded-full bg-ds-surface-2 px-2 text-xs font-medium tabular-nums leading-none text-ds-text-secondary"
              >
                {`${pinnedState.pinnedItems.length} 项`}
              </span>
            ) : null
          ) : isReadLaterActive ? (
            <span
              aria-label={`${readLater.counts.unreadCount} 条待读`}
              className="inline-flex h-5 shrink-0 items-center rounded-full bg-ds-surface-2 px-2 text-xs font-medium tabular-nums leading-none text-ds-text-secondary"
            >
              {`待读 ${readLater.counts.unreadCount}`}
            </span>
          ) : (
            <span
              aria-label={`当前场景共 ${activeSpace.items.length} 个网址，上限 ${MAX_NEWTAB_SPACE_ITEMS} 个`}
              className="inline-flex h-5 shrink-0 items-center rounded-full bg-ds-surface-2 px-2 text-xs font-medium tabular-nums leading-none text-ds-text-secondary"
            >
              {`${activeSpace.items.length}/${MAX_NEWTAB_SPACE_ITEMS}`}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {isPinnedActive ? (
            <Button
              id="newtab-speed-dial-open-group"
              type="button"
              unstyled
              disabled={pinnedState.openingGroup || pinnedState.pinnedItems.length === 0}
              onClick={() => void pinnedState.openAllPinnedInTabGroup()}
              title="以标签页组打开全部固定入口"
              aria-label="以标签页组打开全部固定入口"
              className={ACTION_CHIP_CLASS}
            >
              <Icon name="Layers" size={12} aria-hidden="true" />
              <span>标签页组打开全部</span>
            </Button>
          ) : isReadLaterActive ? (
            <>
              <Button
                id="newtab-read-later-open-group"
                type="button"
                unstyled
                disabled={!readLater.canMutate || readLater.openingGroup || readLater.counts.unreadCount === 0}
                onClick={() => void readLater.handleOpenUnreadInTabGroup()}
                title="以标签页组打开全部未读"
                aria-label="以标签页组打开全部未读"
                className={ACTION_CHIP_CLASS}
              >
                <Icon name="ExternalLink" size={12} aria-hidden="true" />
                <span>标签页组打开</span>
              </Button>
              <SpacesReadLaterAddPopover controller={readLater} />
            </>
          ) : (
            <>
              <NewtabWidgetHeaderButton
                id="newtab-space-capture-tabs"
                disabled={!isInteractive || busyAction !== 'none'}
                aria-label="收入当前窗口标签页"
                title="收入当前窗口标签页"
                onClick={() => void handleCaptureCurrentWindowTabs()}
              >
                <Icon name="FolderPlus" size={13} aria-hidden="true" />
              </NewtabWidgetHeaderButton>
              <Popover
                open={inlineMode === 'add-item'}
                onOpenChange={(nextOpen) => {
                  if (nextOpen) {
                    setInlineMode('add-item')
                  } else if (inlineMode === 'add-item') {
                    setInlineMode('none')
                  }
                }}
                align="end"
                side={popoverSide}
              collisionPadding={12}
                sideOffset={8}
                keepMounted={false}
                showArrow={false}
                popupClassName="w-[min(308px,calc(100vw-2rem))] max-w-none gap-2 p-2.5"
                trigger={
                  <NewtabWidgetHeaderButton
                    id="newtab-space-add-toggle"
                    active={inlineMode === 'add-item'}
                    disabled={!isInteractive}
                    aria-expanded={inlineMode === 'add-item'}
                    aria-label={inlineMode === 'add-item' ? '收起添加网址表单' : '添加网址'}
                    title="添加网址"
                  >
                    <Icon name={inlineMode === 'add-item' ? 'X' : 'Plus'} size={13} aria-hidden="true" />
                  </NewtabWidgetHeaderButton>
                }
              >
                <div className="flex flex-col gap-2">
                  <form onSubmit={handleAddItemSubmit} className="flex min-w-0 flex-col gap-1.5">
                    <Input
                      type="text"
                      aria-label="网页地址"
                      placeholder="https://example.com"
                      value={itemUrlDraft}
                      onChange={(event) => setItemUrlDraft(event.currentTarget.value)}
                      className={INLINE_INPUT_CLASS}
                      unstyled
                      autoFocus
                    />
                    <div className="flex min-w-0 items-center gap-1.5">
                      <Input
                        type="text"
                        aria-label="网页标题"
                        placeholder="标题（选填）"
                        value={itemTitleDraft}
                        onChange={(event) => setItemTitleDraft(event.currentTarget.value)}
                        className={cx(INLINE_INPUT_CLASS, 'flex-1')}
                        unstyled
                      />
                      <Button type="submit" unstyled className={PRIMARY_CHIP_CLASS}>
                        添加
                      </Button>
                    </div>
                  </form>

                  {quickBookmarkSuggestions.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1" aria-label="快捷书签推荐">
                      <span className="inline-flex items-center gap-1 text-xs text-ds-text-muted">
                        <Icon name="Bookmark" size={12} aria-hidden="true" />
                        <span>书签快选</span>
                      </span>
                      {quickBookmarkSuggestions.map((suggestion) => (
                        <Button
                          key={suggestion.id}
                          type="button"
                          unstyled
                          title={suggestion.url}
                          onClick={() => handleAddSuggestion(suggestion)}
                          className="inline-flex h-6 max-w-[160px] cursor-pointer items-center gap-1 rounded-full border border-ds-border-subtle bg-ds-surface-1 px-2 text-xs text-ds-text-secondary transition-colors duration-ds-fast hover:border-ds-border-hover hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
                        >
                          <Icon name="Plus" size={11} aria-hidden="true" />
                          <span className="truncate">{suggestion.title}</span>
                        </Button>
                      ))}
                    </div>
                  ) : null}
                </div>
              </Popover>
              <Button
                id="newtab-space-open-all"
                type="button"
                unstyled
                disabled={!isInteractive || busyAction !== 'none' || activeSpace.items.length === 0}
                onClick={() => void handleOpenAllInTabGroup()}
                className={ACTION_CHIP_CLASS}
              >
                <Icon name="ExternalLink" size={12} aria-hidden="true" />
                <span>整组打开</span>
              </Button>
            </>
          )}
        </div>
      </header>

      <div className="flex h-7 shrink-0 min-w-0 items-center justify-between gap-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          <div
            id="newtab-spaces-tabs"
            role="tablist"
            aria-label="场景工作区视图"
            onKeyDown={handleTabListKeyDown}
            className="flex min-w-0 items-center gap-1"
          >
            <Button
              type="button"
              role="tab"
              id="newtab-spaces-tab-pinned"
              data-space-tab-id={PINNED_TAB_ID}
              tabIndex={isPinnedActive ? 0 : -1}
              aria-selected={isPinnedActive}
              aria-controls="newtab-spaces-panel"
              unstyled
              onClick={() => handleSelectSpace(PINNED_TAB_ID)}
              className={cx(
                'inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-xs font-medium leading-none transition-colors duration-ds-fast ease-ds-standard focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]',
                isPinnedActive
                  ? 'border-ds-accent-line bg-ds-accent-soft text-ds-text-primary'
                  : 'border-transparent bg-ds-surface-1 text-ds-text-secondary hover:bg-ds-surface-2 hover:text-ds-text-primary'
              )}
            >
              <Icon name="Pin" size={11} aria-hidden="true" />
              <span>固定入口</span>
              {pinnedState.pinnedItems.length > 0 ? (
                <span className="text-[11px] tabular-nums text-ds-text-muted">
                  {pinnedState.pinnedItems.length}
                </span>
              ) : null}
            </Button>

            {spacesState.spaces.map((space, index) => {
              const isActive = isCustomSpaceActive && space.id === activeSpace.id
              return (
                <Button
                  key={space.id}
                  type="button"
                  role="tab"
                  data-space-tab-id={space.id}
                  tabIndex={isActive ? 0 : -1}
                  aria-selected={isActive}
                  aria-controls="newtab-spaces-panel"
                  title={`${space.name}（Alt+Shift+${index + 1}）`}
                  unstyled
                  onClick={() => handleSelectSpace(space.id)}
                  className={cx(
                    'inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-xs font-medium leading-none transition-colors duration-ds-fast ease-ds-standard focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]',
                    isActive
                      ? 'border-ds-accent-line bg-ds-accent-soft text-ds-text-primary'
                      : 'border-transparent bg-ds-surface-1 text-ds-text-secondary hover:bg-ds-surface-2 hover:text-ds-text-primary'
                  )}
                >
                  <span className="max-w-[96px] truncate">{space.name}</span>
                </Button>
              )
            })}

            <Button
              type="button"
              role="tab"
              id="newtab-spaces-tab-read-later"
              data-space-tab-id={READ_LATER_TAB_ID}
              tabIndex={isReadLaterActive ? 0 : -1}
              aria-selected={isReadLaterActive}
              aria-controls="newtab-spaces-panel"
              unstyled
              onClick={() => handleSelectSpace(READ_LATER_TAB_ID)}
              className={cx(
                'inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-xs font-medium leading-none transition-colors duration-ds-fast ease-ds-standard focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]',
                isReadLaterActive
                  ? 'border-ds-accent-line bg-ds-accent-soft text-ds-text-primary'
                  : 'border-transparent bg-ds-surface-1 text-ds-text-secondary hover:bg-ds-surface-2 hover:text-ds-text-primary'
              )}
            >
              <Icon name="Bookmark" size={11} aria-hidden="true" />
              <span>稍后阅读</span>
              {readLater.counts.unreadCount > 0 ? (
                <span
                  aria-label={`${readLater.counts.unreadCount} 条未读`}
                  className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-ds-accent-soft px-1 text-[11px] font-medium tabular-nums leading-none text-ds-accent-text"
                >
                  {readLater.counts.unreadCount}
                </span>
              ) : null}
            </Button>
          </div>

          {canCreateMore ? (
            <Popover
              open={inlineMode === 'create'}
              onOpenChange={(nextOpen) => {
                if (nextOpen) {
                  handleStartCreate()
                } else if (inlineMode === 'create') {
                  setInlineMode('none')
                }
              }}
              align="start"
              side={popoverSide}
              collisionPadding={12}
              sideOffset={8}
              keepMounted={false}
              showArrow={false}
              popupClassName="w-[min(264px,calc(100vw-2rem))] max-w-none gap-2 p-2.5"
              trigger={
                <NewtabWidgetHeaderButton
                  id="newtab-space-create-trigger"
                  active={inlineMode === 'create'}
                  disabled={!isInteractive}
                  aria-expanded={inlineMode === 'create'}
                  aria-label="新建场景"
                  title="新建场景"
                >
                  <Icon name="Plus" size={13} aria-hidden="true" />
                </NewtabWidgetHeaderButton>
              }
            >
              <form onSubmit={handleCreateSubmit} className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-medium text-ds-text-secondary">新建场景</span>
                  <span className="shrink-0 text-xs tabular-nums text-ds-text-muted">
                    {`${spacesState.spaces.length}/${MAX_NEWTAB_SPACES}`}
                  </span>
                </div>
                <Input
                  type="text"
                  maxLength={MAX_NEWTAB_SPACE_NAME_LENGTH}
                  aria-label="新场景名称"
                  placeholder="输入新场景名称…"
                  value={spaceNameDraft}
                  onChange={(event) => setSpaceNameDraft(event.currentTarget.value)}
                  className={INLINE_INPUT_CLASS}
                  unstyled
                  autoFocus
                />
                <div className="flex items-center justify-end gap-1.5">
                  <Button
                    type="button"
                    unstyled
                    aria-label="取消"
                    onClick={() => setInlineMode('none')}
                    className={ACTION_CHIP_CLASS}
                  >
                    取消
                  </Button>
                  <Button type="submit" unstyled className={PRIMARY_CHIP_CLASS}>
                    <Icon name="Check" size={12} aria-hidden="true" />
                    <span>创建</span>
                  </Button>
                </div>
              </form>
            </Popover>
          ) : null}
        </div>

        {isCustomSpaceActive ? (
          <div className="flex shrink-0 items-center gap-0.5">
            <Popover
              open={inlineMode === 'rename'}
              onOpenChange={(nextOpen) => {
                if (nextOpen) {
                  handleStartRename()
                } else if (inlineMode === 'rename') {
                  setInlineMode('none')
                }
              }}
              align="end"
              side={popoverSide}
              collisionPadding={12}
              sideOffset={8}
              keepMounted={false}
              showArrow={false}
              popupClassName="w-[min(264px,calc(100vw-2rem))] max-w-none gap-2 p-2.5"
              trigger={
                <NewtabWidgetHeaderButton
                  active={inlineMode === 'rename'}
                  disabled={!isInteractive}
                  aria-expanded={inlineMode === 'rename'}
                  aria-label={`重命名场景：${activeSpace.name}`}
                  title="重命名当前场景"
                >
                  <Icon name="Pencil" size={12} aria-hidden="true" />
                </NewtabWidgetHeaderButton>
              }
            >
              <form onSubmit={handleRenameSubmit} className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-medium text-ds-text-secondary">
                    {`重命名「${activeSpace.name}」`}
                  </span>
                </div>
                <Input
                  type="text"
                  maxLength={MAX_NEWTAB_SPACE_NAME_LENGTH}
                  aria-label="重命名场景"
                  placeholder="输入新的场景名称…"
                  value={spaceNameDraft}
                  onChange={(event) => setSpaceNameDraft(event.currentTarget.value)}
                  className={INLINE_INPUT_CLASS}
                  unstyled
                  autoFocus
                />
                <div className="flex items-center justify-end gap-1.5">
                  <Button
                    type="button"
                    unstyled
                    aria-label="取消"
                    onClick={() => setInlineMode('none')}
                    className={ACTION_CHIP_CLASS}
                  >
                    取消
                  </Button>
                  <Button type="submit" unstyled className={PRIMARY_CHIP_CLASS}>
                    <Icon name="Check" size={12} aria-hidden="true" />
                    <span>保存</span>
                  </Button>
                </div>
              </form>
            </Popover>
            <NewtabWidgetHeaderButton
              disabled={!isInteractive || !canDeleteSpace}
              aria-label={`删除场景：${activeSpace.name}`}
              title={canDeleteSpace ? '删除当前场景' : '至少保留一个场景'}
              onClick={handleDeleteSpace}
            >
              <Icon name="Trash2" size={12} aria-hidden="true" />
            </NewtabWidgetHeaderButton>
          </div>
        ) : null}
      </div>

      <div
        id="newtab-spaces-panel"
        role="tabpanel"
        aria-label={
          isPinnedActive
            ? '固定入口'
            : isReadLaterActive
              ? '稍后阅读'
              : activeSpace.name
        }
        data-active-tab={activeTabId}
        className="min-h-0 flex-1 overflow-y-auto pr-0.5"
      >
        {isPinnedActive ? (
          <SpacesPinnedTab
            hydrated={pinnedState.workspaceHydrated}
            items={pinnedState.pinnedItems}
            bookmarkMap={pinnedState.bookmarkMap}
            reordering={pinnedState.reordering}
            openInNewTab={openInNewTab}
            onOpenBookmarkMenu={onOpenBookmarkMenu}
            onRecordOpen={onRecordOpen}
            onReorder={pinnedState.persistReorder}
            onUnpin={pinnedState.unpinBookmark}
            onLinkError={(message) => announceStatus(message, 'error')}
          />
        ) : isReadLaterActive ? (
          <SpacesReadLaterTab
            controller={readLater}
            openInNewTab={openInNewTab}
            onRecordOpen={onRecordOpen}
          />
        ) : loadError ? (
          <div className="flex h-full min-h-[76px] flex-col items-center justify-center gap-2 px-3 py-4 text-center">
            <p className="m-0 text-xs leading-relaxed text-ds-danger-text">
              场景工作区读取失败，已保护原有数据（只读）。
            </p>
            <Button
              type="button"
              unstyled
              onClick={() => void reloadSpaces()}
              className={ACTION_CHIP_CLASS}
            >
              <Icon name="RefreshCw" size={12} aria-hidden="true" />
              <span>重试读取</span>
            </Button>
          </div>
        ) : !hydrated ? (
          <div
            role="status"
            aria-live="polite"
            className="flex h-full min-h-[76px] items-center justify-center px-3 py-4 text-center text-xs leading-relaxed text-ds-text-secondary"
          >
            正在读取场景工作区…
          </div>
        ) : activeSpace.items.length === 0 ? (
          <div className="flex h-full min-h-[76px] flex-col items-center justify-center gap-2.5 px-3 py-4 text-center">
            <span className="text-xs text-ds-text-secondary">「{activeSpace.name}」暂无网页</span>
            <div className="flex flex-wrap items-center justify-center gap-1.5">
              <Button
                type="button"
                unstyled
                disabled={!isInteractive || busyAction !== 'none'}
                onClick={() => void handleCaptureCurrentWindowTabs()}
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border border-ds-border bg-ds-surface-1 px-2.5 text-xs font-medium leading-none text-ds-text-primary transition-colors duration-ds-fast hover:border-ds-border-hover hover:bg-ds-hover focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-45"
              >
                <Icon name="FolderPlus" size={12} aria-hidden="true" />
                <span>收入当前标签</span>
              </Button>
              <Button
                type="button"
                unstyled
                disabled={!isInteractive}
                onClick={() => setInlineMode('add-item')}
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border border-ds-border-subtle bg-ds-surface-1 px-2.5 text-xs font-medium leading-none text-ds-text-secondary transition-colors duration-ds-fast hover:border-ds-border-hover hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-45"
              >
                <Icon name="Plus" size={12} aria-hidden="true" />
                <span>添加网址</span>
              </Button>
            </div>
          </div>
        ) : (
          <ul className="m-0 grid list-none grid-cols-1 gap-1.5 p-0 @[460px]/spaces:grid-cols-2">
            {activeSpace.items.map((item) => {
              const hostname = extractNewtabSpaceHostname(item.url) || item.url
              return (
                <li
                  key={item.id}
                  className="group flex min-w-0 items-center gap-2 rounded-ds-md border border-ds-border-subtle bg-ds-surface-1 px-2 py-1.5 transition-colors duration-ds-fast ease-ds-standard hover:border-ds-border hover:bg-ds-surface-2"
                >
                  <a
                    href={item.url}
                    target={openInNewTab ? '_blank' : undefined}
                    rel={openInNewTab ? 'noopener noreferrer' : undefined}
                    onClick={(event) => {
                      const normalizedUrl = normalizeNewtabSpaceUrl(item.url)
                      const matchedBookmarkId = normalizedUrl
                        ? bookmarkIdByNormalizedUrl.get(normalizedUrl)
                        : undefined
                      openHttpLinkFromWidget(event, item.url, {
                        openInNewTab,
                        recordPayload: matchedBookmarkId
                          ? { id: matchedBookmarkId, url: item.url, title: item.title }
                          : undefined,
                        onRecordOpen,
                        onError: (message) => announceStatus(message, 'error')
                      })
                    }}
                    title={`${item.title} — ${item.url}`}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left no-underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
                  >
                    <SpaceItemIcon url={item.url} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-medium leading-4 text-ds-text-primary">
                        {item.title}
                      </span>
                      <span className="mt-0.5 block truncate text-xs leading-4 text-ds-text-muted">
                        {hostname}
                      </span>
                    </span>
                  </a>

                  <Button
                    type="button"
                    unstyled
                    disabled={!isInteractive}
                    aria-label={`移除 ${item.title}`}
                    title="移除"
                    onClick={() => handleRemoveItem(item.id)}
                    className="inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-ds-xs text-ds-text-muted opacity-0 transition-[background-color,color,opacity] duration-ds-fast hover:bg-ds-hover hover:text-ds-text-primary focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] group-hover:opacity-100 group-focus-within:opacity-100"
                  >
                    <Icon name="X" size={12} aria-hidden="true" />
                  </Button>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <NewtabWidgetToastOverlay
        message={activeToast.message}
        tone={activeToast.tone}
        actionLabel={activeToast.actionLabel}
        onAction={activeToast.onAction}
        onDismiss={activeToast.onDismiss}
      />
    </NewtabGlassSurface>
  )
}
