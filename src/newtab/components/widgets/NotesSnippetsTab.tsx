import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react'
import { writeClipboardText as copyTextToClipboard } from '../../../shared/clipboard'
import { formatActionError } from '../../../shared/error-utils'
import { Button } from '../../../ui/base/Button'
import { Input } from '../../../ui/base/Input'
import { Popover } from '../../../ui/base/Popover'
import { Textarea } from '../../../ui/base/Textarea'
import { cx } from '../../../ui/base/utils'
import { useNewtabWidgetZone } from '../../newtab-widget-layout'
import { Icon } from '../../../ui/icons/Icon'
import {
  EDITABLE_SNIPPET_CATEGORIES,
  MAX_SNIPPETS,
  MAX_SNIPPET_CONTENT_LENGTH,
  MAX_SNIPPET_TITLE_LENGTH,
  NEWTAB_SNIPPETS_STORAGE_KEY,
  SNIPPET_CATEGORIES,
  SNIPPET_CATEGORY_LABELS,
  STARTER_NEWTAB_SNIPPETS,
  addNewtabSnippet,
  createDefaultNewtabSnippetsState,
  deleteNewtabSnippet,
  filterSnippets,
  loadNewtabSnippetsState,
  mutateNewtabSnippetsState,
  normalizeNewtabSnippetsState,
  recordSnippetCopy,
  restoreNewtabSnippet,
  sortSnippets,
  togglePinNewtabSnippet,
  updateNewtabSnippet,
  type NewtabSnippetItem,
  type NewtabSnippetMutationResult,
  type NewtabSnippetsState,
  type SnippetCategory,
  type SnippetCategoryFilter,
  type StarterSnippetTemplate
} from '../../newtab-snippets'
import { NewtabWidgetHeaderButton } from '../NewtabWidgetHeaderButton'

const NOTICE_DURATION_MS = 2800
const COPIED_FEEDBACK_DURATION_MS = 1600
const UNDO_DELETE_DURATION_MS = 8000

const ROW_ACTION_BUTTON_BASE_CLASS =
  'inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-ds-xs transition-[background-color,color,opacity] duration-ds-fast focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]'

const ROW_ACTION_BUTTON_CLASS =
  `${ROW_ACTION_BUTTON_BASE_CLASS} text-ds-text-muted hover:bg-ds-hover hover:text-ds-text-primary`

const ROW_ACTION_COPIED_BUTTON_CLASS =
  `${ROW_ACTION_BUTTON_BASE_CLASS} bg-ds-success-soft text-ds-success-text hover:bg-ds-success-soft hover:text-ds-success-text`

function isImeComposing(event: ReactKeyboardEvent<HTMLElement>): boolean {
  return event.nativeEvent.isComposing || event.keyCode === 229
}

