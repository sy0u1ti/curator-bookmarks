import { OPTION_SURFACE_CLASS } from './option-layout-classes.js'
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button } from '../../ui/base/Button.js'
import {
  DialogBackdrop,
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPanel,
  DialogTitle
} from '../../ui/base/Dialog.js'
import { EmptyState } from '../../ui/base/EmptyState.js'
import { ErrorState } from '../../ui/base/ErrorState.js'
import { Tooltip } from '../../ui/base/Tooltip.js'
import { Select } from '../../ui/base/Select.js'
import { Input } from '../../ui/base/Input.js'
import { InboxUndoUnavailableError, type InboxItem } from '../../shared/inbox.js'
import { formatInboxAnalysisFailure } from '../../shared/inbox-error-copy.js'
import { sendInboxReview, sendInboxUndoLastMove, sendInboxUndoMove } from '../../shared/inbox-client.js'
import type { InboxReviewMessage, InboxReviewResult, InboxUndoLastMoveMessage, InboxUndoMoveMessage } from '../../shared/messages.js'
import type { FolderRecord } from '../../shared/types.js'
import { formatBookmarkPath } from '../../shared/bookmark-path.js'
import { displayUrl } from '../../shared/text.js'
import { Icon } from '../../ui/icons/Icon.js'
import { StableLabel, StatusMessage } from '../../ui/base/StatusMessage.js'
import { RollingNumber } from '../../ui/motion/RollingNumber'
import { useListExit, type MountedListEntry } from '../../ui/motion/useListExit.js'
import {
  formatInboxAnalyzingMoveConfirmDesc,
  formatInboxAnalyzingMoveConfirmTitle,
  formatInboxAnalyzingMovedToast,
  formatInboxAnalyzingSelectAria,
  formatInboxAnalyzingStage,
  formatRecycleTargetPath,
  T14A_HANDOFF_COPY
} from './inbox-recycle-handoff-copy.js'
import { getInboxReviewData, refreshInboxReview, useInboxReviewData } from './inbox-review-store.js'
import {
  OPTIONS_MODAL_ACTIONS_CLASS,
  OPTIONS_MODAL_BACKDROP_CLASS,
  OPTIONS_MODAL_BUTTON_CLASS,
  OPTIONS_MODAL_COPY_CLASS,
  OPTIONS_MODAL_PANEL_CLASS,
  OPTIONS_MODAL_PRIMARY_BUTTON_CLASS,
  OPTIONS_MODAL_TITLE_CLASS
} from './options-modal-classes.js'
import { OptionEmptyState } from './OptionEmptyState.js'
import { showOptionsUndoToast } from './options-undo-toast-store.js'

const PAGE_SIZE = 20
const NEW_FOLDER_VALUE = '__inbox-recommended-new__'
const PATH_SEPARATOR = ' / '
const EMPTY_PENDING: InboxItem[] = []
const ANALYZING_STAGE_RESERVE = [
  T14A_HANDOFF_COPY.T14A_INBOX_STATUS_QUEUED,
  T14A_HANDOFF_COPY.T14A_INBOX_STATUS_READING_PAGE,
  T14A_HANDOFF_COPY.T14A_INBOX_STATUS_REQUESTING_AI,
  T14A_HANDOFF_COPY.T14A_INBOX_STATUS_ANALYZING_FALLBACK
]

type InboxRunMessage = InboxReviewMessage | InboxUndoLastMoveMessage | InboxUndoMoveMessage
/** Resolves to an error message, or an empty string on success. */
type InboxReviewRunner = (message: InboxRunMessage) => Promise<string>
type FolderOption = { value: string; label: ReactNode }

function readableFailure(error: unknown, fallback: string): string {
  return error instanceof Error && /\p{Script=Han}/u.test(error.message) ? error.message : fallback
}

