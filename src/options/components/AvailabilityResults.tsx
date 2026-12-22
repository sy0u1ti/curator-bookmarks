import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { displayUrl } from '../../shared/text.js'
import { STORAGE_KEYS } from '../../shared/constants.js'
import { loadContentSnapshotBookmarkIdSet } from '../../shared/content-snapshot-reader.js'
import { buildBookmarkManagerHash } from '../../shared/extension-surfaces.js'
import {
  WAYBACK_API_ORIGIN_PATTERN,
  assessWaybackEligibility,
  lookupWaybackSnapshot,
  type WaybackSnapshotMatch
} from '../../shared/wayback-recovery.js'
import { Button } from '../../ui/base/Button'
import { CheckboxControl } from '../../ui/base/Checkbox'
import { Popover } from '../../ui/base/Popover'
import { StableLabel } from '../../ui/base/StatusMessage'
import { Icon } from '../../ui/icons/Icon'
import type { IconName } from '../../ui/icons/icon-map'
import { cx } from '../../ui/base/utils'
import { TextSwap } from '../../ui/motion/TextSwap'
import { useListExit } from '../../ui/motion/useListExit'
import {
  handleAvailabilityResultAction,
  replaceAvailabilityBookmarkWithWaybackSnapshot
} from '../options-controller'
import { navigateToOptionsSectionHash } from '../options-section-store.js'
import { useAvailabilityResultsState } from './availability-results-store.js'
import { OPTION_LIST_ROW_CLASS, OPTION_RESULT_CHECKBOX_CLASS } from './option-layout-classes.js'
import { OptionEmptyState } from './OptionEmptyState.js'
import { OptionDetails } from './OptionDetails.js'
import { OptionActionsMenu, type OptionMenuAction } from './OptionActionsMenu.js'
import type { AvailabilityResultCardViewModel, AvailabilityResultPanelKind } from './availability-results-types.js'

const CARD_CLASS = `${OPTION_LIST_ROW_CLASS} data-[selected=true]:bg-ds-selected`
const BADGE_CLASS = 'inline-flex min-h-6 max-w-full items-center rounded-full border px-2.5 py-1 text-xs font-medium leading-4 transition-colors duration-ds-standard ease-ds-standard motion-reduce:transition-none'
const TONES: Record<string, string> = {
  danger: 'border-ds-danger/35 bg-ds-danger-soft text-ds-danger-text',
  warning: 'border-ds-warning/35 bg-ds-warning-soft text-ds-warning-text',
  success: 'border-ds-success/35 bg-ds-success-soft text-ds-success-text',
  muted: 'border-ds-border bg-ds-surface-2 text-ds-text-secondary'
}
const ACTION_ICONS: Record<string, IconName> = { 'hide-run': 'EyeOff', 'ignore-bookmark': 'Bookmark', 'ignore-domain': 'Globe', 'ignore-folder': 'Folder' }
const DETAIL_TEXT = 'm-0 text-[13px] leading-[1.65] text-ds-text-secondary [overflow-wrap:anywhere]'

type WaybackInlineState =
  | { phase: 'idle' }
  | { phase: 'loading' }
  | { phase: 'found'; snapshot: WaybackSnapshotMatch; calendarUrl: string; replacing?: boolean; replaceError?: string }
  | { phase: 'empty'; message: string; calendarUrl: string }
  | { phase: 'error'; message: string; calendarUrl: string }

function requestWaybackOriginPermissionSync(): Promise<boolean> {
  const permissionsApi = chrome?.permissions
  if (!permissionsApi || typeof permissionsApi.request !== 'function') {
    return Promise.resolve(true)
  }
  return new Promise<boolean>((resolve) => {
    try {
      permissionsApi.request({ origins: [WAYBACK_API_ORIGIN_PATTERN] }, (granted) => {
        if (chrome.runtime?.lastError) {
          resolve(false)
          return
        }
        resolve(Boolean(granted))
      })
    } catch {
      resolve(false)
    }
  })
}

const LazyBookmarkSnapshotDialog = lazy(() =>
  import('../../ui/components/BookmarkSnapshotDialog.js').then((module) => ({
    default: module.BookmarkSnapshotDialog
  }))
)

