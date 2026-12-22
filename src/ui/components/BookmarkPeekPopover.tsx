import { Popover as BasePopover } from '@base-ui/react/popover'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentPropsWithRef,
  type ComponentType,
  type KeyboardEvent,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  type Ref
} from 'react'
import { applyBookmarkWaybackReplacement, queryBookmarkWaybackArchive } from '../../shared/bookmark-broken-rescue'
import { replaceBookmarkPlainNotesPreservingClips } from '../../shared/bookmark-highlights'
import { buildBookmarkPeekSnapshot, loadBookmarkPeekSnapshot, type BookmarkPeekSnapshot } from '../../shared/bookmark-peek'
import { setBookmarkNotes } from '../../shared/bookmark-tags'
import { writeClipboardText } from '../../shared/clipboard'
import { getSnapshotFaviconSrc, isSafeSnapshotExternalUrl } from '../../shared/content-snapshot-reader'
import type { WaybackSnapshotMatch } from '../../shared/wayback-recovery'
import { Button } from '../base/Button'
import { StableLabel, StatusMessage } from '../base/StatusMessage'
import { SurfaceMaterialProvider } from '../base/SurfaceMaterial'
import { cx } from '../base/utils'
import { Icon } from '../icons/Icon'
import { MotionPanel } from '../motion/MotionPanel'
import { RollingNumber } from '../motion/RollingNumber'
import type { BookmarkPeekTarget } from './useBookmarkPeekHover'

export interface BookmarkPeekPopoverProps {
  target: BookmarkPeekTarget | null
  surface: 'popup' | 'newtab'
  portalContainer?: HTMLElement | null
  popoverRef?: Ref<HTMLDivElement>
  SurfaceComponent?: ComponentType<ComponentPropsWithRef<'div'>>
  onClose: (options?: { restoreFocus?: boolean }) => void
  onOpenSnapshot?: (bookmark: { bookmarkId: string; title: string; url: string; triggerElement?: HTMLElement | null }) => void
  onFilterTag?: (tag: string) => void
  onOpenQuickTag?: (bookmark: {
    bookmarkId: string
    title: string
    url: string
    path?: string
    anchorElement: HTMLElement | null
    returnFocusElement?: HTMLElement | null
  }) => void
  onOpenReminder?: (bookmark: { bookmarkId: string; title: string; url: string; triggerElement?: HTMLElement | null }) => void
  onNotesSaved?: (bookmarkId: string, notes: string) => void
  onBookmarkUrlReplaced?: (bookmarkId: string, nextUrl: string) => void
  onEditingChange?: (editing: boolean) => void
  onPointerEnter?: (event: ReactPointerEvent<HTMLDivElement>) => void
  onPointerLeave?: (event: ReactPointerEvent<HTMLDivElement>) => void
}

type WaybackRescueState =
  | { phase: 'idle' }
  | { phase: 'loading' }
  | { phase: 'found'; snapshot: WaybackSnapshotMatch; calendarUrl: string; applying?: boolean; error?: string }
  | { phase: 'empty'; message: string; calendarUrl: string }
  | { phase: 'error'; message: string; calendarUrl: string }
  | { phase: 'replaced'; nextUrl: string; message: string; warning?: string }

const POPUP_SURFACE_CLASS =
  'bookmark-peek-popover grid w-[min(324px,calc(100vw_-_20px))] gap-3 rounded-ds-menu ds-popover-surface ds-inset-card text-ds-text-primary outline-none @max-[400px]/popup:w-[min(296px,calc(100vw_-_16px))] @max-[400px]/popup:gap-2.5 @max-[400px]/popup:p-3'
const NEWTAB_SURFACE_CLASS =
  'bookmark-peek-popover grid w-[min(340px,calc(100vw_-_24px))] gap-3 rounded-ds-menu border border-[var(--newtab-glass-stroke)] ds-inset-card text-[var(--ui-text-primary)] shadow-ds-popover outline-none'
const CLOSE_BTN_CLASS =
  'inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-ds-sm border-0 bg-transparent p-0 text-ds-text-muted opacity-65 outline-none transition-[opacity,background-color,color] duration-ds-fast hover:bg-ds-hover hover:text-ds-text-primary hover:opacity-100 focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus'
const PILL_HIT_AREA_CLASS =
  "relative before:content-[''] before:absolute before:inset-x-0 before:-top-[3px] before:-bottom-[3px] before:rounded-full pointer-coarse:before:-top-[6px] pointer-coarse:before:-bottom-[6px]"
const TAG_PILL_BASE_CLASS =
  'inline-flex h-5 min-w-0 max-w-[136px] items-center rounded-full border-0 bg-ds-surface-3/75 px-2 text-[11px] font-medium leading-none text-ds-text-secondary'