export function useNotesSnippetsState() {
  const [snippetsState, setSnippetsState] = useState<NewtabSnippetsState>(() =>
    createDefaultNewtabSnippetsState(0)
  )
  const [searchQuery, setSearchQuery] = useState('')
  const [activeCategory, setActiveCategory] = useState<SnippetCategoryFilter>('all')
  const [formOpen, setFormOpen] = useState(false)
  const [editingSnippetId, setEditingSnippetId] = useState<string | null>(null)
  const [draftTitle, setDraftTitle] = useState('')
  const [draftCategory, setDraftCategory] = useState<SnippetCategory>('command')
  const [draftContent, setDraftContent] = useState('')
  const [copiedSnippetId, setCopiedSnippetId] = useState('')
  const [statusNotice, setStatusNotice] = useState('')
  const [statusError, setStatusError] = useState('')
  const [deletedUndo, setDeletedUndo] = useState<NewtabSnippetItem | null>(null)

  const mountedRef = useRef(true)
  const inFlightWritesRef = useRef(0)
  const missedExternalSyncRef = useRef(false)
  const noticeTimerRef = useRef<number | null>(null)
  const copiedTimerRef = useRef<number | null>(null)
  const undoTimerRef = useRef<number | null>(null)
  const titleInputRef = useRef<HTMLInputElement | null>(null)
  const addToggleRef = useRef<HTMLButtonElement | null>(null)

  const clearDeletedUndo = useCallback(() => {
    if (undoTimerRef.current !== null) {
      window.clearTimeout(undoTimerRef.current)
      undoTimerRef.current = null
    }
    setDeletedUndo(null)
  }, [])

  const showNotice = useCallback((message: string, isError = false) => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current)
      noticeTimerRef.current = null
    }
    if (isError) {
      setStatusError(message)
      setStatusNotice('')
    } else {
      setStatusError('')
      setStatusNotice(message)
    }
    if (message) {
      noticeTimerRef.current = window.setTimeout(() => {
        if (!mountedRef.current) {
          return
        }
        setStatusNotice('')
        setStatusError('')
        noticeTimerRef.current = null
      }, NOTICE_DURATION_MS)
    }
  }, [])

  const markCopiedSnippet = useCallback((snippetId: string) => {
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current)
      copiedTimerRef.current = null
    }
    setCopiedSnippetId(snippetId)
    copiedTimerRef.current = window.setTimeout(() => {
      if (!mountedRef.current) {
        return
      }
      setCopiedSnippetId('')
      copiedTimerRef.current = null
    }, COPIED_FEEDBACK_DURATION_MS)
  }, [])

  const reloadState = useCallback(async () => {
    try {
      const loaded = await loadNewtabSnippetsState()
      if (mountedRef.current && inFlightWritesRef.current === 0) {
        setSnippetsState(loaded)
      }
    } catch (error) {
      console.warn('[Curator] 读取常用片段失败', error)
      if (mountedRef.current) {
        showNotice(formatActionError('读取常用片段失败', error, '读取常用片段失败，请重试'), true)
      }
    }
  }, [showNotice])

  useEffect(() => {
    mountedRef.current = true
    void reloadState()
    return () => {
      mountedRef.current = false
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current)
      }
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current)
      }
      if (undoTimerRef.current !== null) {
        window.clearTimeout(undoTimerRef.current)
      }
    }
  }, [reloadState])

  useEffect(() => {
    const storageOnChanged = typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined
    if (!storageOnChanged || typeof storageOnChanged.addListener !== 'function') {
      return
    }
    const handleChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (areaName !== 'local' || !(NEWTAB_SNIPPETS_STORAGE_KEY in changes)) {
        return
      }
      if (inFlightWritesRef.current > 0) {
        missedExternalSyncRef.current = true
        return
      }
      if (mountedRef.current) {
        setSnippetsState(
          normalizeNewtabSnippetsState(changes[NEWTAB_SNIPPETS_STORAGE_KEY]?.newValue)
        )
      }
    }
    storageOnChanged.addListener(handleChanged)
    return () => {
      storageOnChanged.removeListener(handleChanged)
    }
  }, [])

  useEffect(() => {
    if (!formOpen) {
      return
    }
    const frameId = window.requestAnimationFrame(() => {
      titleInputRef.current?.focus()
    })
    return () => {
      window.cancelAnimationFrame(frameId)
    }
  }, [formOpen, editingSnippetId])

  const runStorageMutation = useCallback(
    async (
      mutator: (current: NewtabSnippetsState) => NewtabSnippetMutationResult,
      fallbackError: string
    ): Promise<NewtabSnippetMutationResult | null> => {
      inFlightWritesRef.current += 1
      try {
        const outcome = await mutateNewtabSnippetsState<NewtabSnippetMutationResult>((current) => {
          const mutationResult = mutator(current)
          if (!mutationResult.ok) {
            return { nextState: current, result: mutationResult, changed: false }
          }
          return { nextState: mutationResult.state, result: mutationResult, changed: true }
        })
        if (mountedRef.current) {
          setSnippetsState(outcome.state)
        }
        return outcome.result
      } catch (error) {
        console.warn(`[Curator] ${fallbackError}`, error)
        if (mountedRef.current) {
          showNotice(formatActionError(fallbackError, error, fallbackError), true)
        }
        return null
      } finally {
        inFlightWritesRef.current = Math.max(0, inFlightWritesRef.current - 1)
        if (
          inFlightWritesRef.current === 0 &&
          missedExternalSyncRef.current &&
          mountedRef.current
        ) {
          missedExternalSyncRef.current = false
          void reloadState()
        }
      }
    },
    [reloadState, showNotice]
  )

  const closeForm = useCallback((restoreFocus = false) => {
    setFormOpen(false)
    setEditingSnippetId(null)
    setDraftTitle('')
    setDraftContent('')
    setDraftCategory('command')
    if (restoreFocus) {
      window.requestAnimationFrame(() => {
        addToggleRef.current?.focus()
      })
    }
  }, [])

  const handlePopoverOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) {
        closeForm(false)
        return
      }
      setEditingSnippetId(null)
      setDraftTitle('')
      setDraftContent('')
      setDraftCategory(activeCategory === 'all' ? 'command' : activeCategory)
      setFormOpen(true)
    },
    [activeCategory, closeForm]
  )

  const handleStartEdit = useCallback((snippet: NewtabSnippetItem) => {
    setEditingSnippetId(snippet.id)
    setDraftTitle(snippet.title)
    setDraftCategory(snippet.category)
    setDraftContent(snippet.content)
    setFormOpen(true)
  }, [])

  const submitForm = useCallback(async () => {
    clearDeletedUndo()
    if (editingSnippetId) {
      const result = await runStorageMutation(
        (current) =>
          updateNewtabSnippet(current, editingSnippetId, {
            title: draftTitle,
            category: draftCategory,
            content: draftContent
          }),
        '更新片段失败'
      )
      if (!result) {
        return
      }
      if ('error' in result) {
        showNotice(result.error, true)
        return
      }
      closeForm(false)
      showNotice(`已更新「${result.item.title}」`)
      return
    }

    const result = await runStorageMutation(
      (current) =>
        addNewtabSnippet(current, {
          title: draftTitle,
          category: draftCategory,
          content: draftContent
        }),
      '保存片段失败'
    )
    if (!result) {
      return
    }
    if ('error' in result) {
      showNotice(result.error, true)
      return
    }
    closeForm(false)
    showNotice(`已添加「${result.item.title}」`)
  }, [
    clearDeletedUndo,
    closeForm,
    draftCategory,
    draftContent,
    draftTitle,
    editingSnippetId,
    runStorageMutation,
    showNotice
  ])

  const handleFormSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      void submitForm()
    },
    [submitForm]
  )

  const handleFormKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (isImeComposing(event)) {
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closeForm(true)
        return
      }
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault()
        void submitForm()
      }
    },
    [closeForm, submitForm]
  )

  const handleSearchKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>) => {
      if (isImeComposing(event)) {
        return
      }
      if (event.key === 'Escape' && searchQuery) {
        event.preventDefault()
        event.stopPropagation()
        setSearchQuery('')
      }
    },
    [searchQuery]
  )

  const handleCopySnippet = useCallback(
    async (snippet: NewtabSnippetItem) => {
      try {
        await copyTextToClipboard(snippet.content)
      } catch (error) {
        console.warn('[Curator] 复制常用片段失败', error)
        showNotice(
          formatActionError('复制失败，请检查剪贴板权限', error, '复制失败，请检查剪贴板权限'),
          true
        )
        return
      }
      clearDeletedUndo()
      markCopiedSnippet(snippet.id)
      const result = await runStorageMutation(
        (current) => recordSnippetCopy(current, snippet.id),
        '已复制，但更新使用次数失败'
      )
      if (!result) {
        return
      }
      if ('error' in result) {
        console.warn('[Curator] 更新常用片段使用次数失败', result.error)
        if (mountedRef.current) {
          showNotice(
            result.error
              ? `已复制，但更新使用次数失败：${result.error}`
              : '已复制，但更新使用次数失败',
            true
          )
        }
        return
      }
      if (mountedRef.current) {
        showNotice(`已复制「${snippet.title}」`)
      }
    },
    [clearDeletedUndo, markCopiedSnippet, runStorageMutation, showNotice]
  )

  const handleTogglePin = useCallback(
    async (snippet: NewtabSnippetItem) => {
      clearDeletedUndo()
      const result = await runStorageMutation(
        (current) => togglePinNewtabSnippet(current, snippet.id),
        '更新置顶状态失败'
      )
      if (!result) {
        return
      }
      if ('error' in result) {
        showNotice(result.error, true)
        return
      }
      showNotice(
        result.item.pinned ? `已置顶「${result.item.title}」` : `已取消置顶「${result.item.title}」`
      )
    },
    [clearDeletedUndo, runStorageMutation, showNotice]
  )

  const handleDeleteSnippet = useCallback(
    async (snippet: NewtabSnippetItem) => {
      const result = await runStorageMutation(
        (current) => deleteNewtabSnippet(current, snippet.id),
        '删除片段失败'
      )
      if (!result) {
        return
      }
      if ('error' in result) {
        showNotice(result.error, true)
        return
      }
      if (editingSnippetId === snippet.id) {
        closeForm(false)
      }
      if (undoTimerRef.current !== null) {
        window.clearTimeout(undoTimerRef.current)
        undoTimerRef.current = null
      }
      setStatusError('')
      setStatusNotice('')
      setDeletedUndo(result.item)
      undoTimerRef.current = window.setTimeout(() => {
        undoTimerRef.current = null
        if (mountedRef.current) {
          setDeletedUndo(null)
        }
      }, UNDO_DELETE_DURATION_MS)
    },
    [closeForm, editingSnippetId, runStorageMutation, showNotice]
  )

  const handleUndoDelete = useCallback(async () => {
    if (!deletedUndo) {
      return
    }
    const snapshot = deletedUndo
    clearDeletedUndo()
    const result = await runStorageMutation(
      (current) => restoreNewtabSnippet(current, snapshot),
      '撤回删除失败'
    )
    if (!result) {
      return
    }
    if ('error' in result) {
      showNotice(result.error, true)
      return
    }
    showNotice(`已恢复「${result.item.title}」`)
  }, [clearDeletedUndo, deletedUndo, runStorageMutation, showNotice])

  const handleApplyStarter = useCallback(
    async (starter: StarterSnippetTemplate) => {
      clearDeletedUndo()
      const result = await runStorageMutation(
        (current) =>
          addNewtabSnippet(current, {
            title: starter.title,
            category: starter.category,
            content: starter.content
          }),
        '添加示例片段失败'
      )
      if (!result) {
        return
      }
      if ('error' in result) {
        showNotice(result.error, true)
        return
      }
      showNotice(`已添加「${result.item.title}」`)
    },
    [clearDeletedUndo, runStorageMutation, showNotice]
  )

  const sortedSnippets = useMemo(
    () => sortSnippets(snippetsState.items),
    [snippetsState.items]
  )

  const visibleSnippets = useMemo(
    () => filterSnippets(sortedSnippets, activeCategory, searchQuery),
    [activeCategory, searchQuery, sortedSnippets]
  )

  const hasActiveFilter = activeCategory !== 'all' || searchQuery.trim().length > 0
  const atMaxLimit = snippetsState.items.length >= MAX_SNIPPETS
  const canSubmitForm =
    draftTitle.trim().length > 0 &&
    draftContent.trim().length > 0 &&
    (editingSnippetId !== null || !atMaxLimit)

  const footerMessage = statusError
    ? statusError
    : deletedUndo
      ? `已删除「${deletedUndo.title}」`
      : statusNotice

  const resetFilters = useCallback(() => {
    setActiveCategory('all')
    setSearchQuery('')
  }, [])

  return {
    totalCount: snippetsState.items.length,
    visibleSnippets,
    searchQuery,
    setSearchQuery,
    activeCategory,
    setActiveCategory,
    hasActiveFilter,
    resetFilters,
    formOpen,
    editingSnippetId,
    draftTitle,
    setDraftTitle,
    draftCategory,
    setDraftCategory,
    draftContent,
    setDraftContent,
    atMaxLimit,
    canSubmitForm,
    copiedSnippetId,
    statusError,
    deletedUndo,
    footerMessage,
    titleInputRef,
    addToggleRef,
    closeForm,
    handlePopoverOpenChange,
    handleStartEdit,
    handleFormSubmit,
    handleFormKeyDown,
    handleSearchKeyDown,
    handleCopySnippet,
    handleTogglePin,
    handleDeleteSnippet,
    handleUndoDelete,
    handleApplyStarter
  }
}