type SnapshotTarget = { bookmarkId: string; title: string; url: string; triggerElement?: HTMLElement | null }
export function AvailabilityResults({ kind }: { kind: AvailabilityResultPanelKind }) {
  const state = useAvailabilityResultsState(kind)
  const [snapshotIds, setSnapshotIds] = useState<Set<string>>(() => new Set())
  const [snapshotTarget, setSnapshotTarget] = useState<SnapshotTarget | null>(null)
  const [snapshotDialogMounted, setSnapshotDialogMounted] = useState(false)

  useEffect(() => {
    if (snapshotTarget && !snapshotDialogMounted) {
      setSnapshotDialogMounted(true)
    }
  }, [snapshotTarget, snapshotDialogMounted])

  useEffect(() => {
    let active = true
    const refresh = () => {
      void loadContentSnapshotBookmarkIdSet()
        .then((ids) => { if (active) setSnapshotIds(ids) })
        .catch((error) => { console.warn('读取本地快照索引失败。', error) })
    }
    refresh()
    const listener = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
      if (areaName === 'local' && STORAGE_KEYS.contentSnapshotIndex in changes) refresh()
    }
    chrome.storage?.onChanged?.addListener(listener)
    return () => {
      active = false
      chrome.storage?.onChanged?.removeListener(listener)
    }
  }, [])

  const rows = useListExit(state.results, result => String(result.bookmarkId), kind)

  if (!rows.length) return <OptionEmptyState embedded className="px-6 py-6 max-[760px]:px-4" title={state.emptyMessage} />
  return (
    <>
      {rows.map(row => (
        <div
          key={row.key}
          ref={row.ref}
          className="t-list-exit"
          data-exiting={row.exiting ? 'true' : 'false'}
          inert={row.exiting || undefined}
        >
          <div className="t-list-exit-inner">
            <AvailabilityResultCard
              kind={kind}
              result={row.item}
              hasSnapshot={Boolean(row.item.bookmarkId && snapshotIds.has(row.item.bookmarkId))}
              onOpenSnapshot={setSnapshotTarget}
            />
          </div>
        </div>
      ))}
      {snapshotDialogMounted ? (
        <Suspense fallback={null}>
          <LazyBookmarkSnapshotDialog
            open={snapshotTarget !== null}
            onOpenChange={(nextOpen) => {
              if (!nextOpen) {
                const triggerElement = snapshotTarget?.triggerElement
                setSnapshotTarget(null)
                if (triggerElement && triggerElement.isConnected) {
                  window.requestAnimationFrame(() => { triggerElement.focus() })
                }
              }
            }}
            bookmarkId={snapshotTarget?.bookmarkId ?? ''}
            title={snapshotTarget?.title ?? ''}
            url={snapshotTarget?.url ?? ''}
            onOpenAiSettings={() => {
              setSnapshotTarget(null)
              navigateToOptionsSectionHash('#general:full-text')
            }}
          />
        </Suspense>
      ) : null}
    </>
  )
}