export function InboxReview() {
  const { data, error } = useInboxReviewData()
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const pendingOperation = useRef(false)
  const generation = useRef(0)
  useEffect(() => () => { generation.current++; pendingOperation.current = false }, [])
  const folders = data?.folders
  const folderOptions = useMemo(() => (folders || []).map(folder => ({ value: folder.id, label: formatBookmarkPath(folder.path || folder.title, PATH_SEPARATOR) })), [folders])
  const folderMap = useMemo(() => new Map((folders || []).map(folder => [folder.id, folder])), [folders])

  const run = useCallback<InboxReviewRunner>(async function run(message) {
    const undoFailure = (error: unknown) => {
      const detail = readableFailure(error, '撤销失败，请重试。')
      const retry = message.type === 'inbox:undo-move' && !(error instanceof InboxUndoUnavailableError)
      showOptionsUndoToast({ title: '撤销失败', detail, tone: 'error', onUndo: retry ? async () => { await run(message) } : undefined })
    }
    if (pendingOperation.current) {
      const detail = '另一项待整理操作正在进行，请稍后重试。'
      if (message.type !== 'inbox:review') undoFailure(new Error(detail))
      return detail
    }
    pendingOperation.current = true
    const request = generation.current
    setBusy(true)
    let result: InboxReviewResult | undefined
    let failure = ''
    try {
      if (message.type === 'inbox:review') result = await sendInboxReview(message)
      else if (message.type === 'inbox:undo-move') await sendInboxUndoMove(message.moveId)
      else await sendInboxUndoLastMove()
    } catch (error) {
      console.warn('[Curator] 待整理操作失败', error)
      failure = readableFailure(error, '操作失败，请重试。')
      if (message.type !== 'inbox:review') undoFailure(error)
    } finally {
      if (request === generation.current) {
        await refreshInboxReview()
        if (request === generation.current) { pendingOperation.current = false; setBusy(false) }
      }
    }
    if (result && request === generation.current && message.type === 'inbox:review' && (message.action === 'accept' || message.action === 'move')) {
      const receipt = result.undo
      const folder = getInboxReviewData()?.folders.find(candidate => candidate.id === (receipt?.toFolderId || message.folderId))
      const targetLabel = folder?.title || (message.folderPath ? formatRecycleTargetPath(message.folderPath) : '') || '未命名文件夹'
      if (result.movedDuringAnalysis) {
        showOptionsUndoToast({
          title: formatInboxAnalyzingMovedToast(targetLabel),
          ...(receipt ? { onUndo: async () => { await run({ type: 'inbox:undo-move', moveId: receipt.moveId }) } } : {})
        })
      } else if (receipt) {
        showOptionsUndoToast({
          title: folder ? `已移到「${folder.title || '未命名文件夹'}」` : '已移动',
          onUndo: async () => { await run({ type: 'inbox:undo-move', moveId: receipt.moveId }) }
        })
      } else {
        showOptionsUndoToast({ title: result.message, tone: result.recordFailed ? 'error' : 'success' })
      }
    }
    return failure
  }, [])
  const undoLastMove = () => run({ type: 'inbox:undo-last-move' })

  const pending = data?.pending ?? EMPTY_PENDING
  const indexedPending = useMemo(
    () => pending.map(item => ({
      item,
      searchText: `${item.title} ${item.url}`.toLocaleLowerCase()
    })),
    [pending]
  )
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const filtered = useMemo(
    () => (normalizedQuery
      ? indexedPending.filter(entry => entry.searchText.includes(normalizedQuery)).map(entry => entry.item)
      : pending),
    [indexedPending, normalizedQuery, pending]
  )
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const currentPage = Math.min(page, pageCount - 1)
  const visible = filtered.slice(currentPage * PAGE_SIZE, currentPage * PAGE_SIZE + PAGE_SIZE)
  const rows = useListExit(visible, item => item.captureId, `${normalizedQuery}\u0000${currentPage}`)
  const searchable = pending.length > 1 || Boolean(query)
  const emptyReady = Boolean(data) && !error && !pending.length && !rows.length

  if (emptyReady) {
    return (
      <section aria-labelledby="inbox-review-title" className="mt-5 mb-7">
        <h3 id="inbox-review-title" className="sr-only">待整理 0 条</h3>
        <OptionEmptyState
          title="没有待整理的书签"
          description="用快捷键保存或自动分析未命中分类的书签，会暂存在这里等待确认。"
          actions={data?.inbox.lastUndoMove
            ? [{ label: '撤销最近一次移动', onClick: () => void undoLastMove(), variant: 'secondary' }]
            : [{ action: 'open-auto-analyze', label: '前往通用设置', variant: 'secondary' }]}
        />
      </section>
    )
  }

  if (!data && error) {
    return (
      <section aria-labelledby="inbox-review-title" className="mt-5 mb-7">
        <ErrorState
          surface="card"
          titleAs="h3"
          titleId="inbox-review-title"
          title="无法读取待整理书签"
          detail={error}
          actions={
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void refreshInboxReview()}>
              重新读取
            </Button>
          }
        />
      </section>
    )
  }

  return <section aria-labelledby="inbox-review-title" className={`options-interactive-surface mt-6 mb-7 ${OPTION_SURFACE_CLASS} px-6 max-[760px]:px-4`}>
    <div className="flex min-h-[68px] flex-wrap items-center gap-3 py-4">
      {searchable ? <label className="relative flex min-w-[220px] flex-1 items-center text-ds-text-muted">
        <Icon name="Search" size={15} aria-hidden="true" className="pointer-events-none absolute left-3" />
        <Input
          className="bg-ds-surface-2 pl-9 text-[13px]"
          aria-label="搜索待整理书签"
          placeholder="搜索标题或网址"
          value={query}
          onChange={event => { setQuery(event.target.value); setPage(0) }}
        />
      </label> : null}
      <h3 id="inbox-review-title" className={`m-0 text-[13px] font-medium tabular-nums text-ds-text-secondary ${searchable ? '' : 'flex-1'}`}>
        <span className="sr-only">待整理 </span><RollingNumber text={pending.length} /> 条
      </h3>
      {data?.inbox.lastUndoMove ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => void undoLastMove()}>
        <Icon name="RotateCcw" size={14} aria-hidden="true" />撤销最近一次移动
      </Button> : null}
    </div>
    {error ? <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-ds-sm border border-ds-danger/30 bg-ds-danger-soft/60 px-3.5 py-2.5">
      <div className="flex min-w-0 flex-1 items-center gap-2 text-[13px] text-ds-danger-text">
        <Icon name="AlertTriangle" size={14} aria-hidden="true" className="shrink-0" />
        <p role="alert" className="m-0 min-w-0 [overflow-wrap:anywhere]">{error}</p>
      </div>
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => void refreshInboxReview()}>重新读取</Button>
    </div> : null}
    {!data ? (!error ? (
      <div className="grid gap-3 border-t border-ds-border-subtle/70 py-6" role="status" aria-live="polite">
        <div className="curator-skeleton-shimmer h-14 rounded-ds-sm bg-ds-surface-2" aria-hidden="true" />
        <div className="curator-skeleton-shimmer h-14 rounded-ds-sm bg-ds-surface-2/75" aria-hidden="true" />
        <span className="sr-only">正在读取…</span>
      </div>
    ) : null)
      : !pending.length && !rows.length ? (
        <div className="border-t border-ds-border-subtle/70 py-4">
          <EmptyState size="card" icon="CheckCircle2" title="没有待整理的书签" description="通过快捷键或弹窗收集的网页会出现在这里。" />
        </div>
      )
      : filtered.length === 0 && !rows.length ? (
        <div className="border-t border-ds-border-subtle/70 py-4">
          <EmptyState
            size="card"
            icon="Search"
            title="没有匹配的书签"
            live
            actions={<Button size="sm" variant="secondary" type="button" onClick={() => { setQuery(''); setPage(0) }}>清空筛选</Button>}
          />
        </div>
      )
      : <InboxReviewList rows={rows} bookmarks={data.bookmarks} folderMap={folderMap} folderOptions={folderOptions} busy={busy} run={run} />}
    {filtered.length > PAGE_SIZE ? <div className="flex items-center justify-end gap-3 border-t border-ds-border-subtle/70 py-3">
      <span className="text-xs tabular-nums text-ds-text-secondary"><RollingNumber text={currentPage + 1} /> / <RollingNumber text={pageCount} /></span>
      <Button size="sm" variant="secondary" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>上一页</Button>
      <Button size="sm" variant="secondary" disabled={currentPage + 1 >= pageCount} onClick={() => setPage(currentPage + 1)}>下一页</Button>
    </div> : null}
  </section>
}

