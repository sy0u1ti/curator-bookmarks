import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent
} from 'react'
import { Button } from '../../ui/base/Button'
import { TabsList, TabsRoot, TabsTab } from '../../ui/base/Tabs'
import { Textarea } from '../../ui/base/Textarea'
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import {
  DEFAULT_NEWTAB_NOTES_STATE,
  MAX_NEWTAB_NOTES_LENGTH,
  NEWTAB_NOTES_STORAGE_KEY,
  getNewtabNotesStats,
  loadNewtabNotesDetailed,
  saveNewtabNotesState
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
import {
  NotesSnippetsEditorPopover,
  NotesSnippetsTab,
  useNotesSnippetsState
} from './widgets/NotesSnippetsTab'
import {
  NEWTAB_FOCUS_MODULE_TAB_EVENT,
  extractFocusModuleTab,
  stopModuleContextMenu
} from './widgets/types'

export type NotesTabKey = 'notes' | 'snippets'

export interface NewtabNotesModuleProps {
  initialTabHint?: 'snippets' | null
  onConsumeInitialTabHint?: () => void
}

const AUTOSAVE_DELAY_MS = 300
const COPY_FEEDBACK_MS = 1800
const UNDO_CLEAR_WINDOW_MS = 6000

const TAB_BUTTON_BASE_CLASS =
  'inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-ds-xs px-2 text-xs font-medium leading-none transition-colors duration-ds-fast ease-ds-standard focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]'

function isNotesTabKey(value: string | null | undefined): value is NotesTabKey {
  return value === 'notes' || value === 'snippets'
}

function readPersistedNotesTab(): NotesTabKey | null {
  const stored = readPersistedModuleSubTab('notes')
  return isNotesTabKey(stored) ? stored : null
}

function writePersistedNotesTab(tab: NotesTabKey): void {
  writePersistedModuleSubTab('notes', tab)
}

function buildMarkdownFilename(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `curator-notes-${year}-${month}-${day}.md`
}

export function NewtabNotesModule({
  initialTabHint = null,
  onConsumeInitialTabHint
}: NewtabNotesModuleProps = {}) {
  const [activeTab, setActiveTab] = useState<NotesTabKey>(() => {
    if (initialTabHint === 'snippets') {
      return 'snippets'
    }
    return readPersistedNotesTab() ?? 'notes'
  })
  const [content, setContent] = useState(DEFAULT_NEWTAB_NOTES_STATE.content)
  const [hydrated, setHydrated] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [copied, setCopied] = useState(false)
  const [undoSnapshot, setUndoSnapshot] = useState<string | null>(null)
  const [externalDraftContent, setExternalDraftContent] = useState<string | null>(null)
  const [announcement, setAnnouncement] = useState('')

  const activeTabRef = useRef<NotesTabKey>(activeTab)
  const onConsumeInitialTabHintRef = useRef(onConsumeInitialTabHint)
  onConsumeInitialTabHintRef.current = onConsumeInitialTabHint
  const contentRef = useRef(DEFAULT_NEWTAB_NOTES_STATE.content)
  const lastSavedContentRef = useRef(DEFAULT_NEWTAB_NOTES_STATE.content)
  const hydratedRef = useRef(false)
  const loadErrorRef = useRef('')
  const mountedRef = useRef(true)
  const loadRequestIdRef = useRef(0)
  const dirtyRef = useRef(false)
  const editVersionRef = useRef(0)
  const saveRequestIdRef = useRef(0)
  const inFlightSavesRef = useRef<Array<{ id: number; content: string }>>([])
  const externalDraftRef = useRef<string | null>(null)
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const snippets = useNotesSnippetsState()

  const persistContent = useCallback((nextContent: string) => {
    if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
      return
    }
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
    const targetEditVersion = editVersionRef.current
    const saveRequestId = saveRequestIdRef.current + 1
    saveRequestIdRef.current = saveRequestId
    inFlightSavesRef.current = [...inFlightSavesRef.current, { id: saveRequestId, content: nextContent }]
    externalDraftRef.current = null
    setExternalDraftContent(null)
    if (mountedRef.current) {
      setSaveError('')
    }
    void saveNewtabNotesState(nextContent)
      .then(() => {
        lastSavedContentRef.current = nextContent
        if (editVersionRef.current === targetEditVersion) {
          dirtyRef.current = false
        }
        if (mountedRef.current && saveRequestIdRef.current === saveRequestId) {
          setSaveError('')
        }
      })
      .catch((error) => {
        dirtyRef.current = true
        if (mountedRef.current && saveRequestIdRef.current === saveRequestId) {
          const message =
            error instanceof Error && error.message.trim()
              ? error.message.trim()
              : '保存便签失败，请重试'
          setSaveError(message)
          setAnnouncement('便签保存失败，草稿已保留')
        }
      })
      .finally(() => {
        inFlightSavesRef.current = inFlightSavesRef.current.filter((entry) => entry.id !== saveRequestId)
      })
  }, [])

  const flushPendingSave = useCallback(() => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
    if (
      !hydratedRef.current ||
      Boolean(loadErrorRef.current) ||
      !dirtyRef.current ||
      externalDraftRef.current !== null
    ) {
      return
    }
    persistContent(contentRef.current)
  }, [persistContent])

  const handleSelectTab = useCallback(
    (nextTab: NotesTabKey) => {
      if (activeTabRef.current === 'notes' && nextTab !== 'notes') {
        flushPendingSave()
      }
      if (activeTabRef.current === 'snippets' && nextTab !== 'snippets') {
        snippets.closeForm(false)
      }
      activeTabRef.current = nextTab
      setActiveTab(nextTab)
      writePersistedNotesTab(nextTab)
      onConsumeInitialTabHintRef.current?.()
    },
    [flushPendingSave, snippets.closeForm]
  )

  useEffect(() => {
    if (initialTabHint === 'snippets') {
      activeTabRef.current = 'snippets'
      setActiveTab('snippets')
      writePersistedNotesTab('snippets')
      onConsumeInitialTabHintRef.current?.()
    }
  }, [initialTabHint])

  useEffect(() => {
    const handleFocusTab = (event: Event) => {
      const requestedTab = extractFocusModuleTab(event, 'notes')
      if (isNotesTabKey(requestedTab)) {
        handleSelectTab(requestedTab)
      }
    }
    window.addEventListener(NEWTAB_FOCUS_MODULE_TAB_EVENT, handleFocusTab)
    return () => {
      window.removeEventListener(NEWTAB_FOCUS_MODULE_TAB_EVENT, handleFocusTab)
    }
  }, [handleSelectTab])

  const clearUndoState = useCallback(() => {
    if (undoTimerRef.current) {
      clearTimeout(undoTimerRef.current)
      undoTimerRef.current = null
    }
    setUndoSnapshot(null)
  }, [])

  const reloadNotes = useCallback(async () => {
    const requestId = loadRequestIdRef.current + 1
    loadRequestIdRef.current = requestId
    loadErrorRef.current = ''
    setLoadError('')

    const result = await loadNewtabNotesDetailed()
    if (!mountedRef.current || loadRequestIdRef.current !== requestId) {
      return
    }

    if (result.ok) {
      hydratedRef.current = true
      loadErrorRef.current = ''
      setHydrated(true)
      setLoadError('')
      if (!dirtyRef.current) {
        const loadedContent = result.state.content ?? ''
        contentRef.current = loadedContent
        lastSavedContentRef.current = loadedContent
        setContent(loadedContent)
      }
      return
    }

    const message = result.error || '读取便签失败'
    hydratedRef.current = false
    loadErrorRef.current = message
    setHydrated(false)
    setLoadError(message)
    setAnnouncement('便签读取失败，请重试')
  }, [])

  useEffect(() => {
    mountedRef.current = true
    void reloadNotes()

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
      if (areaName !== 'local' || !(NEWTAB_NOTES_STORAGE_KEY in changes) || !mountedRef.current) {
        return
      }
      const rawValue = changes[NEWTAB_NOTES_STORAGE_KEY]?.newValue as { content?: unknown } | string | undefined
      const incomingContent = typeof rawValue === 'string'
        ? rawValue
        : typeof rawValue?.content === 'string'
          ? rawValue.content
          : ''

      if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
        if (saveTimerRef.current) {
          clearTimeout(saveTimerRef.current)
          saveTimerRef.current = null
        }
        dirtyRef.current = false
        editVersionRef.current += 1
        externalDraftRef.current = null
        hydratedRef.current = true
        loadErrorRef.current = ''
        contentRef.current = incomingContent
        lastSavedContentRef.current = incomingContent
        setExternalDraftContent(null)
        setHydrated(true)
        setLoadError('')
        setSaveError('')
        setContent(incomingContent)
        return
      }

      if (
        incomingContent === contentRef.current ||
        inFlightSavesRef.current.some((entry) => entry.content === incomingContent) ||
        (incomingContent === lastSavedContentRef.current && externalDraftRef.current === null)
      ) {
        if (incomingContent === contentRef.current && externalDraftRef.current !== null) {
          externalDraftRef.current = null
          setExternalDraftContent(null)
        }
        return
      }

      if (dirtyRef.current) {
        if (saveTimerRef.current) {
          clearTimeout(saveTimerRef.current)
          saveTimerRef.current = null
        }
        externalDraftRef.current = incomingContent
        setExternalDraftContent(incomingContent)
        setAnnouncement('其他标签页已更新便签，可载入最新或覆盖保存')
        return
      }

      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }
      dirtyRef.current = false
      editVersionRef.current += 1
      externalDraftRef.current = null
      setExternalDraftContent(null)
      contentRef.current = incomingContent
      lastSavedContentRef.current = incomingContent
      setSaveError('')
      setContent(incomingContent)
    }

    storageOnChanged.addListener(handleStorageChanged)
    return () => {
      mountedRef.current = false
      storageOnChanged.removeListener(handleStorageChanged)
    }
  }, [reloadNotes])

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushPendingSave()
      }
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)
    window.addEventListener('pagehide', flushPendingSave)
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener('pagehide', flushPendingSave)
    }
  }, [flushPendingSave])

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }
      if (
        hydratedRef.current &&
        !loadErrorRef.current &&
        dirtyRef.current &&
        externalDraftRef.current === null
      ) {
        persistContent(contentRef.current)
      }
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current)
        copyTimerRef.current = null
      }
      if (undoTimerRef.current) {
        clearTimeout(undoTimerRef.current)
        undoTimerRef.current = null
      }
    }
  }, [persistContent])

  const stats = useMemo(() => getNewtabNotesStats(content), [content])
  const hasContent = content.length > 0
  const isEditable = hydrated && !loadError
  const hasConflict = externalDraftContent !== null

  const handleChange = useCallback((event: ChangeEvent<HTMLTextAreaElement>) => {
    if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
      return
    }
    const nextValue = event.target.value.slice(0, MAX_NEWTAB_NOTES_LENGTH)
    contentRef.current = nextValue
    editVersionRef.current += 1
    dirtyRef.current = true
    setSaveError('')
    setContent(nextValue)
    clearUndoState()

    if (externalDraftRef.current !== null) {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }
      return
    }

    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current)
    }
    saveTimerRef.current = setTimeout(() => {
      flushPendingSave()
    }, AUTOSAVE_DELAY_MS)
  }, [clearUndoState, flushPendingSave])

  const handleLoadExternalContent = useCallback(() => {
    if (!hydratedRef.current || Boolean(loadErrorRef.current) || externalDraftRef.current === null) {
      return
    }
    const latestContent = externalDraftRef.current
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
    dirtyRef.current = false
    editVersionRef.current += 1
    externalDraftRef.current = null
    setExternalDraftContent(null)
    clearUndoState()
    setSaveError('')
    contentRef.current = latestContent
    lastSavedContentRef.current = latestContent
    setContent(latestContent)
    setAnnouncement('已载入其他标签页的最新便签')
  }, [clearUndoState])

  const handleOverwriteWithLocal = useCallback(() => {
    if (!hydratedRef.current || Boolean(loadErrorRef.current) || externalDraftRef.current === null) {
      return
    }
    clearUndoState()
    editVersionRef.current += 1
    dirtyRef.current = true
    persistContent(contentRef.current)
    setAnnouncement('已用当前内容覆盖保存')
  }, [clearUndoState, persistContent])

  const handleCopy = useCallback(async () => {
    if (!contentRef.current) {
      return
    }
    try {
      await navigator.clipboard.writeText(contentRef.current)
      setCopied(true)
      setAnnouncement('便签已复制')
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current)
      }
      copyTimerRef.current = setTimeout(() => {
        setCopied(false)
        copyTimerRef.current = null
      }, COPY_FEEDBACK_MS)
    } catch {
      setAnnouncement('复制失败')
    }
  }, [])

  const handleExportMarkdown = useCallback(() => {
    if (!contentRef.current) {
      return
    }
    const blob = new Blob([contentRef.current], { type: 'text/markdown;charset=utf-8' })
    const objectUrl = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = objectUrl
    link.download = buildMarkdownFilename(new Date())
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(objectUrl)
    setAnnouncement('已导出 Markdown 便签')
  }, [])

  const handleClear = useCallback(() => {
    if (
      !hydratedRef.current ||
      Boolean(loadErrorRef.current) ||
      externalDraftRef.current !== null ||
      !contentRef.current
    ) {
      return
    }
    const previous = contentRef.current
    contentRef.current = ''
    editVersionRef.current += 1
    dirtyRef.current = true
    setSaveError('')
    setContent('')
    persistContent('')
    setUndoSnapshot(previous)
    setAnnouncement('便签已清空，可在 6 秒内撤销')

    if (undoTimerRef.current) {
      clearTimeout(undoTimerRef.current)
    }
    undoTimerRef.current = setTimeout(() => {
      setUndoSnapshot(null)
      undoTimerRef.current = null
    }, UNDO_CLEAR_WINDOW_MS)
  }, [persistContent])

  const handleUndoClear = useCallback(() => {
    if (
      !hydratedRef.current ||
      Boolean(loadErrorRef.current) ||
      externalDraftRef.current !== null ||
      undoSnapshot === null
    ) {
      return
    }
    const restored = undoSnapshot
    clearUndoState()
    contentRef.current = restored
    editVersionRef.current += 1
    dirtyRef.current = true
    setSaveError('')
    setContent(restored)
    persistContent(restored)
    setAnnouncement('已恢复便签内容')
  }, [clearUndoState, persistContent, undoSnapshot])

  let notesToast: {
    message: string
    tone: NewtabWidgetToastTone
    actionLabel?: string
    onAction?: () => void
  } | null = null

  if (loadError) {
    notesToast = {
      message: '便签读取失败，已只读保护',
      tone: 'error',
      actionLabel: '重试',
      onAction: () => void reloadNotes()
    }
  } else if (!hydrated) {
    notesToast = {
      message: '正在读取便签…',
      tone: 'info'
    }
  } else if (externalDraftContent === null) {
    if (saveError) {
      notesToast = {
        message: '保存失败，草稿已保留',
        tone: 'error',
        actionLabel: '重试保存',
        onAction: () => persistContent(contentRef.current)
      }
    } else if (undoSnapshot !== null && isEditable) {
      notesToast = {
        message: '已清空便签',
        tone: 'info',
        actionLabel: '撤销',
        onAction: handleUndoClear
      }
    } else if (copied) {
      notesToast = {
        message: '已复制便签',
        tone: 'success'
      }
    }
  }

  return (
    <NewtabGlassSurface
      as="section"
      tone="surface"
      id="newtab-notes-module"
      aria-labelledby="newtab-notes-heading"
      onContextMenu={stopModuleContextMenu}
      className="newtab-widget-card relative flex h-full w-full min-w-0 flex-col gap-2.5 overflow-hidden rounded-ds-lg border p-3.5 text-ds-text-primary"
    >
      <header
        data-widget-drag-handle="true"
        className="flex h-7 shrink-0 min-w-0 items-center justify-between gap-2"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <Icon
            name={activeTab === 'snippets' ? 'ClipboardPaste' : 'StickyNote'}
            size={14}
            className="shrink-0 text-ds-text-secondary"
            aria-hidden="true"
          />
          <h2
            id="newtab-notes-heading"
            className="m-0 truncate text-[13px] font-semibold leading-5 text-ds-text-primary"
          >
            便签与片段
          </h2>
          <span className="shrink-0 text-xs tabular-nums leading-4 text-ds-text-muted">
            {activeTab === 'notes' ? `${stats.chars} 字` : `${snippets.totalCount} 条`}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {activeTab === 'notes' ? (
            <>
              <NewtabWidgetHeaderButton
                disabled={!isEditable || !hasContent}
                onClick={() => void handleCopy()}
                aria-label={copied ? '已复制便签' : '复制便签'}
                title={copied ? '已复制' : '复制'}
                className={cx(copied && 'text-ds-success-text')}
              >
                <Icon name={copied ? 'Check' : 'Copy'} size={14} aria-hidden="true" />
              </NewtabWidgetHeaderButton>

              <NewtabWidgetHeaderButton
                disabled={!isEditable || !hasContent}
                onClick={handleExportMarkdown}
                aria-label="导出为 Markdown"
                title="导出 .md"
              >
                <Icon name="Download" size={14} aria-hidden="true" />
              </NewtabWidgetHeaderButton>

              <NewtabWidgetHeaderButton
                disabled={!isEditable || !hasContent || hasConflict}
                onClick={handleClear}
                aria-label="清空便签"
                title="清空"
              >
                <Icon name="Trash2" size={14} aria-hidden="true" />
              </NewtabWidgetHeaderButton>
            </>
          ) : (
            <NotesSnippetsEditorPopover snippets={snippets} />
          )}
        </div>
      </header>

      <div className="flex h-7 shrink-0 min-w-0 items-center overflow-x-auto">
        <TabsRoot
          value={activeTab}
          onValueChange={(nextValue) => {
            const normalized = String(nextValue)
            if (isNotesTabKey(normalized)) {
              handleSelectTab(normalized)
            }
          }}
        >
          <TabsList
            aria-label="便签与片段视图"
            className="inline-flex items-center gap-0.5 rounded-ds-sm border border-ds-border-subtle bg-ds-surface-1 p-0.5"
          >
            <TabsTab
              value="notes"
              id="newtab-notes-tab-notes"
              aria-controls="newtab-notes-panel"
              className={cx(
                TAB_BUTTON_BASE_CLASS,
                activeTab === 'notes'
                  ? 'bg-ds-surface-3 text-ds-text-primary'
                  : 'text-ds-text-secondary hover:text-ds-text-primary'
              )}
            >
              随手记
            </TabsTab>
            <TabsTab
              value="snippets"
              id="newtab-notes-tab-snippets"
              aria-controls="newtab-notes-panel"
              className={cx(
                TAB_BUTTON_BASE_CLASS,
                activeTab === 'snippets'
                  ? 'bg-ds-surface-3 text-ds-text-primary'
                  : 'text-ds-text-secondary hover:text-ds-text-primary'
              )}
            >
              <span>常用片段</span>
              {snippets.totalCount > 0 ? (
                <span
                  aria-label={`共 ${snippets.totalCount} 条片段`}
                  className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-ds-surface-2 px-1 text-[11px] font-medium tabular-nums leading-none text-ds-text-secondary"
                >
                  {snippets.totalCount}
                </span>
              ) : null}
            </TabsTab>
          </TabsList>
        </TabsRoot>
      </div>

      <div
        id="newtab-notes-panel"
        role="tabpanel"
        aria-labelledby={
          activeTab === 'notes' ? 'newtab-notes-tab-notes' : 'newtab-notes-tab-snippets'
        }
        className="flex min-h-0 flex-1 flex-col"
      >
        {activeTab === 'notes' ? (
          <Textarea
            value={content}
            onChange={handleChange}
            onBlur={flushPendingSave}
            readOnly={!isEditable}
            aria-busy={!hydrated && !loadError ? true : undefined}
            maxLength={MAX_NEWTAB_NOTES_LENGTH}
            aria-label="速记便签内容"
            placeholder="随手记下灵感、链接或待办…（自动本地保存）"
            spellCheck={false}
            data-widget-no-drag="true"
            style={{ resize: 'none' }}
            className={cx(
              'min-h-0 h-full w-full flex-1 resize-none overflow-y-auto rounded-ds-sm border border-ds-border-subtle bg-ds-surface-1 px-2.5 py-2 text-xs leading-5 text-ds-text-primary placeholder:text-ds-text-muted outline-none transition-colors duration-ds-fast ease-ds-standard focus:border-ds-accent-line focus-visible:border-ds-accent-line focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[var(--ds-accent)]',
              !isEditable && 'opacity-75'
            )}
          />
        ) : (
          <NotesSnippetsTab snippets={snippets} />
        )}
      </div>

      {activeTab === 'notes' ? (
        !loadError && hydrated && externalDraftContent !== null ? (
        <div className="pointer-events-none absolute inset-x-3.5 bottom-3 z-20 flex justify-center">
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-auto inline-flex max-w-full items-center gap-1.5 rounded-full border border-ds-warning/45 bg-[var(--newtab-panel-bg-raised)] px-3 py-1 text-[11px] font-medium leading-[1.35] text-ds-warning-text shadow-[var(--ds-shadow-popover)]"
          >
            <span className="min-w-0 truncate">其他标签页已更新</span>
            <Button
              type="button"
              unstyled
              onMouseDown={(event) => event.preventDefault()}
              onClick={handleLoadExternalContent}
              className="inline-flex shrink-0 cursor-pointer items-center rounded-full border border-ds-accent-line bg-ds-accent-soft px-2 py-0.5 text-[11px] font-medium leading-none text-ds-accent-text outline-none transition-colors duration-ds-fast ease-ds-standard hover:border-ds-accent hover:bg-ds-accent hover:text-ds-accent-contrast focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus"
            >
              载入最新
            </Button>
            <Button
              type="button"
              unstyled
              onMouseDown={(event) => event.preventDefault()}
              onClick={handleOverwriteWithLocal}
              className="inline-flex shrink-0 cursor-pointer items-center rounded-full border border-ds-warning/40 bg-ds-warning-soft px-2 py-0.5 text-[11px] font-medium leading-none text-ds-warning-text outline-none transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-active focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus"
            >
              覆盖保存
            </Button>
          </div>
        </div>
      ) : (
        <NewtabWidgetToastOverlay
          message={notesToast?.message}
          tone={notesToast?.tone}
          actionLabel={notesToast?.actionLabel}
          onAction={notesToast?.onAction}
        />
        )
      ) : (
        <NewtabWidgetToastOverlay
          message={snippets.footerMessage}
          tone={snippets.statusError ? 'error' : 'info'}
          actionLabel={snippets.deletedUndo ? '撤回' : undefined}
          onAction={snippets.deletedUndo ? () => void snippets.handleUndoDelete() : undefined}
        />
      )}

      <span className="sr-only" role="status" aria-live="polite">
        {announcement}
      </span>
    </NewtabGlassSurface>
  )
}