function AvailabilityResultCard({ kind, result, hasSnapshot, onOpenSnapshot }: { kind: AvailabilityResultPanelKind; result: AvailabilityResultCardViewModel; hasSnapshot: boolean; onOpenSnapshot: (target: SnapshotTarget) => void }) {
  const [waybackState, setWaybackState] = useState<WaybackInlineState>({ phase: 'idle' })
  const lookupAbortRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      lookupAbortRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    lookupAbortRef.current?.abort()
    setWaybackState({ phase: 'idle' })
  }, [result.url, result.bookmarkId])

  const waybackEligibility = useMemo(() => assessWaybackEligibility(result.url), [result.url])
  const canOfferWayback = Boolean(
    waybackEligibility.eligible &&
    result.selectable &&
    !result.selectionDisabled &&
    (kind === 'failed' || result.tone === 'danger' || result.tone === 'warning')
  )
  const waybackReplacing = waybackState.phase === 'found' && Boolean(waybackState.replacing)
  const waybackBusy = waybackState.phase === 'loading' || waybackReplacing
  const waybackPopoverOpen = waybackState.phase !== 'idle'

  const closeWaybackPopover = useCallback(() => {
    if (waybackReplacing) {
      return
    }
    lookupAbortRef.current?.abort()
    setWaybackState({ phase: 'idle' })
  }, [waybackReplacing])

  const handleWaybackLookup = useCallback(async () => {
    if (!('calendarUrl' in waybackEligibility)) {
      return
    }
    lookupAbortRef.current?.abort()
    const controller = new AbortController()
    lookupAbortRef.current = controller
    const calendarUrl = waybackEligibility.calendarUrl

    const permissionPromise = requestWaybackOriginPermissionSync()
    setWaybackState({ phase: 'loading' })

    const granted = await permissionPromise
    if (controller.signal.aborted || !mountedRef.current) {
      return
    }
    if (!granted) {
      setWaybackState({
        phase: 'error',
        message: '未授予 archive.org 查询权限，可直接打开时光机日历查看。',
        calendarUrl
      })
      return
    }

    const lookupResult = await lookupWaybackSnapshot(result.url, { signal: controller.signal })
    if (controller.signal.aborted || !mountedRef.current) {
      return
    }
    if ('error' in lookupResult) {
      setWaybackState({
        phase: 'error',
        message: lookupResult.error,
        calendarUrl: lookupResult.calendarUrl || calendarUrl
      })
      return
    }
    if (!('snapshot' in lookupResult)) {
      setWaybackState({
        phase: 'empty',
        message: lookupResult.reason,
        calendarUrl: lookupResult.calendarUrl || calendarUrl
      })
      return
    }
    setWaybackState({
      phase: 'found',
      snapshot: lookupResult.snapshot,
      calendarUrl: lookupResult.calendarUrl || calendarUrl
    })
  }, [result.url, waybackEligibility])

  const handleReplaceWithWayback = useCallback(async () => {
    if (waybackState.phase !== 'found' || waybackState.replacing) {
      return
    }
    const targetSnapshot = waybackState.snapshot
    setWaybackState((previous) =>
      previous.phase === 'found' ? { ...previous, replacing: true, replaceError: '' } : previous
    )
    const outcome = await replaceAvailabilityBookmarkWithWaybackSnapshot({
      bookmarkId: result.bookmarkId,
      expectedCurrentUrl: result.url,
      snapshotUrl: targetSnapshot.url,
      snapshotDate: targetSnapshot.formattedDate
    })
    if (!mountedRef.current) {
      return
    }
    if (!outcome.ok) {
      setWaybackState((previous) =>
        previous.phase === 'found'
          ? { ...previous, replacing: false, replaceError: outcome.error || '替换失败，请重试。' }
          : previous
      )
    }
  }, [result.bookmarkId, result.url, waybackState])

  const locateDisabled = Boolean(
    result.selectionDisabled ||
    (result.quickActions.length > 0 && result.quickActions.every(action => action.disabled))
  )
  const actions: OptionMenuAction[] = [
    ...(result.bookmarkId ? [{
      id: 'locate-in-bookmarks',
      label: '在全部书签中定位',
      description: '跳转到所属文件夹查看或整理',
      icon: 'FolderOpen' as IconName,
      disabled: locateDisabled,
      onSelect: () => navigateToOptionsSectionHash(buildBookmarkManagerHash({ bookmarkId: result.bookmarkId }))
    }] : []),
    ...('calendarUrl' in waybackEligibility ? [{
      id: 'open-wayback-calendar',
      label: '在时光机查看历史',
      description: '在 Wayback Machine 打开该网页历史日历',
      icon: 'ArchiveRestore' as IconName,
      disabled: false,
      onSelect: () => {
        window.open(waybackEligibility.calendarUrl, '_blank', 'noopener,noreferrer')
      }
    }] : []),
    ...result.quickActions.map((action, index) => ({
      id: action.action, label: action.label, description: action.impact,
      icon: ACTION_ICONS[action.action], disabled: action.disabled,
      separatorBefore: (Boolean(result.bookmarkId) && index === 0) || action.action === 'ignore-bookmark',
      onSelect: () => handleAvailabilityResultAction({ action: action.action, bookmarkId: result.bookmarkId, panel: kind })
    }))
  ]
  return (
    <article data-availability-result={result.bookmarkId} data-selected={result.selected ? 'true' : undefined} className={CARD_CLASS}>
      <div className="flex min-w-0 items-start gap-3">
        {result.selectable ? (
          <label className="inline-flex min-h-6 min-w-6 cursor-pointer items-center justify-center" htmlFor={'availability-result-' + kind + '-' + result.bookmarkId}>
            <CheckboxControl
              id={'availability-result-' + kind + '-' + result.bookmarkId}
              aria-label={result.selectionLabel}
              className={OPTION_RESULT_CHECKBOX_CLASS}
              checked={result.selected}
              disabled={result.selectionDisabled}
              onCheckedChange={checked => handleAvailabilityResultAction({ action: 'toggle-selection', bookmarkId: result.bookmarkId, checked: Boolean(checked), panel: kind })}
              unstyled
            />
          </label>
        ) : null}
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
            <strong className="min-w-0 flex-1 text-[15px] font-semibold leading-6 text-ds-text-primary [overflow-wrap:anywhere]">{result.title || '未命名书签'}</strong>
            <span className={cx(BADGE_CLASS, TONES[result.tone] || TONES.muted)}>
              <TextSwap animate text={result.badgeText || result.statusLabel} />
            </span>
          </div>
          {result.url ? (
            <a className="mt-1 block truncate text-[13px] leading-5 text-ds-text-secondary underline-offset-4 hover:text-ds-text-primary hover:underline focus-visible:rounded-ds-xs focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus"
              href={result.url} target="_blank" rel="noreferrer noopener" title={result.url}>
              {displayUrl(result.url)}
            </a>
          ) : <p className="m-0 mt-1 text-xs text-ds-text-muted">无可打开的地址</p>}
        </div>
      </div>
      <p className="mb-0 mt-1.5 text-[13px] leading-[1.55] text-ds-text-secondary">{result.summary}</p>
      <OptionDetails
        className="mt-3"
        label="检测详情"
        ariaLabel={'检测详情：' + result.title}
        triggerVariant="ghost"
        actions={<>
          {result.selectable ? <Button size="sm" variant="secondary" disabled={result.retestDisabled} aria-label={(result.retestLabel || '重新检测') + '：' + result.title}
            onClick={() => handleAvailabilityResultAction({ action: 'retest', bookmarkId: result.bookmarkId, panel: kind })}>
            <Icon name="RefreshCw" size={14} aria-hidden="true" />
            <StableLabel text={result.retestLabel || '重新检测'} reserve={['重新检测', '重新检测中…', '授权并重测']} />
          </Button> : null}
          {result.url ? <Button size="sm" variant="ghost" aria-label={result.openLabel} render={<a aria-label={result.openLabel} href={result.url} target="_blank" rel="noreferrer noopener" />}>
            <Icon name="ExternalLink" size={14} aria-hidden="true" />打开
          </Button> : null}
          {hasSnapshot && result.bookmarkId ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            data-availability-action="read-snapshot"
            onClick={(event) => onOpenSnapshot({ bookmarkId: result.bookmarkId, title: result.title, url: result.url, triggerElement: event.currentTarget })}
          >
            <Icon name="FileText" size={14} aria-hidden="true" />本地快照
          </Button>
          ) : null}
          {canOfferWayback ? (
            <Popover
              open={waybackPopoverOpen}
              keepMounted={false}
              align="end"
              side="bottom"
              sideOffset={6}
              popupClassName="w-[min(360px,calc(100vw-32px))] max-w-none"
              onOpenChange={(nextOpen) => {
                if (nextOpen) {
                  if (!waybackBusy) {
                    void handleWaybackLookup()
                  }
                  return
                }
                closeWaybackPopover()
              }}
              trigger={
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={waybackBusy}
                  aria-label={'查找时光机存档：' + result.title}
                >
                  <Icon name="ArchiveRestore" size={14} aria-hidden="true" />
                  <StableLabel
                    text={waybackState.phase === 'loading' ? '查询中…' : waybackReplacing ? '替换中…' : '时光机'}
                    reserve={['查询中…', '替换中…', '时光机']}
                  />
                </Button>
              }
            >
              <div
                role="status"
                aria-live="polite"
                className="grid gap-2.5 text-xs text-ds-text-secondary"
              >
                {waybackState.phase === 'loading' ? (
                  <div className="flex items-center justify-between gap-2">
                    <span className="min-w-0 flex-1">正在查询 Wayback Machine 历史存档…</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={closeWaybackPopover}
                    >
                      取消
                    </Button>
                  </div>
                ) : waybackState.phase === 'found' ? (
                  <>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="m-0 font-medium text-ds-text-primary">
                          找到时光机存档（{waybackState.snapshot.formattedDate}）
                        </p>
                        {waybackState.replaceError ? (
                          <p className="m-0 mt-1 text-ds-danger-text">{waybackState.replaceError}</p>
                        ) : (
                          <p className="m-0 mt-1 text-ds-text-muted">替换后原链接将保存在书签笔记中</p>
                        )}
                      </div>
                      <Button
                        size="icon"
                        variant="ghost"
                        disabled={waybackReplacing}
                        aria-label="关闭时光机结果"
                        onClick={closeWaybackPopover}
                      >
                        <Icon name="X" size={13} aria-hidden="true" />
                      </Button>
                    </div>
                    <div className="flex flex-wrap items-center justify-end gap-1.5">
                      <Button
                        size="sm"
                        variant="secondary"
                        render={<a href={waybackState.snapshot.url} target="_blank" rel="noreferrer noopener" />}
                      >
                        <Icon name="ExternalLink" size={13} aria-hidden="true" />预览存档
                      </Button>
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={waybackReplacing}
                        onClick={() => void handleReplaceWithWayback()}
                      >
                        <Icon name="ArchiveRestore" size={13} aria-hidden="true" />
                        <StableLabel
                          text={waybackReplacing ? '替换中…' : '替换为存档'}
                          reserve={['替换中…', '替换为存档']}
                        />
                      </Button>
                    </div>
                  </>
                ) : waybackState.phase === 'empty' || waybackState.phase === 'error' ? (
                  <>
                    <div className="flex items-start justify-between gap-2">
                      <span className={cx('min-w-0 flex-1 leading-relaxed', waybackState.phase === 'error' ? 'text-ds-danger-text' : 'text-ds-text-secondary')}>
                        {waybackState.message}
                      </span>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label="关闭时光机结果"
                        onClick={closeWaybackPopover}
                      >
                        <Icon name="X" size={13} aria-hidden="true" />
                      </Button>
                    </div>
                    <div className="flex flex-wrap items-center justify-end gap-1.5">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void handleWaybackLookup()}
                      >
                        <Icon name="RefreshCw" size={13} aria-hidden="true" />重试查询
                      </Button>
                      {waybackState.calendarUrl ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          render={<a href={waybackState.calendarUrl} target="_blank" rel="noreferrer noopener" />}
                        >
                          <Icon name="ExternalLink" size={13} aria-hidden="true" />打开时光机日历
                        </Button>
                      ) : null}
                    </div>
                  </>
                ) : null}
              </div>
            </Popover>
          ) : null}
          {result.selectable ? <Button size="sm" variant="ghost" className="hover:bg-ds-danger-soft hover:text-ds-danger-text" disabled={result.deleteDisabled}
            aria-label={'删除书签：' + result.title}
            onClick={() => handleAvailabilityResultAction({ action: 'delete', bookmarkId: result.bookmarkId, panel: kind })}>
            <Icon name="Trash2" size={14} aria-hidden="true" />删除
          </Button> : null}
          <OptionActionsMenu actions={actions} label={'更多操作：' + result.title} triggerVariant="ghost" />
        </>}
      >
        <div className="grid min-w-0 gap-3">
          <div>
            <strong className="mb-1 block text-xs font-medium text-ds-text-primary">检测依据</strong>
            <p className={DETAIL_TEXT}>{result.evidenceCopy || '暂无详细检测记录。'}</p>
          </div>
          <dl className="m-0 grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 text-xs leading-[1.6]">
            <dt className="text-ds-text-muted">文件夹</dt><dd className="m-0 text-ds-text-secondary [overflow-wrap:anywhere]">{result.path || '未归档'}</dd>
            {result.showFinalUrl ? <><dt className="text-ds-text-muted">最终地址</dt><dd className="m-0 text-ds-text-secondary [overflow-wrap:anywhere]">{result.finalUrl}</dd></> : null}
          </dl>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs leading-[1.6] text-ds-text-muted">
            {result.metadataItems.map(item => <span key={item}>{item}</span>)}
          </div>
        </div>
      </OptionDetails>
    </article>
  )
}