const TAG_PILL_BUTTON_CLASS = cx(
  TAG_PILL_BASE_CLASS,
  PILL_HIT_AREA_CLASS,
  'cursor-pointer outline-none transition-colors duration-ds-fast hover:bg-ds-accent-soft hover:text-ds-accent-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus'
)
const REMINDER_PILL_BASE_CLASS =
  'inline-flex h-5 min-w-0 max-w-full items-center gap-1 rounded-full border-0 bg-ds-accent-soft px-2 text-[11px] font-medium leading-none text-ds-accent-text'
const REMINDER_PILL_BUTTON_CLASS = cx(
  REMINDER_PILL_BASE_CLASS,
  PILL_HIT_AREA_CLASS,
  'cursor-pointer outline-none transition-opacity duration-ds-fast hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus'
)
const NOTES_TEXTAREA_CLASS =
  'w-full resize-none rounded-ds-sm border border-ds-border bg-ds-page/80 px-2.5 py-2 text-xs leading-relaxed text-ds-text-primary placeholder:text-ds-text-muted outline-none focus:border-ds-accent focus:shadow-[inset_0_0_0_2px_var(--ds-accent-soft)]'
const SECONDARY_BTN_CLASS =
  'inline-flex h-7 cursor-pointer items-center gap-1 rounded-ds-sm border-0 bg-transparent px-2 text-[11px] font-medium text-ds-text-secondary opacity-65 outline-none transition-[opacity,background-color,color] duration-ds-fast hover:bg-ds-hover hover:text-ds-text-primary hover:opacity-100 focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus disabled:cursor-not-allowed disabled:opacity-40'
const SECONDARY_ICON_BTN_CLASS =
  'inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-ds-sm border-0 bg-transparent p-0 text-ds-text-secondary opacity-65 outline-none transition-[opacity,background-color,color] duration-ds-fast hover:bg-ds-hover hover:text-ds-text-primary hover:opacity-100 focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus disabled:cursor-not-allowed disabled:opacity-40'
const PRIMARY_BTN_CLASS =
  'inline-flex h-7 cursor-pointer items-center gap-1 rounded-ds-sm border-0 bg-ds-accent px-2.5 text-[11px] font-medium text-ds-accent-contrast outline-none transition-colors duration-ds-fast hover:bg-ds-accent-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus disabled:cursor-not-allowed disabled:opacity-50'
const EDITOR_CANCEL_BTN_CLASS =
  'inline-flex h-7 cursor-pointer items-center gap-1 rounded-ds-sm border-0 bg-transparent px-2 text-[11px] font-medium text-ds-text-secondary outline-none transition-colors duration-ds-fast hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus disabled:cursor-not-allowed disabled:opacity-50'
const BROKEN_ACTION_BTN_CLASS =
  'inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-ds-sm border-0 bg-ds-surface-3/85 px-2 text-[11px] font-medium text-ds-text-primary outline-none transition-colors duration-ds-fast hover:bg-ds-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus disabled:cursor-not-allowed disabled:opacity-50'

function PeekFavicon({ url }: { url: string }) {
  const [failedSrc, setFailedSrc] = useState('')
  const src = getSnapshotFaviconSrc(url)
  if (!src || failedSrc === src) {
    return (
      <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-ds-xs bg-ds-surface-3/80 text-ds-text-muted" aria-hidden="true">
        <Icon name="Bookmark" size={11} />
      </span>
    )
  }
  return <img src={src} alt="" width={16} height={16} className="block h-4 w-4 shrink-0 rounded-ds-xs object-contain" onError={() => setFailedSrc(src)} />
}

interface BookmarkPeekBodyProps {
  target: BookmarkPeekTarget
  surface: 'popup' | 'newtab'
  popupElementRef: MutableRefObject<HTMLDivElement | null>
  keyDownHandlerRef: MutableRefObject<((event: KeyboardEvent<HTMLDivElement>) => void) | null>
  onTitleChange: (title: string) => void
  onClose: (options?: { restoreFocus?: boolean }) => void
  onOpenSnapshot?: BookmarkPeekPopoverProps['onOpenSnapshot']
  onFilterTag?: BookmarkPeekPopoverProps['onFilterTag']
  onOpenQuickTag?: BookmarkPeekPopoverProps['onOpenQuickTag']
  onOpenReminder?: BookmarkPeekPopoverProps['onOpenReminder']
  onNotesSaved?: BookmarkPeekPopoverProps['onNotesSaved']
  onBookmarkUrlReplaced?: BookmarkPeekPopoverProps['onBookmarkUrlReplaced']
  onEditingChange?: (editing: boolean) => void
}

