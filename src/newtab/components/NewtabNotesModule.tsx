import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent
} from 'react'
import { Button } from '../../ui/base/Button'
import { TabsIndicator, TabsList, TabsRoot, TabsTab } from '../../ui/base/Tabs'
import { Textarea } from '../../ui/base/Textarea'
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import { useDirectionalPanelEntrance } from '../../ui/motion/useTabSlideDirection'
import {
  MAX_NEWTAB_NOTES_LENGTH,
  getNewtabNotesStats
} from '../newtab-widgets-data'
import { getNewtabNotesSession } from '../newtab-notes-session'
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

const COPY_FEEDBACK_MS = 1800
const UNDO_CLEAR_WINDOW_MS = 6000
const NOTES_TAB_ORDER: readonly NotesTabKey[] = ['notes', 'snippets']

const TAB_BUTTON_BASE_CLASS =
  'relative z-[1] inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-ds-xs bg-transparent px-2 text-ds-text-secondary hover:text-ds-text-primary aria-selected:text-ds-text-primary text-xs font-medium leading-none transition-colors duration-ds-fast ease-ds-standard focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]'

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
  const [session] = useState(() => getNewtabNotesSession())
  const [copied, setCopied] = useState(false)
  const [undoSnapshot, setUndoSnapshot] = useState<{ content: string; revision: number } | null>(null)
  const activeTabRef = useRef<NotesTabKey>(activeTab)
  const onConsumeInitialTabHintRef = useRef(onConsumeInitialTabHint)
  onConsumeInitialTabHintRef.current = onConsumeInitialTabHint
  const editorRef = useRef<HTMLTextAreaElement>(null)
  const notesPanelRef = useRef<HTMLDivElement | null>(null)
  const conflictControlsRef = useRef<HTMLDivElement>(null)
  useDirectionalPanelEntrance(notesPanelRef, activeTab, NOTES_TAB_ORDER)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const feedbackScopeRef = useRef(0)
  const subscribe = useCallback((listener: () => void) => session.subscribe(() => {
    if (!session.getSnapshot().conflict && conflictControlsRef.current?.contains(document.activeElement)) {
      editorRef.current?.focus({ preventScroll: true })
    }
    listener()
  }), [session])
  const { content, revision, hydrated, loadError, saveError, conflict, resolving, announcement } =
    useSyncExternalStore(subscribe, session.getSnapshot, session.getSnapshot)
  const { flush: flushPendingSave, save: saveDraft, refresh: reloadNotes, loadLatest: handleLoadExternalContent, announce: setAnnouncement } = session

  const snippets = useNotesSnippetsState()


  const clearUndoState = useCallback(() => {
    if (undoTimerRef.current !== null) clearTimeout(undoTimerRef.current)
    undoTimerRef.current = null
    setUndoSnapshot(null)
  }, [])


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

  useEffect(session.attach, [session])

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
      feedbackScopeRef.current++
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current)
        copyTimerRef.current = null
      }
      if (undoTimerRef.current) {
        clearTimeout(undoTimerRef.current)
        undoTimerRef.current = null
      }
    }
  }, [])

  const stats = useMemo(() => getNewtabNotesStats(content), [content])
  const hasContent = content.length > 0
  const isEditable = hydrated && !loadError
  const hasConflict = conflict !== null

  const handleChange = useCallback((event: ChangeEvent<HTMLTextAreaElement>) => {
    if (!isEditable) return
    clearUndoState()
    session.edit(event.target.value)
  }, [clearUndoState, isEditable, session])

  const handleCopy = useCallback(async () => {
    const text = session.getSnapshot().content
    if (!text) {
      return
    }
    const scope = feedbackScopeRef.current
    try {
      await navigator.clipboard.writeText(text)
      if (scope !== feedbackScopeRef.current) return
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
      if (scope === feedbackScopeRef.current) setAnnouncement('复制失败')
    }
  }, [session, setAnnouncement])

  const handleExportMarkdown = useCallback(() => {
    const text = session.getSnapshot().content
    if (!text) {
      return
    }
    const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' })
    const objectUrl = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = objectUrl
    link.download = buildMarkdownFilename(new Date())
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(objectUrl)
    setAnnouncement('已导出 Markdown 便签')
  }, [session, setAnnouncement])

  const handleClear = useCallback(() => {
    const current = session.getSnapshot()
    if (!current.hydrated || current.loadError || current.conflict || !current.content) return
    session.edit('')
    setUndoSnapshot({ content: current.content, revision: session.getSnapshot().revision })
    void saveDraft()
    setAnnouncement('便签已清空，可在 6 秒内撤销')
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current)
    undoTimerRef.current = setTimeout(() => {
      setUndoSnapshot(null)
      undoTimerRef.current = null
    }, UNDO_CLEAR_WINDOW_MS)
  }, [saveDraft, session, setAnnouncement])

  const handleUndoClear = useCallback(() => {
    const current = session.getSnapshot()
    if (!current.hydrated || current.loadError || current.conflict || undoSnapshot?.revision !== current.revision) return
    clearUndoState()
    session.edit(undoSnapshot.content)
    void saveDraft()
    setAnnouncement('已恢复便签内容')
  }, [clearUndoState, saveDraft, session, setAnnouncement, undoSnapshot])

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
  } else if (!conflict) {
    if (saveError) {
      notesToast = {
        message: saveError,
        tone: 'error',
        actionLabel: '重试保存',
        onAction: () => void saveDraft()
      }
    } else if (undoSnapshot?.revision === revision && isEditable) {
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

        <div className="flex min-w-[84px] shrink-0 items-center justify-end gap-0.5">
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

      <div className="flex h-7 shrink-0 min-w-0 items-center overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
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
            className="relative inline-flex w-max items-center gap-1 rounded-ds-sm bg-ds-surface-1"
          >
            <TabsTab
              value="notes"
              id="newtab-notes-tab-notes"
              aria-controls="newtab-notes-panel"
              className={TAB_BUTTON_BASE_CLASS}
            >
              随手记
            </TabsTab>
            <TabsTab
              value="snippets"
              id="newtab-notes-tab-snippets"
              aria-controls="newtab-notes-panel"
              className={TAB_BUTTON_BASE_CLASS}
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
            <TabsIndicator className="curator-tab-indicator rounded-ds-xs bg-ds-surface-3" />
          </TabsList>
        </TabsRoot>
      </div>

      <div
        ref={notesPanelRef}
        id="newtab-notes-panel"
        role="tabpanel"
        aria-labelledby={
          activeTab === 'notes' ? 'newtab-notes-tab-notes' : 'newtab-notes-tab-snippets'
        }
        className="flex min-h-0 flex-1 flex-col"
      >
        {activeTab === 'notes' ? (
          <Textarea
            ref={editorRef}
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
        !loadError && hydrated && conflict ? (
        <div className="pointer-events-none absolute inset-x-3.5 bottom-3 z-20 flex justify-center">
          <div
            ref={conflictControlsRef}
            role={saveError ? 'alert' : 'status'}
            aria-busy={resolving || undefined}
            aria-live="polite"
            className="pointer-events-auto inline-flex max-w-full items-center gap-1.5 rounded-full border border-ds-warning/45 bg-[var(--newtab-panel-bg-raised)] px-3 py-1 text-[11px] font-medium leading-[1.35] text-ds-warning-text shadow-[var(--ds-shadow-popover)]"
          >
            <span className="min-w-0 truncate" title={conflict.content || '（空便签）'}>
              {saveError || (conflict.again ? '再次更新：' : '外部便签：') + (conflict.content || '（空便签）')}
            </span>
            <Button
              type="button"
              unstyled
              onMouseDown={(event) => event.preventDefault()}
              aria-disabled={resolving || undefined}
              onClick={() => void handleLoadExternalContent(conflict)}
              className="inline-flex shrink-0 cursor-pointer items-center rounded-full border border-ds-accent-line bg-ds-accent-soft px-2 py-0.5 text-[11px] font-medium leading-none text-ds-accent-text outline-none transition-colors duration-ds-fast ease-ds-standard hover:border-ds-accent hover:bg-ds-accent hover:text-ds-accent-contrast focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus"
            >
              载入最新
            </Button>
            <Button
              type="button"
              unstyled
              onMouseDown={(event) => event.preventDefault()}
              aria-disabled={resolving || undefined}
              onClick={() => { if (!resolving) { clearUndoState(); void saveDraft(conflict) } }}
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