export type NotesSnippetsController = ReturnType<typeof useNotesSnippetsState>

export function NotesSnippetsEditorPopover({
  snippets
}: {
  snippets: NotesSnippetsController
}) {
  const widgetZone = useNewtabWidgetZone()
  const {
    totalCount,
    formOpen,
    editingSnippetId,
    draftTitle,
    setDraftTitle,
    draftCategory,
    setDraftCategory,
    draftContent,
    setDraftContent,
    atMaxLimit,
    canSubmitForm,
    titleInputRef,
    addToggleRef,
    closeForm,
    handlePopoverOpenChange,
    handleFormSubmit,
    handleFormKeyDown
  } = snippets

  return (
    <Popover
      open={formOpen}
      onOpenChange={handlePopoverOpenChange}
      align="end"
      side={widgetZone === 'footer' ? 'top' : 'bottom'}
      collisionPadding={12}
      sideOffset={8}
      keepMounted={false}
      showArrow={false}
      popupClassName="w-[min(320px,calc(100vw-2rem))] max-w-none gap-2.5 p-3"
      trigger={
        <NewtabWidgetHeaderButton
          ref={addToggleRef}
          id="newtab-snippets-add-toggle"
          active={formOpen}
          disabled={atMaxLimit && !formOpen}
          aria-expanded={formOpen}
          aria-controls="newtab-snippets-form"
          aria-label={formOpen ? '收起片段表单' : '新增常用片段'}
          title={
            atMaxLimit && !formOpen
              ? `最多 ${MAX_SNIPPETS} 条片段`
              : formOpen
                ? '收起表单'
                : '新增常用片段'
          }
        >
          <Icon name={formOpen ? 'X' : 'Plus'} size={13} aria-hidden="true" />
        </NewtabWidgetHeaderButton>
      }
    >
      <form
        id="newtab-snippets-form"
        data-widget-no-drag="true"
        onSubmit={handleFormSubmit}
        className="flex flex-col gap-2"
      >
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor="newtab-snippets-title-input"
            className="text-xs font-medium text-ds-text-secondary"
          >
            {editingSnippetId ? '编辑常用片段' : '新建常用片段'}
          </label>
          <span className="text-xs tabular-nums text-ds-text-muted">
            {`${totalCount}/${MAX_SNIPPETS}`}
          </span>
        </div>

        <Input
          ref={titleInputRef}
          id="newtab-snippets-title-input"
          type="text"
          size="sm"
          maxLength={MAX_SNIPPET_TITLE_LENGTH}
          value={draftTitle}
          onChange={(event) => setDraftTitle(event.target.value)}
          onKeyDown={handleFormKeyDown}
          placeholder="片段标题（如：Git 撤回提交）"
          aria-label="片段标题"
          autoComplete="off"
          className="h-8 shrink-0 text-xs"
        />

        <div className="flex shrink-0 flex-wrap items-center gap-1" role="group" aria-label="选择片段分类">
          {EDITABLE_SNIPPET_CATEGORIES.map((category) => {
            const isSelected = draftCategory === category
            return (
              <Button
                key={category}
                type="button"
                unstyled
                aria-pressed={isSelected}
                onClick={() => setDraftCategory(category)}
                className={cx(
                  'inline-flex h-6 cursor-pointer items-center rounded-full border px-2.5 text-xs font-medium transition-colors duration-ds-fast focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]',
                  isSelected
                    ? 'border-ds-accent-line bg-ds-accent-soft text-ds-accent-text'
                    : 'border-ds-border-subtle bg-ds-surface-1 text-ds-text-muted hover:bg-ds-hover hover:text-ds-text-secondary'
                )}
              >
                {SNIPPET_CATEGORY_LABELS[category]}
              </Button>
            )
          })}
        </div>

        <Textarea
          id="newtab-snippets-content-input"
          rows={3}
          maxLength={MAX_SNIPPET_CONTENT_LENGTH}
          value={draftContent}
          onChange={(event) => setDraftContent(event.target.value)}
          onKeyDown={handleFormKeyDown}
          placeholder="输入可一键复制的命令、模板或提示词（支持多行）…"
          aria-label="片段内容"
          className="min-h-[72px] max-h-[160px] [resize:none] px-2.5 py-1.5 font-mono text-xs leading-relaxed"
        />

        <div className="flex shrink-0 items-center justify-between gap-2">
          <span className="truncate text-xs tabular-nums text-ds-text-muted">
            {`${draftContent.length}/${MAX_SNIPPET_CONTENT_LENGTH}`}
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              id="newtab-snippets-cancel-btn"
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => closeForm(true)}
              className="h-7 px-2.5 text-xs"
            >
              取消
            </Button>
            <Button
              id="newtab-snippets-submit-btn"
              type="submit"
              size="sm"
              variant="primary"
              disabled={!canSubmitForm}
              className="h-7 px-2.5 text-xs"
            >
              {editingSnippetId ? '保存' : '添加'}
            </Button>
          </div>
        </div>
      </form>
    </Popover>
  )
}