function BookmarkPeekBody({
  target,
  surface,
  popupElementRef,
  keyDownHandlerRef,
  onTitleChange,
  onClose,
  onOpenSnapshot,
  onFilterTag,
  onOpenQuickTag,
  onOpenReminder,
  onNotesSaved,
  onBookmarkUrlReplaced,
  onEditingChange
}: BookmarkPeekBodyProps) {
  const [snapshot, setSnapshot] = useState<BookmarkPeekSnapshot>(() => buildBookmarkPeekSnapshot({ bookmark: target }))
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [editingNotes, setEditingNotes] = useState(false)
  const [noteDraft, setNoteDraft] = useState('')
  const [savingNotes, setSavingNotes] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [notesSavedMorph, setNotesSavedMorph] = useState(false)
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'error'>('idle')
  const [copyError, setCopyError] = useState('')
  const [waybackState, setWaybackState] = useState<WaybackRescueState>({ phase: 'idle' })

  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const mountedRef = useRef(true)
  const copyTimerRef = useRef<number>(0)
  const notesMorphTimerRef = useRef<number>(0)
  const waybackAbortRef = useRef<AbortController | null>(null)

  const waybackLocksPopover = waybackState.phase === 'loading' || waybackState.phase === 'found'

  useEffect(() => {
    onEditingChange?.(editingNotes || savingNotes || waybackLocksPopover)
  }, [editingNotes, onEditingChange, savingNotes, waybackLocksPopover])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      onEditingChange?.(false)
      waybackAbortRef.current?.abort()
      waybackAbortRef.current = null
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current)
      if (notesMorphTimerRef.current) window.clearTimeout(notesMorphTimerRef.current)
    }
  }, [onEditingChange])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setLoadError('')
    setEditingNotes(false)
    setSaveError('')
    setNotesSavedMorph(false)
    setWaybackState({ phase: 'idle' })
    waybackAbortRef.current?.abort()
    waybackAbortRef.current = null
    void loadBookmarkPeekSnapshot(target)
      .then((loaded) => {
        if (cancelled) return
        setSnapshot(loaded)
        onTitleChange(loaded.title)
        setNoteDraft(loaded.plainNotes)
        setLoading(false)
      })
      .catch((error) => {
        if (cancelled) return
        setLoadError(error instanceof Error ? error.message : '读取书签元数据失败。')
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [target.bookmarkId, target.folderPath, target.title, target.url, onTitleChange])

  useEffect(() => {
    if (!editingNotes) return
    const frame = window.requestAnimationFrame(() => {
      const node = textareaRef.current
      if (node) {
        node.focus({ preventScroll: true })
        node.setSelectionRange(node.value.length, node.value.length)
      }
    })
    return () => window.cancelAnimationFrame(frame)
  }, [editingNotes])

  const focusEditNotesButton = () => {
    const button = popupElementRef.current?.querySelector<HTMLElement>('[data-peek-action="edit-notes"]')
    if (button?.isConnected) button.focus({ preventScroll: true })
  }

  const exitNotesEditing = (resetDraft: boolean) => {
    focusEditNotesButton()
    setEditingNotes(false)
    setSaveError('')
    if (resetDraft) setNoteDraft(snapshot.plainNotes)
  }

  const handleSaveNotes = async () => {
    if (savingNotes) return
    setSavingNotes(true)
    setSaveError('')
    try {
      const latestSnapshot = await loadBookmarkPeekSnapshot({
        bookmarkId: target.bookmarkId,
        title: snapshot.title,
        url: snapshot.url,
        folderPath: snapshot.folderPath
      }).catch(() => snapshot)
      const merged = replaceBookmarkPlainNotesPreservingClips(latestSnapshot.notes, noteDraft)
      if ('error' in merged) {
        if (mountedRef.current) setSaveError(merged.error)
        return
      }
      await setBookmarkNotes({ id: target.bookmarkId, url: snapshot.url, title: snapshot.title }, merged.notes)
      const refreshed = await loadBookmarkPeekSnapshot({
        bookmarkId: target.bookmarkId,
        title: snapshot.title,
        url: snapshot.url,
        folderPath: snapshot.folderPath
      })
      if (!mountedRef.current) return
      setSnapshot(refreshed)
      setNoteDraft(refreshed.plainNotes)
      setNotesSavedMorph(true)
      if (notesMorphTimerRef.current) window.clearTimeout(notesMorphTimerRef.current)
      notesMorphTimerRef.current = window.setTimeout(() => {
        notesMorphTimerRef.current = 0
        setNotesSavedMorph(false)
      }, 1500)
      focusEditNotesButton()
      setEditingNotes(false)
      onNotesSaved?.(target.bookmarkId, refreshed.notes)
    } catch (error) {
      if (!mountedRef.current) return
      console.warn('速览保存书签笔记失败。', error)
      setSaveError(error instanceof Error ? error.message : '保存笔记失败，请重试。')
    } finally {
      if (mountedRef.current) setSavingNotes(false)
    }
  }

  const handleCopyLink = async () => {
    try {
      await writeClipboardText(snapshot.url)
      setCopyState('copied')
      setCopyError('')
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = 0
        setCopyState('idle')
      }, 1600)
    } catch (error) {
      console.warn('速览复制书签链接失败。', error)
      setCopyState('error')
      setCopyError(error instanceof Error ? error.message : '复制链接失败。')
    }
  }

  const handleLookupWayback = async () => {
    if (waybackState.phase === 'loading') return
    waybackAbortRef.current?.abort()
    const controller = new AbortController()
    waybackAbortRef.current = controller
    setWaybackState({ phase: 'loading' })
    const result = await queryBookmarkWaybackArchive(snapshot.url, { signal: controller.signal })
    if (!mountedRef.current || controller.signal.aborted) return
    if ('error' in result) {
      setWaybackState(result.aborted ? { phase: 'idle' } : { phase: 'error', message: result.error, calendarUrl: result.calendarUrl })
      return
    }
    if (!('snapshot' in result)) {
      setWaybackState({ phase: 'empty', message: result.reason, calendarUrl: result.calendarUrl })
      return
    }
    setWaybackState({ phase: 'found', snapshot: result.snapshot, calendarUrl: result.calendarUrl })
  }

  const handleApplyWayback = async () => {
    if (waybackState.phase !== 'found' || waybackState.applying) return
    setWaybackState({ ...waybackState, applying: true, error: undefined })
    const result = await applyBookmarkWaybackReplacement({
      bookmarkId: target.bookmarkId,
      brokenDetail: snapshot.brokenDetail,
      expectedCurrentUrl: snapshot.url,
      snapshotUrl: waybackState.snapshot.url,
      snapshotDate: waybackState.snapshot.formattedDate,
      title: snapshot.title,
      folderPath: snapshot.folderPath,
      source: surface === 'newtab' ? 'newtab' : 'popup'
    })
    if (!mountedRef.current) return
    if ('error' in result) {
      setWaybackState({ ...waybackState, applying: false, error: result.error })
      return
    }
    const refreshed = await loadBookmarkPeekSnapshot({
      bookmarkId: target.bookmarkId,
      title: snapshot.title,
      url: result.nextUrl,
      folderPath: snapshot.folderPath
    }).catch(() => ({ ...snapshot, url: result.nextUrl, brokenDetail: null }))
    if (!mountedRef.current) return
    setSnapshot(refreshed)
    setNoteDraft(refreshed.plainNotes)
    setWaybackState({
      phase: 'replaced',
      nextUrl: result.nextUrl,
      message: result.noteAppended
        ? '已替换存档链接，原址写入笔记'
        : result.noteSkippedDueToLimit
          ? '已替换存档链接（笔记已达上限）'
          : '已替换为时光机存档链接',
      warning: result.historySyncError
    })
    onBookmarkUrlReplaced?.(target.bookmarkId, result.nextUrl)
  }

  const handleTextareaKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      event.nativeEvent.stopPropagation()
      event.nativeEvent.stopImmediatePropagation()
      if (!savingNotes) exitNotesEditing(true)
      return
    }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      event.stopPropagation()
      void handleSaveNotes()
    }
  }

  const handleSurfaceKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    event.nativeEvent.stopPropagation()
    event.nativeEvent.stopImmediatePropagation()
    if (editingNotes) {
      if (!savingNotes) exitNotesEditing(true)
      return
    }
    waybackAbortRef.current?.abort()
    onClose({ restoreFocus: target.trigger === 'keyboard' })
  }

  const latestKeyDownRef = useRef(handleSurfaceKeyDown)
  latestKeyDownRef.current = handleSurfaceKeyDown

  useEffect(() => {
    const delegate = (event: KeyboardEvent<HTMLDivElement>) => {
      latestKeyDownRef.current(event)
    }
    keyDownHandlerRef.current = delegate
    return () => {
      if (keyDownHandlerRef.current === delegate) keyDownHandlerRef.current = null
    }
  }, [keyDownHandlerRef])

  const canOpenSnapshot = !loading && Boolean(onOpenSnapshot) && isSafeSnapshotExternalUrl(snapshot.url)
  const showBrokenRescue = !loading && (Boolean(snapshot.brokenDetail) || waybackState.phase === 'replaced')
  const triggerEl = target.returnFocusElement || target.anchorElement

  return (
    <>
      <div className="flex min-w-0 items-start justify-between gap-2">
        <div className="grid min-w-0 flex-1 gap-0.5">
          <div className="flex min-w-0 items-center gap-2">
            <PeekFavicon url={snapshot.url} />
            <span className="truncate text-[14px] font-semibold leading-snug text-current" title={snapshot.title}>{snapshot.title}</span>
          </div>
          <div className="flex min-w-0 items-center gap-1.5 text-[11px] leading-4 text-ds-text-muted">
            <span className="truncate" title={snapshot.url}>{snapshot.domain || snapshot.url}</span>
            {snapshot.folderPath ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="inline-flex min-w-0 items-center gap-0.5 truncate" title={snapshot.folderPath}>
                  <Icon name="Folder" size={11} className="shrink-0" aria-hidden="true" />
                  <span className="truncate">{snapshot.folderPath}</span>
                </span>
              </>
            ) : null}
          </div>
        </div>
        <Button
          type="button"
          className={CLOSE_BTN_CLASS}
          aria-label="关闭书签速览"
          title="关闭（Esc）"
          onClick={() => {
            waybackAbortRef.current?.abort()
            onClose({ restoreFocus: target.trigger === 'keyboard' })
          }}
          unstyled
        >
          <Icon name="X" size={13} aria-hidden="true" />
        </Button>
      </div>

      {loadError ? <StatusMessage tone="error" lines={2}>{loadError}</StatusMessage> : null}

      {!loading && (snapshot.tags.length > 0 || snapshot.nextReminder) ? (
        <div className="flex flex-wrap items-center gap-2 pointer-coarse:gap-y-3">
          {snapshot.tags.map((tag) =>
            onFilterTag ? (
              <button
                key={tag}
                type="button"
                className={TAG_PILL_BUTTON_CLASS}
                data-peek-tag={tag}
                title={`按 #${tag} 筛选`}
                onClick={() => {
                  onClose({ restoreFocus: false })
                  onFilterTag(tag)
                }}
              >
                <span className="min-w-0 truncate">#{tag}</span>
              </button>
            ) : (
              <span key={tag} className={TAG_PILL_BASE_CLASS} data-peek-tag={tag}>
                <span className="min-w-0 truncate">#{tag}</span>
              </span>
            )
          )}
          {snapshot.nextReminder ? (
            onOpenReminder ? (
              <button
                type="button"
                className={REMINDER_PILL_BUTTON_CLASS}
                data-peek-reminder="true"
                title={snapshot.nextReminder.note || `调整回看提醒：${snapshot.nextReminder.relativeLabel}`}
                onClick={() => {
                  onClose({ restoreFocus: false })
                  onOpenReminder({ bookmarkId: target.bookmarkId, title: snapshot.title, url: snapshot.url, triggerElement: triggerEl })
                }}
              >
                <Icon name="Bell" size={11} className="shrink-0" aria-hidden="true" />
                <span className="min-w-0 truncate">{snapshot.nextReminder.relativeLabel}</span>
              </button>
            ) : (
              <span className={REMINDER_PILL_BASE_CLASS} data-peek-reminder="true" title={snapshot.nextReminder.note || snapshot.nextReminder.relativeLabel}>
                <Icon name="Bell" size={11} className="shrink-0" aria-hidden="true" />
                <span className="min-w-0 truncate">{snapshot.nextReminder.relativeLabel}</span>
              </span>
            )
          ) : null}
        </div>
      ) : null}

      {showBrokenRescue ? (
        <div
          className={cx('curator-motion-surface grid gap-1.5 border-l-2 pl-2.5', waybackState.phase === 'replaced' ? 'border-ds-success' : 'border-ds-danger')}
          data-motion-enter="true"
          data-peek-broken="true"
        >
          {waybackState.phase === 'replaced' ? (
            <>
              <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-ds-success-text">
                <span className="peek-action-check-morph shrink-0" aria-hidden="true"><Icon name="Check" size={13} /></span>
                <span className="truncate">{waybackState.message}</span>
              </div>
              {waybackState.warning ? <StatusMessage tone="warning" lines={2}>{waybackState.warning}</StatusMessage> : null}
            </>
          ) : (
            <>
              <div className="flex min-w-0 items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5 text-xs text-ds-danger-text">
                  <Icon name="AlertTriangle" size={12} className="shrink-0" aria-hidden="true" />
                  <span className="truncate" title={snapshot.brokenDetail?.reason}>{snapshot.brokenDetail?.reason || '链接不可访问'}</span>
                </div>
                {waybackState.phase !== 'found' ? (
                  <Button
                    type="button"
                    data-peek-action="wayback-lookup"
                    className={BROKEN_ACTION_BTN_CLASS}
                    disabled={waybackState.phase === 'loading'}
                    onClick={() => void handleLookupWayback()}
                    unstyled
                  >
                    <Icon name={waybackState.phase === 'loading' ? 'LoaderCircle' : 'ArchiveRestore'} size={11} className={waybackState.phase === 'loading' ? 'animate-spin motion-reduce:animate-none' : undefined} aria-hidden="true" />
                    <StableLabel text={waybackState.phase === 'loading' ? '查询中…' : '查时光机'} reserve={['查询中…', '查时光机']} />
                  </Button>
                ) : null}
              </div>

              {waybackState.phase === 'found' ? (
                <div className="curator-motion-surface grid gap-1.5" data-motion-enter="true" data-peek-wayback-found="true">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="text-[11px] tabular-nums text-ds-text-secondary">存档 {waybackState.snapshot.formattedDate}</span>
                    <div className="flex items-center gap-1">
                      <a href={waybackState.snapshot.url} target="_blank" rel="noopener noreferrer" className={BROKEN_ACTION_BTN_CLASS} title="新标签预览存档">
                        <Icon name="ExternalLink" size={11} aria-hidden="true" />
                        <span>预览</span>
                      </a>
                      <Button
                        type="button"
                        data-peek-action="wayback-apply"
                        className={PRIMARY_BTN_CLASS}
                        disabled={Boolean(waybackState.applying)}
                        onClick={() => void handleApplyWayback()}
                        unstyled
                      >
                        <Icon name={waybackState.applying ? 'LoaderCircle' : 'ArchiveRestore'} size={11} className={waybackState.applying ? 'animate-spin motion-reduce:animate-none' : undefined} aria-hidden="true" />
                        <StableLabel text={waybackState.applying ? '替换中…' : '替换链接'} reserve={['替换中…', '替换链接']} />
                      </Button>
                    </div>
                  </div>
                  <StatusMessage
                    tone={waybackState.error ? 'error' : 'neutral'}
                    lines={1}
                    className="text-[11px] leading-4 text-ds-text-muted"
                  >
                    {waybackState.error || '替换后原链接将保留在书签笔记中'}
                  </StatusMessage>
                </div>
              ) : null}

              {(waybackState.phase === 'error' || waybackState.phase === 'empty') ? (
                <div className="curator-motion-surface grid gap-1" data-motion-enter="true">
                  <StatusMessage tone="error" lines={2}>{waybackState.message}</StatusMessage>
                  {waybackState.calendarUrl ? (
                    <a href={waybackState.calendarUrl} target="_blank" rel="noopener noreferrer" data-peek-action="wayback-calendar" className="inline-flex w-fit items-center gap-1 text-[11px] font-medium text-ds-accent-text hover:underline">
                      <Icon name="ExternalLink" size={11} aria-hidden="true" />
                      <span>查看日历页</span>
                    </a>
                  ) : null}
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {!loading && snapshot.snapshotSummary ? (
        <p className="m-0 line-clamp-2 text-xs leading-relaxed text-ds-text-secondary" data-peek-summary="true">{snapshot.snapshotSummary}</p>
      ) : null}

      {!loading && snapshot.highlights.count > 0 ? (
        <div className="grid gap-1 border-l-2 border-ds-accent-line pl-2.5" data-peek-highlights="true">
          <div className="flex items-center gap-1 text-[11px] font-medium text-ds-text-muted">
            <Icon name="StickyNote" size={11} className="shrink-0" aria-hidden="true" />
            <span className="tabular-nums">摘录 <RollingNumber text={snapshot.highlights.count} /></span>
          </div>
          <p className="m-0 line-clamp-2 text-xs leading-relaxed text-ds-text-primary">{snapshot.highlights.firstQuote}</p>
        </div>
      ) : null}

      {editingNotes ? (
        <div className="curator-motion-surface grid gap-2" data-motion-enter="true">
          <textarea
            ref={textareaRef}
            id="bookmark-peek-notes-input"
            className={NOTES_TEXTAREA_CLASS}
            rows={3}
            value={noteDraft}
            placeholder="输入书签笔记（Ctrl+Enter 保存）"
            aria-label="编辑书签笔记"
            disabled={savingNotes}
            onChange={(event) => {
              setNoteDraft(event.target.value)
              if (saveError) setSaveError('')
            }}
            onKeyDown={handleTextareaKeyDown}
          />
          <StatusMessage tone={saveError ? 'error' : 'neutral'} lines={1} className="text-xs leading-4">
            {saveError}
          </StatusMessage>
          <div className="flex items-center justify-end gap-1.5">
            <Button type="button" className={EDITOR_CANCEL_BTN_CLASS} disabled={savingNotes} onClick={() => exitNotesEditing(true)} unstyled>取消</Button>
            <Button type="button" id="bookmark-peek-notes-save" className={PRIMARY_BTN_CLASS} disabled={savingNotes} onClick={() => void handleSaveNotes()} unstyled>
              <StableLabel text={savingNotes ? '保存中…' : '保存'} reserve={['保存中…', '保存']} />
            </Button>
          </div>
        </div>
      ) : !loading && snapshot.plainNotes ? (
        <p className="m-0 line-clamp-3 whitespace-pre-wrap break-words text-xs leading-relaxed text-ds-text-secondary" data-peek-notes="true">{snapshot.plainNotes}</p>
      ) : loading ? (
        <div className="h-4 w-2/3 animate-pulse rounded-ds-xs bg-ds-surface-3/60 motion-reduce:animate-none" aria-hidden="true" />
      ) : null}

      <StatusMessage tone={copyState === 'error' && copyError ? 'error' : 'neutral'} lines={1} className="text-xs leading-4">
        {copyState === 'error' ? copyError : ''}
      </StatusMessage>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <div className="flex flex-wrap items-center gap-1">
          <Button
            type="button"
            data-peek-action="copy-url"
            className={cx(SECONDARY_BTN_CLASS, copyState === 'copied' && 'opacity-100 text-ds-success-text')}
            onClick={() => void handleCopyLink()}
            unstyled
          >
            {copyState === 'copied' ? <span className="peek-action-check-morph" aria-hidden="true"><Icon name="Check" size={12} /></span> : <Icon name="Copy" size={12} aria-hidden="true" />}
            <StableLabel text={copyState === 'copied' ? '已复制' : '复制'} reserve={['已复制', '复制']} />
          </Button>
          <Button
            type="button"
            data-peek-action="edit-notes"
            className={cx(SECONDARY_BTN_CLASS, (editingNotes || notesSavedMorph) && 'opacity-100', notesSavedMorph && 'text-ds-success-text')}
            onClick={() => {
              setNoteDraft(snapshot.plainNotes)
              setSaveError('')
              setEditingNotes((prev) => !prev)
            }}
            unstyled
          >
            {notesSavedMorph ? <span className="peek-action-check-morph" aria-hidden="true"><Icon name="Check" size={12} /></span> : <Icon name="Pencil" size={12} aria-hidden="true" />}
            <StableLabel text={notesSavedMorph ? '已保存' : snapshot.plainNotes ? '编辑笔记' : '记笔记'} reserve={['已保存', '编辑笔记', '记笔记']} />
          </Button>
          {onOpenQuickTag ? (
            <Button
              type="button"
              data-peek-action="quick-tag"
              className={SECONDARY_ICON_BTN_CLASS}
              aria-label="编辑标签"
              title="标签"
              onClick={() => {
                onClose({ restoreFocus: false })
                onOpenQuickTag({ bookmarkId: target.bookmarkId, title: snapshot.title, url: snapshot.url, path: snapshot.folderPath, anchorElement: target.anchorElement, returnFocusElement: triggerEl })
              }}
              unstyled
            >
              <Icon name="Tag" size={13} aria-hidden="true" />
            </Button>
          ) : null}
          {onOpenReminder ? (
            <Button
              type="button"
              data-peek-action="reminder"
              className={SECONDARY_ICON_BTN_CLASS}
              aria-label="设置回看提醒"
              title="回看提醒"
              onClick={() => {
                onClose({ restoreFocus: false })
                onOpenReminder({ bookmarkId: target.bookmarkId, title: snapshot.title, url: snapshot.url, triggerElement: triggerEl })
              }}
              unstyled
            >
              <Icon name="Bell" size={13} aria-hidden="true" />
            </Button>
          ) : null}
        </div>
        {canOpenSnapshot ? (
          <Button
            type="button"
            data-peek-action="read-snapshot"
            data-peek-has-snapshot={snapshot.hasSnapshot ? 'true' : 'false'}
            className={PRIMARY_BTN_CLASS}
            onClick={() => {
              onClose({ restoreFocus: false })
              onOpenSnapshot?.({ bookmarkId: target.bookmarkId, title: snapshot.title, url: snapshot.url, triggerElement: triggerEl })
            }}
            unstyled
          >
            <Icon name={snapshot.hasSnapshot ? 'FileText' : 'Download'} size={12} aria-hidden="true" />
            <span>{snapshot.hasSnapshot ? '精读' : '抓快照'}</span>
          </Button>
        ) : null}
      </div>
    </>
  )
}

export function BookmarkPeekPopover(props: BookmarkPeekPopoverProps) {
  const {
    target,
    surface,
    portalContainer,
    popoverRef,
    SurfaceComponent,
    onClose,
    onOpenSnapshot,
    onFilterTag,
    onOpenQuickTag,
    onOpenReminder,
    onNotesSaved,
    onBookmarkUrlReplaced,
    onEditingChange,
    onPointerEnter,
    onPointerLeave
  } = props
  const notesLockedRef = useRef(false)
  const popupNodeRef = useRef<HTMLDivElement | null>(null)
  const keyDownHandlerRef = useRef<((event: KeyboardEvent<HTMLDivElement>) => void) | null>(null)
  const lastAnchorRectRef = useRef<DOMRect | null>(null)
  const fallbackAnchorRef = useRef<{ getBoundingClientRect: () => DOMRect } | null>(null)

  const validTarget = target && target.anchorElement?.isConnected ? target : null
  const validTargetRef = useRef<BookmarkPeekTarget | null>(validTarget)
  validTargetRef.current = validTarget

  const [retainedTarget, setRetainedTarget] = useState<BookmarkPeekTarget | null>(validTarget)
  const [accessibleTitle, setAccessibleTitle] = useState<string>(validTarget?.title || '')

  if (validTarget && validTarget !== retainedTarget) {
    setRetainedTarget(validTarget)
    setAccessibleTitle(validTarget.title)
  }

  const isOpen = Boolean(validTarget)
  const activeTarget = validTarget ?? retainedTarget

  useLayoutEffect(() => {
    if (validTarget?.anchorElement?.isConnected) {
      lastAnchorRectRef.current = validTarget.anchorElement.getBoundingClientRect()
    }
  }, [validTarget])

  useEffect(() => {
    if (!isOpen) {
      notesLockedRef.current = false
      onEditingChange?.(false)
    }
  }, [isOpen, onEditingChange])

  const assignPopupRef = useCallback((node: HTMLDivElement | null) => {
    popupNodeRef.current = node
    if (typeof popoverRef === 'function') popoverRef(node)
    else if (popoverRef && 'current' in popoverRef) (popoverRef as { current: HTMLDivElement | null }).current = node
  }, [popoverRef])

  const handleEditingChange = useCallback((editing: boolean) => {
    notesLockedRef.current = editing
    onEditingChange?.(editing)
  }, [onEditingChange])

  const positionerAnchor = activeTarget?.anchorElement?.isConnected
    ? activeTarget.anchorElement
    : lastAnchorRectRef.current
      ? (fallbackAnchorRef.current ??= { getBoundingClientRect: () => lastAnchorRectRef.current ?? new DOMRect(0, 0, 0, 0) })
      : undefined

  const popupElement = activeTarget ? (
    <BasePopover.Popup
      id="bookmark-peek-popover"
      ref={assignPopupRef}
      tabIndex={-1}
      role="region"
      aria-label={`书签速览：${accessibleTitle || activeTarget.title}`}
      data-peek-bookmark-id={activeTarget.bookmarkId}
      data-peek-trigger={activeTarget.trigger}
      {...(surface === 'newtab' ? { 'data-newtab-bookmark-menu-surface': '' } : {})}
      initialFocus={activeTarget.trigger === 'keyboard' ? undefined : false}
      finalFocus={false}
      onKeyDown={(event) => keyDownHandlerRef.current?.(event)}
      onPointerEnter={isOpen ? onPointerEnter : undefined}
      onPointerLeave={isOpen ? onPointerLeave : undefined}
      render={<MotionPanel variant="popover" className={surface === 'newtab' ? NEWTAB_SURFACE_CLASS : POPUP_SURFACE_CLASS} />}
    >
      <BookmarkPeekBody
        key={`${activeTarget.bookmarkId}:${activeTarget.url}`}
        target={activeTarget}
        surface={surface}
        popupElementRef={popupNodeRef}
        keyDownHandlerRef={keyDownHandlerRef}
        onTitleChange={setAccessibleTitle}
        onClose={onClose}
        onOpenSnapshot={onOpenSnapshot}
        onFilterTag={onFilterTag}
        onOpenQuickTag={onOpenQuickTag}
        onOpenReminder={onOpenReminder}
        onNotesSaved={onNotesSaved}
        onBookmarkUrlReplaced={onBookmarkUrlReplaced}
        onEditingChange={handleEditingChange}
      />
    </BasePopover.Popup>
  ) : null

  return (
    <BasePopover.Root
      open={isOpen}
      modal={false}
      onOpenChange={(nextOpen, eventDetails) => {
        if (!nextOpen) {
          if (notesLockedRef.current && eventDetails.reason !== 'close-press' && eventDetails.reason !== 'imperative-action') {
            eventDetails.cancel()
            return
          }
          onClose({ restoreFocus: activeTarget?.trigger === 'keyboard' })
        }
      }}
      onOpenChangeComplete={(nextOpen) => {
        if (!nextOpen && !validTargetRef.current) {
          notesLockedRef.current = false
          keyDownHandlerRef.current = null
          setRetainedTarget(null)
        }
      }}
    >
      <BasePopover.Portal container={portalContainer ?? undefined}>
        <BasePopover.Positioner anchor={positionerAnchor} side="bottom" align="start" sideOffset={6} collisionPadding={surface === 'popup' ? 12 : 16} className="z-[10045]">
          {SurfaceComponent && popupElement ? (
            <SurfaceMaterialProvider component={SurfaceComponent}>{popupElement}</SurfaceMaterialProvider>
          ) : (
            popupElement
          )}
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  )
}