function InboxReviewList({ rows, bookmarks, folderMap, folderOptions, busy, run }: { rows: MountedListEntry<InboxItem>[]; bookmarks: Map<string, { url?: string }>; folderMap: Map<string, FolderRecord>; folderOptions: FolderOption[]; busy: boolean; run: InboxReviewRunner }) {
  return <div className="flex flex-col">
    {rows.map(entry =>
      <div ref={entry.ref} className="t-list-exit border-t border-ds-border-subtle/70" data-exiting={entry.exiting ? 'true' : 'false'} inert={entry.exiting || undefined} key={entry.key}>
        <div className="t-list-exit-inner">
          <InboxReviewRow item={entry.item} stale={bookmarks.get(entry.item.bookmarkId)?.url !== entry.item.url} folderMap={folderMap} folderOptions={folderOptions} busy={busy || entry.exiting} run={run} />
        </div>
      </div>)}
  </div>
}

function renderRecommendedLabel(label: ReactNode) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <Icon name="Sparkles" size={13} aria-hidden="true" className="shrink-0 text-ds-accent" />
      <span className="truncate">{label}</span>
    </span>
  )
}

const InboxReviewRow = memo(function InboxReviewRow({ item, stale, folderMap, folderOptions, busy, run }: { item: InboxItem; stale: boolean; folderMap: Map<string, FolderRecord>; folderOptions: FolderOption[]; busy: boolean; run: InboxReviewRunner }) {
  const [chosenFolderId, setChosenFolderId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const analyzing = !stale && item.status === 'analyzing'
  const folderDisabled = busy || stale
  const retryDisabled = busy || analyzing || stale
  const recommendedPath = !stale && !analyzing && item.recommendedFolderPath ? item.recommendedFolderPath : ''
  const recommendedFolder = item.recommendedFolderId ? folderMap.get(item.recommendedFolderId) : undefined
  const recommendedTarget = recommendedPath ? (recommendedFolder ? recommendedFolder.id : item.recommendedFolderId ? null : NEW_FOLDER_VALUE) : null
  const target = chosenFolderId ?? recommendedTarget
  const selectedFolder = target && target !== NEW_FOLDER_VALUE ? folderMap.get(target) : undefined
  const selectedTargetLabel = selectedFolder?.title ?? ''
  const options = useMemo(() => {
    if (recommendedTarget === NEW_FOLDER_VALUE) {
      return [{ value: NEW_FOLDER_VALUE, label: renderRecommendedLabel(`${formatBookmarkPath(recommendedPath, PATH_SEPARATOR)}（新建）`) }, ...folderOptions]
    }
    if (recommendedTarget) {
      return folderOptions.map(option => option.value === recommendedTarget ? { ...option, label: renderRecommendedLabel(option.label) } : option)
    }
    return folderOptions
  }, [folderOptions, recommendedPath, recommendedTarget])

  useEffect(() => {
    if (!analyzing && confirmOpen) setConfirmOpen(false)
  }, [analyzing, confirmOpen])

  const act = async (action: InboxReviewMessage['action']) => {
    setError('')
    const folder = target && target !== NEW_FOLDER_VALUE ? folderMap.get(target) : undefined
    const accept = !analyzing && action === 'move' && (target === NEW_FOLDER_VALUE || (Boolean(target) && target === recommendedTarget))
    const failure = await run({
      type: 'inbox:review', bookmarkId: item.bookmarkId, captureId: item.captureId,
      action: accept ? 'accept' : action,
      ...(action === 'move' && !accept ? { folderId: folder?.id, folderPath: folder?.path } : {})
    })
    setError(failure)
  }

  const handleMoveClick = () => {
    if (analyzing) {
      setConfirmOpen(true)
      return
    }
    void act('move')
  }

  const confirmAnalyzingMove = () => {
    setConfirmOpen(false)
    void act('move')
  }

  const failedCopy = item.status === 'failed' ? formatInboxAnalysisFailure(item.lastError) : ''
  const stageCopy = analyzing ? formatInboxAnalyzingStage(item.analysisStage) : ''
  const note = error || (stale ? '地址已变化，旧建议不再适用。处理后请重新保存。' : analyzing ? stageCopy : failedCopy || item.lastError || '')
  const noteTone = error || item.status === 'failed' ? 'error' : stale ? 'warning' : 'neutral'
  const confidence = Math.round((item.confidence || 0) * 100)
  const urlLabel = displayUrl(item.url)
  const hasRecommendation = Boolean(recommendedPath && (item.recommendationReason || confidence > 0))
  const recommendationContent = hasRecommendation ? (
    <>
      {item.recommendationReason}
      {confidence > 0 ? <span className="ml-2 whitespace-nowrap tabular-nums text-ds-text-muted">置信度 {confidence}%</span> : null}
    </>
  ) : null
  const moveLabel = analyzing
    ? T14A_HANDOFF_COPY.T14A_INBOX_ANALYZING_MANUAL_MOVE_BTN
    : target === NEW_FOLDER_VALUE
      ? '新建并移动'
      : '移动'
  const selectAriaLabel = analyzing
    ? formatInboxAnalyzingSelectAria(item.title)
    : `为 ${item.title} 选择目录`
  const confirmTitleId = `inbox-analyzing-move-title-${item.captureId}`
  const confirmDescId = `inbox-analyzing-move-desc-${item.captureId}`

  return <article className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-8 gap-y-3 py-4 max-[1180px]:grid-cols-1" data-inbox-status={item.status} data-inbox-bookmark-id={item.bookmarkId}>
    <div className="min-w-0">
      <a className="block truncate rounded-ds-xs text-[15px] font-semibold text-ds-text-primary no-underline outline-none hover:underline focus-visible:underline focus-visible:shadow-ds-focus" href={item.url} target="_blank" rel="noreferrer" title={item.title}>{item.title}</a>
      {analyzing ? (
        <>
          <p className="m-0 mt-1 truncate text-xs text-ds-text-muted" title={item.url}>{urlLabel}</p>
          <StatusMessage
            className="m-0 mt-2 text-xs leading-relaxed text-ds-text-secondary"
            reserve={ANALYZING_STAGE_RESERVE}
            tone={error ? 'error' : 'neutral'}
            title={note}
          >
            {note}
          </StatusMessage>
          <p className="m-0 mt-1 text-xs leading-relaxed text-ds-text-muted" data-inbox-analyzing-hint="true">
            {T14A_HANDOFF_COPY.T14A_INBOX_ANALYZING_MANUAL_HINT}
          </p>
        </>
      ) : hasRecommendation ? (
        <>
          <p className="m-0 mt-1 truncate text-xs text-ds-text-muted" title={item.url}>{urlLabel}</p>
          <StatusMessage
            className="m-0 mt-2.5 text-xs leading-relaxed text-ds-text-secondary"
            reserve={[recommendationContent]}
            tone={note ? noteTone : 'neutral'}
            title={note || undefined}
          >
            {note || recommendationContent}
          </StatusMessage>
        </>
      ) : (
        <StatusMessage
          className="m-0 mt-1 text-xs leading-[1.5] text-ds-text-muted"
          reserve={[<span className="block truncate">{urlLabel}</span>]}
          tone={note ? noteTone : 'neutral'}
          title={note || item.url}
        >
          {note || <span className="block truncate">{urlLabel}</span>}
        </StatusMessage>
      )}
    </div>
    <div className="flex flex-nowrap items-center gap-2 max-[1180px]:flex-wrap">
      <Select className="w-[260px] max-[520px]:w-full" triggerClassName="w-full" valueClassName="truncate text-left" ariaLabel={selectAriaLabel} searchable="auto" searchPlaceholder="搜索目录…" value={target} onValueChange={setChosenFolderId} disabled={folderDisabled} placeholder="选择目录" options={options} />
      <Button size="sm" variant="primary" disabled={folderDisabled || !target} onClick={handleMoveClick}>
        <StableLabel text={moveLabel} reserve={['移动', '新建并移动', T14A_HANDOFF_COPY.T14A_INBOX_ANALYZING_MANUAL_MOVE_BTN]} />
      </Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act('keep')}>
        <StableLabel text={stale || analyzing ? '结清待办' : '保留原位'} reserve={['结清待办', '保留原位']} />
      </Button>
      <Tooltip content="重新分析">
        <Button size="icon-sm" variant="ghost" disabled={retryDisabled} aria-label="重新分析" onClick={() => void act('retry')}>
          <Icon name="RefreshCw" size={14} className={analyzing ? 'animate-spin motion-reduce:animate-none' : undefined} aria-hidden="true" />
        </Button>
      </Tooltip>
    </div>
    <DialogOverlay
      className="fixed inset-0 z-30 grid place-items-center p-5 pointer-events-none"
      open={confirmOpen}
      onOpenChange={setConfirmOpen}
      keepMounted={false}
      modal
    >
      <DialogBackdrop className={OPTIONS_MODAL_BACKDROP_CLASS} />
      <DialogPanel
        layout="centered"
        className={OPTIONS_MODAL_PANEL_CLASS}
        aria-labelledby={confirmTitleId}
        aria-describedby={confirmDescId}
      >
        <DialogHeader>
          <DialogTitle id={confirmTitleId} className={OPTIONS_MODAL_TITLE_CLASS}>
            {formatInboxAnalyzingMoveConfirmTitle(selectedTargetLabel)}
          </DialogTitle>
        </DialogHeader>
        <DialogBody>
          <DialogDescription id={confirmDescId} className={OPTIONS_MODAL_COPY_CLASS}>
            {formatInboxAnalyzingMoveConfirmDesc(selectedTargetLabel)}
          </DialogDescription>
        </DialogBody>
        <DialogFooter className={OPTIONS_MODAL_ACTIONS_CLASS}>
          <Button size="sm" variant="secondary" className={OPTIONS_MODAL_BUTTON_CLASS} onClick={() => setConfirmOpen(false)}>
            取消
          </Button>
          <Button size="sm" variant="primary" className={OPTIONS_MODAL_PRIMARY_BUTTON_CLASS} disabled={busy} onClick={confirmAnalyzingMove}>
            {T14A_HANDOFF_COPY.T14A_INBOX_ANALYZING_MOVE_CONFIRM_BTN}
          </Button>
        </DialogFooter>
      </DialogPanel>
    </DialogOverlay>
  </article>
})