export function NotesSnippetsTab({
  snippets
}: {
  snippets: NotesSnippetsController
}) {
  const {
    totalCount,
    visibleSnippets,
    searchQuery,
    setSearchQuery,
    activeCategory,
    setActiveCategory,
    hasActiveFilter,
    resetFilters,
    copiedSnippetId,
    handleSearchKeyDown,
    handleCopySnippet,
    handleTogglePin,
    handleStartEdit,
    handleDeleteSnippet,
    handleApplyStarter
  } = snippets

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex shrink-0 flex-col gap-1.5">
        <div className="relative flex min-w-0 items-center" data-widget-no-drag="true">
          <Icon
            name="Search"
            size={12}
            className="pointer-events-none absolute left-2.5 text-ds-text-muted"
            aria-hidden="true"
          />
          <Input
            id="newtab-snippets-search"
            type="text"
            inputMode="search"
            size="sm"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            onKeyDown={handleSearchKeyDown}
            placeholder="搜索标题或片段内容…"
            aria-label="搜索常用片段"
            autoComplete="off"
            spellCheck={false}
            className="h-8 bg-ds-surface-1 pl-7 pr-7 text-xs"
          />
          {searchQuery ? (
            <Button
              id="newtab-snippets-search-clear"
              type="button"
              unstyled
              aria-label="清空搜索"
              title="清空搜索"
              onClick={() => setSearchQuery('')}
              className="absolute right-1.5 inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded-ds-xs text-ds-text-muted transition-colors duration-ds-fast hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
            >
              <Icon name="X" size={11} aria-hidden="true" />
            </Button>
          ) : null}
        </div>

        <div className="flex flex-nowrap items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="group" aria-label="片段分类筛选">
          {SNIPPET_CATEGORIES.map((category) => {
            const isActive = activeCategory === category
            return (
              <Button
                key={category}
                type="button"
                unstyled
                aria-pressed={isActive}
                onClick={() => setActiveCategory(category)}
                className={cx(
                  'inline-flex h-6 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-full px-2.5 text-xs font-medium transition-colors duration-ds-fast focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]',
                  isActive
                    ? 'bg-ds-surface-2 text-ds-text-primary'
                    : 'text-ds-text-muted hover:bg-ds-hover hover:text-ds-text-secondary'
                )}
              >
                {SNIPPET_CATEGORY_LABELS[category]}
              </Button>
            )
          })}
        </div>
      </div>

      {totalCount === 0 ? (
        <div className="flex min-h-[84px] flex-1 flex-col justify-center gap-2 overflow-y-auto rounded-ds-md border border-ds-border-subtle bg-ds-surface-1 p-3">
          <p className="m-0 text-xs text-ds-text-secondary">
            还没有常用片段，点下方示例一键加入：
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            {STARTER_NEWTAB_SNIPPETS.map((starter) => (
              <Button
                key={starter.id}
                type="button"
                unstyled
                onClick={() => void handleApplyStarter(starter)}
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-ds-sm border border-ds-border-subtle bg-ds-surface-2 px-2 text-xs font-medium text-ds-text-primary transition-colors duration-ds-fast hover:bg-ds-hover focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
              >
                <Icon name="Plus" size={11} className="text-ds-text-muted" aria-hidden="true" />
                <span>{starter.title}</span>
              </Button>
            ))}
          </div>
        </div>
      ) : visibleSnippets.length === 0 ? (
        <div className="flex min-h-[76px] flex-1 items-center justify-between gap-2 rounded-ds-md border border-ds-border-subtle bg-ds-surface-1 px-3 py-4">
          <span className="text-xs text-ds-text-muted">没有匹配的片段</span>
          {hasActiveFilter ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={resetFilters}
              className="h-6 px-2 text-xs"
            >
              重置筛选
            </Button>
          ) : null}
        </div>
      ) : (
        <ul
          id="newtab-snippets-list"
          className="m-0 flex min-h-0 flex-1 list-none flex-col gap-1.5 overflow-y-auto p-0 pr-0.5"
        >
          {visibleSnippets.map((snippet) => {
            const isCopied = copiedSnippetId === snippet.id
            return (
              <li
                key={snippet.id}
                className="group flex min-w-0 items-start gap-1.5 rounded-ds-md border border-ds-border-subtle bg-ds-surface-1 px-2.5 py-2 transition-colors duration-ds-fast hover:bg-ds-hover"
              >
                <Button
                  type="button"
                  unstyled
                  aria-label={`复制片段「${snippet.title}」`}
                  onClick={() => void handleCopySnippet(snippet)}
                  className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1 rounded-ds-xs text-left outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="min-w-0 truncate text-xs font-medium text-ds-text-primary">
                      {snippet.title}
                    </span>
                    <span className="shrink-0 rounded-full bg-ds-surface-2 px-1.5 py-0.5 text-xs leading-none text-ds-text-muted">
                      {SNIPPET_CATEGORY_LABELS[snippet.category]}
                    </span>
                    {snippet.copyCount > 0 ? (
                      <span className="shrink-0 text-xs tabular-nums text-ds-text-muted">
                        {`${snippet.copyCount}次`}
                      </span>
                    ) : null}
                  </div>
                  <span className="line-clamp-2 whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-ds-text-secondary">
                    {snippet.content}
                  </span>
                </Button>

                <div className="flex shrink-0 items-center gap-0.5 pt-0.5">
                  <Button
                    type="button"
                    unstyled
                    aria-label={`复制「${snippet.title}」`}
                    title="复制内容"
                    onClick={() => void handleCopySnippet(snippet)}
                    className={isCopied ? ROW_ACTION_COPIED_BUTTON_CLASS : ROW_ACTION_BUTTON_CLASS}
                  >
                    <span className="t-icon-swap h-3 w-3 shrink-0" aria-hidden="true">
                      <span className="t-icon" data-visible={!isCopied}>
                        <Icon name="Copy" size={12} aria-hidden="true" />
                      </span>
                      <span className="t-icon" data-visible={isCopied}>
                        <Icon name="Check" size={12} aria-hidden="true" />
                      </span>
                    </span>
                  </Button>

                  <Button
                    type="button"
                    unstyled
                    aria-pressed={snippet.pinned}
                    aria-label={
                      snippet.pinned ? `取消置顶「${snippet.title}」` : `置顶「${snippet.title}」`
                    }
                    title={snippet.pinned ? '取消置顶' : '置顶'}
                    onClick={() => void handleTogglePin(snippet)}
                    className={cx(
                      ROW_ACTION_BUTTON_CLASS,
                      snippet.pinned && 'bg-ds-accent-soft text-ds-accent-text hover:text-ds-accent-text'
                    )}
                  >
                    <Icon name="Pin" size={12} aria-hidden="true" />
                  </Button>

                  <Button
                    type="button"
                    unstyled
                    aria-label={`编辑「${snippet.title}」`}
                    title="编辑"
                    onClick={() => handleStartEdit(snippet)}
                    className={ROW_ACTION_BUTTON_CLASS}
                  >
                    <Icon name="Pencil" size={12} aria-hidden="true" />
                  </Button>

                  <Button
                    type="button"
                    unstyled
                    aria-label={`删除「${snippet.title}」`}
                    title="删除"
                    onClick={() => void handleDeleteSnippet(snippet)}
                    className={cx(ROW_ACTION_BUTTON_CLASS, 'hover:text-ds-danger-text')}
                  >
                    <Icon name="Trash2" size={12} aria-hidden="true" />
                  </Button>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
