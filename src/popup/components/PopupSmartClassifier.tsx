import { scrollAreaRef } from '../../ui/base/scroll-area'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { AiThinkingOrb } from '../../ui/ai/AiThinkingOrb'
import { Button } from '../../ui/base/Button'
import { ErrorState } from '../../ui/base/ErrorState'
import { StableLabel, StatusMessage } from '../../ui/base/StatusMessage'
import { DotMatrixLoader } from '../../ui/base/DotMatrixLoader'
import { Input } from '../../ui/base/Input'
import { Progress } from '../../ui/base/Progress'
import {
  SHEEN_PROGRESS_BAR_CLASS,
  SHEEN_PROGRESS_TRACK_CLASS,
  getSheenProgressBarStyle,
  getSheenProgressTrackStyle
} from '../../ui/base/sheen-progress'
import { Toolbar } from '../../ui/base/Toolbar'
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import { readBoxRect } from '../../ui/motion/continuity'
import { flyIcon } from '../../ui/motion/icon-flight'
import { prefersReducedMotion } from '../../shared/motion'
import { usePopupInboxOpen } from '../popup-inbox-state'
import { usePopupOpenTabsOpen } from '../popup-open-tabs-state'
import { usePopupReadLaterOpen } from '../popup-read-later-state'
import { usePopupSyncStatus } from '../popup-sync-state'
import { getSmartDisplayProgress, getSmartLoadingOrbState } from '../smart-loading-progress.js'
import { isSidePanelSurface } from '../../shared/extension-surfaces'
import type { PopupSmartClassifierViewModel, PopupSmartPageViewModel } from './PopupViewModels'

const pageRevealShellClass = 't-skel popup-t-skel popup-page-reveal relative min-h-12 w-full'
const pageLayerClass = 'absolute inset-0 min-h-12'
const pageSkeletonLayerClass = cx(
  pageLayerClass,
  't-skel-skeleton popup-page-skeleton pointer-events-none z-[1]'
)
const pageContentLayerClass = cx(
  pageLayerClass,
  't-skel-content popup-page-content z-[2]'
)
const pageCardClass =
  'popup-surface grid min-h-12 w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 overflow-hidden border-0 bg-ds-surface-1 px-2.5 py-1.5 shadow-none @max-[520px]/popup:grid-cols-[minmax(0,1fr)] @max-[520px]/popup:items-stretch @max-[520px]/popup:gap-2 @max-[520px]/popup:p-2.5'
const pageMainClass = 'grid min-w-0 grid-cols-[26px_minmax(0,1fr)] items-center gap-2.5'
const pageIconClass =
  'grid h-[26px] w-[26px] place-items-center overflow-hidden rounded-ds-sm border-0 bg-ds-surface-2 text-sm font-bold leading-none text-ds-text-primary'
const pageFaviconClass = 'block h-full w-full object-cover'
const pageCopyClass = 'popup-page-copy min-w-0'
const pageTitleClass = 'm-0 min-w-0 truncate text-[13px] font-semibold leading-tight text-ds-text-primary'
const pageStatusClass = 'mt-0.5 mb-0 min-w-0 truncate text-xs leading-4 text-ds-text-secondary'
const placeholderPageCardClass = 'text-ds-text-secondary'
const placeholderIconClass = 'border-ds-border bg-ds-surface-2 text-ds-text-secondary'
const placeholderTitleClass = 'text-ds-text-primary'
const placeholderStatusClass = 'text-ds-text-muted'

const currentPageActionsBaseClass =
  'flex h-7 w-36 items-center rounded-ds-sm justify-self-end @max-[520px]/popup:w-auto @max-[520px]/popup:min-w-0 @max-[520px]/popup:flex-1 @max-[520px]/popup:justify-self-stretch'
const currentPageActionsClass = cx(currentPageActionsBaseClass, 'bg-ds-text-primary text-ds-text-inverse')
const savedPageActionsClass = cx(currentPageActionsBaseClass, 'bg-ds-surface-3 text-ds-text-primary')
const placeholderPageActionsClass = cx(currentPageActionsBaseClass, 'pointer-events-none bg-ds-surface-2 text-ds-text-disabled')
const currentPageActionClass = [
  'inline-flex h-full min-w-0 flex-1 items-center justify-center gap-1.5 whitespace-nowrap bg-transparent px-2 text-xs font-semibold leading-none text-current outline-none',
  'first:rounded-l-ds-sm last:rounded-r-ds-sm',
  'transition-[background-color,color,opacity] duration-ds-fast ease-ds-standard',
  'hover:bg-[color-mix(in_srgb,currentColor_10%,transparent)] focus-visible:bg-[color-mix(in_srgb,currentColor_10%,transparent)]',
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:outline-offset-1',
  'disabled:cursor-default disabled:bg-transparent disabled:opacity-45'
].join(' ')
const currentPagePinnedActionClass = cx(currentPageActionClass, 'text-ds-success-text')
const sameDomainPillBaseClass = [
  'inline-flex h-[18px] shrink-0 cursor-pointer items-center gap-1 rounded-full border px-1.5 text-[11px] font-medium leading-none outline-none',
  'transition-[border-color,background-color,color,scale] duration-ds-fast ease-ds-standard',
  'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ds-focus active:scale-[var(--ds-press-scale)]'
].join(' ')
const sameDomainPillIdleClass = cx(
  sameDomainPillBaseClass,
  'border-ds-border bg-ds-surface-2 text-ds-text-secondary hover:border-ds-border-hover hover:bg-ds-hover hover:text-ds-text-primary'
)
const sameDomainPillActiveClass = cx(
  sameDomainPillBaseClass,
  'border-ds-border-hover bg-ds-selected text-ds-text-primary hover:bg-ds-active'
)
const readLaterButtonBaseClass = [
  'relative inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-ds-sm border outline-none',
  'transition-[border-color,background-color,color,scale,opacity] duration-ds-fast ease-ds-standard',
  'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ds-focus active:scale-[var(--ds-press-scale)] disabled:cursor-default disabled:opacity-45'
].join(' ')
const readLaterButtonIdleClass = cx(
  readLaterButtonBaseClass,
  'border-ds-border bg-ds-surface-2 text-ds-text-secondary hover:border-ds-border-hover hover:bg-ds-hover hover:text-ds-text-primary'
)
const readLaterButtonActiveClass = cx(
  readLaterButtonBaseClass,
  'border-ds-success bg-ds-success-soft text-ds-success-text hover:border-ds-success'
)
const placeholderPageActionClass = cx(currentPageActionClass, 'disabled:opacity-100')
const currentPageActionDividerClass = 'h-3.5 w-px flex-none bg-current opacity-20'
const currentPageActionIconClass = 'flex-none'

const skeletonSurfaceBaseClass =
  'popup-skeleton-pulse block bg-[var(--ds-skeleton-fill)]'
const skeletonBarBaseClass =
  cx(skeletonSurfaceBaseClass, 'rounded-full')
const skeletonDotClass =
  cx(skeletonSurfaceBaseClass, 'h-[26px] w-[26px] rounded-ds-sm')
const pageSkeletonCopyClass = 'grid min-w-0 gap-[6px]'
const pageSkeletonTitleClass = cx(skeletonBarBaseClass, 'h-[10px] w-[148px] max-w-[64%]')
const pageSkeletonStatusClass = cx(skeletonBarBaseClass, 'h-2 w-[104px] max-w-[48%] opacity-[0.72]')
const pageSkeletonActionsClass = cx(skeletonSurfaceBaseClass, 'h-7 w-36 flex-none rounded-ds-sm @max-[520px]/popup:w-full')
const pageSkeletonSyncActionClass = cx(skeletonSurfaceBaseClass, 'h-7 w-[88px] flex-none rounded-ds-sm @max-[520px]/popup:w-20')
const pageSkeletonReadLaterClass = cx(skeletonSurfaceBaseClass, 'h-7 w-7 flex-none rounded-ds-sm')
const PAGE_SYNC_HOLD_MAX_MS = 120

const panelCardClass =
  'w-full bg-transparent shadow-none'
const panelHeaderClass = 'flex items-center justify-between gap-3 px-px'
const panelHeaderTitleClass = 'm-0 text-xs font-[650] text-ds-text-secondary'
const panelHeaderWithMarginClass = cx(panelHeaderClass, 'mb-3.5')
const panelHeaderLargeMarginClass = panelHeaderClass
const exitButtonClass = [
  'inline-flex h-7 min-w-[42px] items-center justify-center rounded-ds-sm border border-ds-border bg-ds-surface-2 px-2 text-xs font-[650] text-ds-text-secondary outline-none',
  'transition-[border-color,background-color,color,scale] duration-ds-fast ease-ds-standard',
  'hover:border-ds-border-hover hover:bg-ds-hover hover:text-ds-text-primary',
  'focus-visible:border-ds-border-hover focus-visible:bg-ds-hover focus-visible:text-ds-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:outline-offset-1',
  'active:scale-[var(--ds-press-scale)]'
].join(' ')

const actionsClass = 'mt-3 grid grid-cols-[repeat(auto-fit,minmax(86px,1fr))] gap-2'
const actionButtonBaseClass = [
  'inline-flex min-h-[38px] w-full items-center justify-center gap-2 rounded-ds-sm border px-3 text-[13px] font-semibold leading-none outline-none',
  'transition-[border-color,background-color,color,scale,opacity] duration-ds-fast ease-ds-standard',
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:outline-offset-1',
  'active:scale-[var(--ds-press-scale)] disabled:cursor-default'
].join(' ')
const secondaryActionButtonClass = cx(
  actionButtonBaseClass,
  'border-ds-border bg-ds-surface-2 text-ds-text-primary hover:border-ds-border-hover hover:bg-ds-hover focus-visible:border-ds-border-hover focus-visible:bg-ds-hover'
)
const settingsActionButtonClass = cx(
  actionButtonBaseClass,
  'border-ds-border bg-ds-surface-2 text-ds-text-primary hover:border-ds-border-hover hover:bg-[var(--ds-secondary-hover)] focus-visible:border-ds-border-hover focus-visible:bg-[var(--ds-secondary-hover)]'
)
const primaryActionButtonClass = cx(
  actionButtonBaseClass,
  'border-transparent bg-ds-text-primary text-ds-text-inverse hover:bg-[var(--ds-accent-hover)] focus-visible:bg-[var(--ds-accent-hover)]'
)
const savedActionButtonClass = cx(
  actionButtonBaseClass,
  'border-ds-success bg-ds-success-soft text-ds-success-text disabled:opacity-100'
)

const manualButtonClass = [
  'mx-auto inline-flex w-fit items-center justify-center gap-2 rounded-ds-sm border border-transparent bg-transparent px-2 py-1.5 text-xs font-semibold text-ds-text-secondary outline-none',
  'transition-[color,background-color,scale] duration-ds-fast ease-ds-standard',
  'hover:bg-ds-hover hover:text-ds-text-primary',
  'focus-visible:bg-ds-hover focus-visible:text-ds-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:outline-offset-1',
  'active:scale-[var(--ds-press-scale)]'
].join(' ')
const manualButtonSlotClass = 'mt-auto flex justify-center pt-2'
const folderIconClass = 'h-3.5 w-3.5 flex-none text-ds-text-secondary'

const permissionCardClass = cx(panelCardClass, 'flex h-full min-h-0 flex-col overflow-hidden px-4 py-4')
const permissionBodyClass = 'mx-auto grid w-full max-w-[560px] gap-2.5 py-8'
const permissionCopyClass = 'm-0 text-xs leading-[1.55] text-ds-text-secondary'
const permissionErrorClass =
  'm-0 rounded-ds-sm border border-ds-danger/30 bg-ds-danger-soft/65 px-3 py-2 text-xs leading-[1.55] text-ds-danger-text'
const permissionOriginsClass = 'flex flex-wrap gap-1.5'
const permissionOriginClass =
  'max-w-full overflow-hidden truncate whitespace-nowrap rounded-ds-sm border border-ds-border bg-ds-surface-2 px-2 py-1.5 text-xs leading-tight text-ds-text-primary'

const buttonLoadingLabelClass = 'inline-flex min-w-0 items-center justify-center gap-2'
const buttonDotLoaderClass = 'h-3.5 w-3.5'
const loadingCardClass = cx(panelCardClass, 'flex h-full min-h-0 flex-col overflow-hidden px-4 py-4')
const loadingStageClass = 'flex min-h-0 flex-1 items-center justify-center pb-8'
const loadingBodyClass = 'grid w-full max-w-[590px] grid-cols-[64px_minmax(0,1fr)] items-center gap-4 @max-[430px]/popup:grid-cols-[minmax(0,1fr)] @max-[430px]/popup:justify-items-center @max-[430px]/popup:text-center'
const loadingContentClass = 'min-w-0 w-full'
const loadingCopyClass =
  'mb-2.5 mt-0 flex items-center justify-between gap-3 text-[13px] font-[650] text-ds-text-primary'
const loadingStepClass = 'min-w-[4ch] text-right text-xs font-medium tabular-nums text-ds-text-secondary'

const resultCardClass = cx(panelCardClass, 'flex h-full min-h-0 flex-col overflow-hidden px-4 py-4')
const titleRowClass = 'mb-3.5 grid grid-cols-[minmax(0,1fr)] gap-2'
const titleInputClass = [
  'min-h-9 w-full rounded-ds-sm border border-ds-border bg-ds-surface-2 px-3 text-[13px] font-[650] leading-tight text-ds-text-primary outline-none',
  'transition-[border-color,background-color] duration-ds-fast ease-ds-standard',
  'placeholder:text-ds-text-muted hover:border-ds-border-hover focus:border-ds-focus focus:bg-ds-hover'
].join(' ')
const recommendationsClass =
  'ds-scrollbar flex min-h-0 flex-col gap-2 overflow-y-auto pr-0.5 [scrollbar-gutter:stable]'
const folderOptionBaseClass = [
  'popup-smart-folder-option grid min-h-[50px] w-full shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2.5 rounded-ds-sm border px-3 py-2.5 text-left outline-none',
  'transition-[border-color,background-color,color,scale] duration-ds-fast ease-ds-standard',
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:outline-offset-1'
].join(' ')
const folderOptionDefaultClass =
  'border-ds-border bg-ds-surface-2 hover:border-ds-border-hover hover:bg-ds-hover focus-visible:border-ds-border-hover focus-visible:bg-ds-hover'
const folderOptionSelectedClass =
  'border-ds-border-hover bg-ds-selected text-ds-text-primary hover:bg-ds-selected focus-visible:bg-ds-selected'
const folderMainClass = 'grid min-w-0 gap-1'
const folderHeadClass = 'flex min-w-0 items-center gap-2'
const folderNameClass = 'min-w-0 truncate text-[13px] font-bold leading-tight text-ds-text-primary'
const folderPathClass = 'ml-[22px] min-w-0 break-keep [overflow-wrap:anywhere] text-xs leading-snug text-ds-text-secondary'
const folderMetaClass =
  'flex items-center gap-2 whitespace-nowrap text-xs font-[650] text-ds-text-secondary'
const checkIconClass = 'popup-smart-choice-check h-3.5 w-3.5 text-ds-text-primary'
const newBadgeClass =
  'inline-flex min-h-[18px] items-center rounded-full border border-ds-border bg-ds-surface-2 px-1.5 text-xs font-extrabold text-ds-text-secondary'
const compactStateClass =
  'grid min-h-[90px] place-items-center px-4 py-3 text-center text-xs leading-[1.55] text-ds-text-muted'

export interface PopupSmartClassifierActionHandlers {
  onAction?: (action: string, returnFocusElement?: HTMLElement | null) => void
  onCurrentPageAction?: (action: string, returnFocusElement?: HTMLElement | null) => void
  onRecommendationSelect?: (recommendationId: string) => void
  onTitleChange?: (title: string) => void
}

export function PopupSmartClassifier({
  handlers,
  state,
  pageStatusAccessory,
  pageActionAccessory
}: {
  handlers?: PopupSmartClassifierActionHandlers
  state: PopupSmartClassifierViewModel
  pageStatusAccessory?: ReactNode
  pageActionAccessory?: ReactNode
}) {
  if (state.status === 'hidden') {
    return null
  }

  if (state.status === 'page-loading') {
    return <PopupSmartPageRevealCard handlers={handlers} page={state.page} loading accessory={pageStatusAccessory} actionAccessory={pageActionAccessory} />
  }

  if (state.status === 'loading') {
    return <PopupSmartLoading handlers={handlers} state={state} />
  }

  if (state.status === 'results') {
    return <PopupSmartResult handlers={handlers} state={state} />
  }

  if (state.status === 'error') {
    return (
      <article className={permissionCardClass}>
        <div className={panelHeaderWithMarginClass}>
          <p className={panelHeaderTitleClass}>智能分类</p>
          <PopupSmartExitButton handlers={handlers} />
        </div>
        <div className={loadingStageClass}>
          <ErrorState
            size="compact"
            title="智能分类失败"
            detail={state.error || '请检查 AI 配置或稍后重试。'}
          />
        </div>
        <Toolbar className={actionsClass} unstyled>
          <Button
            className={secondaryActionButtonClass}
            type="button"
            data-smart-action="manual-folder"
            onClick={(event) => handlers?.onAction?.('manual-folder', event.currentTarget)}
            unstyled
          >
            手动选择
          </Button>
          <Button
            className={settingsActionButtonClass}
            type="button"
            data-smart-action="open-ai-settings"
            onClick={() => handlers?.onAction?.('open-ai-settings')}
            unstyled
          >
            AI 设置
          </Button>
          <Button
            className={primaryActionButtonClass}
            type="button"
            data-smart-action="classify"
            onClick={() => handlers?.onAction?.('classify')}
            unstyled
          >
            重试
          </Button>
        </Toolbar>
      </article>
    )
  }

  if (state.status === 'permission') {
    return <PopupSmartPermission handlers={handlers} state={state} />
  }

  return <PopupSmartPageRevealCard handlers={handlers} page={state.page} loading={false} accessory={pageStatusAccessory} actionAccessory={pageActionAccessory} />
}

function PopupSmartPageRevealCard({
  handlers,
  loading,
  page,
  accessory,
  actionAccessory
}: {
  handlers?: PopupSmartClassifierActionHandlers
  loading: boolean
  page: PopupSmartPageViewModel | null
  accessory?: ReactNode
  actionAccessory?: ReactNode
}) {
  const syncState = usePopupSyncStatus()
  const waitForSync = Boolean(actionAccessory) && !syncState.settled
  const [syncHoldExpired, setSyncHoldExpired] = useState(!waitForSync)

  useEffect(() => {
    if (!waitForSync) {
      setSyncHoldExpired(true)
      return
    }
    const timer = window.setTimeout(() => {
      setSyncHoldExpired(true)
    }, PAGE_SYNC_HOLD_MAX_MS)
    return () => window.clearTimeout(timer)
  }, [waitForSync])

  const effectiveLoading = loading || (waitForSync && !syncHoldExpired)
  const [revealed, setRevealed] = useState(!effectiveLoading)

  useLayoutEffect(() => {
    if (effectiveLoading) {
      setRevealed(false)
      return
    }
    if (prefersReducedMotion() || document.documentElement.dataset.motionInput === 'keyboard') {
      setRevealed(true)
    }
  }, [effectiveLoading])

  useEffect(() => {
    if (effectiveLoading || revealed) {
      return
    }
    let firstFrame = 0
    let secondFrame = 0
    firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => {
        setRevealed(true)
      })
    })
    return () => {
      window.cancelAnimationFrame(firstFrame)
      window.cancelAnimationFrame(secondFrame)
    }
  }, [effectiveLoading, revealed])

  const showRevealed = !effectiveLoading && revealed
  const showSyncSkeleton = Boolean(actionAccessory && (syncState.error || syncState.status?.count))

  return (
    <div
      className={cx(pageRevealShellClass, showRevealed ? 'is-revealed' : '')}
      data-state={effectiveLoading ? 'loading' : 'ready'}
      aria-busy={effectiveLoading ? 'true' : 'false'}
      role={effectiveLoading ? 'status' : undefined}
    >
      <div className={cx(pageCardClass, pageSkeletonLayerClass)} aria-hidden="true">
        <PopupSmartPageSkeletonContent showSyncSlot={showSyncSkeleton} />
      </div>
      <article className={cx(getPopupSmartPageCardClassName(page), pageContentLayerClass, effectiveLoading ? 'pointer-events-none' : '')}>
        <PopupSmartPageCardContent handlers={handlers} page={page} accessory={accessory} actionAccessory={actionAccessory} />
      </article>
    </div>
  )
}

function getPopupSmartPageCardClassName(page: PopupSmartPageViewModel | null) {
  return cx(pageCardClass, page ? '' : placeholderPageCardClass)
}

function PopupSmartPageCardContent({
  handlers,
  page,
  accessory,
  actionAccessory
}: {
  handlers?: PopupSmartClassifierActionHandlers
  page: PopupSmartPageViewModel | null
  accessory?: ReactNode
  actionAccessory?: ReactNode
}) {
  if (!page) {
    return <PopupSmartPagePlaceholderContent accessory={accessory} actionAccessory={actionAccessory} />
  }

  return (
    <>
      <div className={pageMainClass}>
        <span className={pageIconClass} aria-hidden="true" data-current-page-icon="">
          {page.favicon ? <img className={pageFaviconClass} src={page.favicon} alt="" width={26} height={26} /> : page.fallbackIcon}
        </span>
        <div className={pageCopyClass}>
          <p className={pageTitleClass} title={page.title}>{page.title}</p>
          <div className={cx(pageStatusClass, 'flex items-center gap-1.5')}>
            <span className="min-w-0 truncate" title={page.statusTitle}>{page.status}</span>
            {page.sameDomain && (page.sameDomainCount ?? 0) > 0 ? (
              <button
                type="button"
                data-current-page-action="filter-site"
                aria-pressed={Boolean(page.sameDomainActive)}
                aria-label={page.sameDomainActive ? `取消筛选同站书签（${page.sameDomain}）` : `筛选 ${page.sameDomainCount} 条同站书签（${page.sameDomain}）`}
                title={page.sameDomainActive ? `取消同站筛选：site:${page.sameDomain} (Alt+S)` : `筛选同站书签：site:${page.sameDomain} (Alt+S)`}
                onClick={(event) => handlers?.onCurrentPageAction?.('filter-site', event.currentTarget)}
                className={page.sameDomainActive ? sameDomainPillActiveClass : sameDomainPillIdleClass}
              >
                <Icon name="Globe" size={11} aria-hidden="true" className="shrink-0" />
                <span className="tabular-nums">同站 {page.sameDomainCount}</span>
              </button>
            ) : null}
            {accessory}
          </div>
        </div>
      </div>
      <div className="popup-page-actions @max-[520px]/popup:w-full">
      {page.bookmarked ? (
        <Toolbar className={savedPageActionsClass} aria-label="当前页快捷操作" unstyled>
          <Button
            className={currentPageActionClass}
            type="button"
            data-current-page-action="edit"
            onClick={(event) => handlers?.onCurrentPageAction?.('edit', event.currentTarget)}
            unstyled
          >
            <Icon name="Pencil" size={14} className={currentPageActionIconClass} aria-hidden="true" />
            编辑
          </Button>
          <span className={currentPageActionDividerClass} aria-hidden="true"></span>
          <Button
            className={page.pinned ? currentPagePinnedActionClass : currentPageActionClass}
            type="button"
            data-current-page-action="pin-newtab"
            aria-pressed={page.pinned}
            aria-label={page.pinned ? '取消当前页的固定入口' : '将当前页固定到新标签页'}
            disabled={page.pinPending}
            onClick={() => handlers?.onCurrentPageAction?.('pin-newtab')}
            unstyled
          >
            <Icon name="Pin" size={14} className={currentPageActionIconClass} aria-hidden="true" />
            <StableLabel text={page.pinLabel} reserve={['已固定', '固定']} />
          </Button>
        </Toolbar>
      ) : (
        <Toolbar className={currentPageActionsClass} aria-label="当前页快捷操作" unstyled>
          <Button
            className={currentPageActionClass}
            type="button"
            data-current-page-action="save"
            onClick={(event) => handlers?.onCurrentPageAction?.('save', event.currentTarget)}
            unstyled
          >
            <Icon name="BookmarkPlus" size={14} className={currentPageActionIconClass} aria-hidden="true" />
            保存
          </Button>
          <span className={currentPageActionDividerClass} aria-hidden="true"></span>
          <Button
            className={currentPageActionClass}
            type="button"
            data-smart-action="classify"
            aria-label={page.canClassify ? '智能分类' : '智能分类（当前页面受隐私保护）'}
            disabled={!page.canClassify}
            title={page.canClassify ? undefined : page.classificationStatusTitle}
            onClick={() => handlers?.onAction?.('classify')}
            unstyled
          >
            <Icon name="Sparkles" size={14} className={currentPageActionIconClass} aria-hidden="true" />
            智能
          </Button>
        </Toolbar>
      )}
      {page.canReadLater ? (
        <PopupCurrentPageReadLaterButton
          queued={Boolean(page.readLaterQueued)}
          pending={Boolean(page.readLaterPending)}
          onClick={(target) => handlers?.onCurrentPageAction?.('toggle-read-later', target)}
        />
      ) : null}
      {actionAccessory}
      </div>
    </>
  )
}

function PopupCurrentPageReadLaterButton({
  queued,
  pending,
  onClick
}: {
  queued: boolean
  pending: boolean
  onClick: (target: HTMLElement) => void
}) {
  const openTabsOpen = usePopupOpenTabsOpen()
  const readLaterOpen = usePopupReadLaterOpen()
  const inboxOpen = usePopupInboxOpen()
  const altHintDisabled = pending || openTabsOpen || readLaterOpen || inboxOpen
  const requested = useRef<boolean | null>(null)
  useLayoutEffect(() => {
    if (pending || requested.current === null) return
    const confirmed = queued === requested.current
    requested.current = null
    if (!confirmed) return
    const icon = document.querySelector<HTMLElement>('[data-current-page-icon]')
    const clock = document.querySelector('#popup-read-later-toggle svg')
    const pageRect = readBoxRect(icon)
    const clockRect = readBoxRect(clock)
    if (!icon || !clock || !pageRect || !clockRect) return
    const flight = flyIcon(icon, queued ? pageRect : clockRect, queued ? clockRect : pageRect, {
      duration: 350,
      tilt: queued ? -8 : 8,
      onLand: () => (queued ? clock : icon).animate(
        [{ translate: '0 0' }, { translate: '0 1px', offset: .35 }, { translate: '0 0' }],
        { duration: 160, easing: 'ease-out' }
      )
    })
    return () => flight?.cancel()
  }, [pending, queued])

  return (
    <Button
      type="button"
      data-current-page-action="toggle-read-later"
      aria-pressed={queued}
      aria-label={queued ? '从稍后阅读清单移除当前页' : '将当前页加入稍后阅读清单'}
      title={queued ? '已在稍后阅读，点击移除 (Alt+L)' : '加入稍后阅读 (Alt+L)'}
      disabled={pending}
      onClick={(event) => {
        requested.current = !queued
        onClick(event.currentTarget)
      }}
      className={queued ? readLaterButtonActiveClass : readLaterButtonIdleClass}
      unstyled
    >
      <span className="t-icon-swap h-4 w-4 shrink-0" aria-hidden="true">
        <span className="t-icon" data-visible={!queued}>
          <Icon name="Clock" size={14} aria-hidden="true" />
        </span>
        <span className="t-icon" data-visible={queued}>
          <Icon name="Check" size={14} aria-hidden="true" />
        </span>
      </span>
      <span
        className="alt-shortcut-badge"
        data-alt-hint-key="L"
        data-alt-hint-disabled={altHintDisabled ? 'true' : undefined}
        aria-hidden="true"
      >
        L
      </span>
    </Button>
  )
}

function PopupSmartPageSkeletonContent({ showSyncSlot = false }: { showSyncSlot?: boolean }) {
  return (
    <>
      <div className={pageMainClass}>
        <span className={skeletonDotClass} data-origin="center" aria-hidden="true"></span>
        <span className={pageSkeletonCopyClass} aria-hidden="true">
          <span className={pageSkeletonTitleClass}></span>
          <span className={pageSkeletonStatusClass}></span>
        </span>
      </div>
      <div className="popup-page-actions" aria-hidden="true">
        <span className={pageSkeletonActionsClass} data-origin="right"></span>
        <span className={pageSkeletonReadLaterClass} data-origin="right"></span>
        {showSyncSlot ? <span className={pageSkeletonSyncActionClass} data-origin="right"></span> : null}
      </div>
    </>
  )
}

function PopupSmartPagePlaceholderContent({ accessory, actionAccessory }: { accessory?: ReactNode; actionAccessory?: ReactNode }) {
  const hint = isSidePanelSurface() ? '点击工具栏图标，启用当前页操作' : '打开网页后可快速保存或智能分类'
  const hintTitle = isSidePanelSurface() ? '切换普通网页后，点击浏览器工具栏中的 Curator 图标，启用该网页的保存与分类操作。' : hint
  return (
    <>
      <div className={pageMainClass}>
        <span className={cx(pageIconClass, placeholderIconClass)} aria-hidden="true">
          <Icon name="PanelRight" size={15} />
        </span>
        <div className={pageCopyClass}>
          <p className={cx(pageTitleClass, placeholderTitleClass)}>当前标签页</p>
          <div className={cx(pageStatusClass, placeholderStatusClass, 'flex items-center gap-2')}>
            <span className="truncate" title={hintTitle}>{hint}</span>
            {accessory}
          </div>
        </div>
      </div>
      <div className="popup-page-actions">
      <Toolbar className={placeholderPageActionsClass} aria-label="当前页快捷操作" unstyled>
        <Button className={placeholderPageActionClass} type="button" disabled unstyled>
          <Icon name="BookmarkPlus" size={14} className={currentPageActionIconClass} aria-hidden="true" />
          保存
        </Button>
        <span className={currentPageActionDividerClass} aria-hidden="true"></span>
        <Button className={placeholderPageActionClass} type="button" disabled unstyled>
          <Icon name="Sparkles" size={14} className={currentPageActionIconClass} aria-hidden="true" />
          智能
        </Button>
      </Toolbar>
      <Button className={readLaterButtonIdleClass} type="button" aria-label="加入稍后阅读" disabled unstyled>
        <Icon name="Clock" size={14} aria-hidden="true" />
      </Button>
      {actionAccessory}
      </div>
    </>
  )
}

function PopupSmartExitButton({ handlers }: { handlers?: PopupSmartClassifierActionHandlers }) {
  return (
    <Button
      className={exitButtonClass}
      type="button"
      data-smart-action="exit"
      aria-label="退出智能分类"
      onClick={() => handlers?.onAction?.('exit')}
      unstyled
    >
      退出
    </Button>
  )
}

function PopupSmartManualButton({ handlers }: { handlers?: PopupSmartClassifierActionHandlers }) {
  return (
    <Button
      className={manualButtonClass}
      type="button"
      data-smart-action="manual-folder"
      onClick={(event) => handlers?.onAction?.('manual-folder', event.currentTarget)}
      unstyled
    >
      <Icon name="Folder" className={folderIconClass} aria-hidden="true" />
      <span>手动选择文件夹</span>
    </Button>
  )
}

function PopupSmartPermission({
  handlers,
  state
}: {
  handlers?: PopupSmartClassifierActionHandlers
  state: PopupSmartClassifierViewModel
}) {
  return (
    <article className={permissionCardClass}>
      <div className={panelHeaderWithMarginClass}>
        <p className={panelHeaderTitleClass}>需要授权 AI 服务</p>
        <PopupSmartExitButton handlers={handlers} />
      </div>
      <div className={permissionBodyClass}>
        <p className={permissionCopyClass}>
          智能分类需要访问你配置的 AI 服务地址。当前网页不会申请额外权限，正文读取失败时会用标题和 URL 继续推荐。
        </p>
        {state.permissionOrigins.length ? (
          <div className={permissionOriginsClass}>
            {state.permissionOrigins.map((origin) => <span className={permissionOriginClass} key={origin}>{origin}</span>)}
          </div>
        ) : null}
        <StatusMessage
          className={permissionErrorClass}
          lines={2}
          tone={state.error ? 'error' : 'neutral'}
        >
          {state.error}
        </StatusMessage>
      </div>
      <Toolbar className={actionsClass} unstyled>
        <Button
          className={secondaryActionButtonClass}
          type="button"
          data-smart-action="manual-folder"
          onClick={(event) => handlers?.onAction?.('manual-folder', event.currentTarget)}
          unstyled
        >
          手动选择
        </Button>
        <Button
          className={settingsActionButtonClass}
          type="button"
          data-smart-action="open-ai-settings"
          onClick={() => handlers?.onAction?.('open-ai-settings')}
          unstyled
        >
          AI 设置
        </Button>
        <Button
          className={primaryActionButtonClass}
          type="button"
          data-smart-action="grant-permission"
          onClick={() => handlers?.onAction?.('grant-permission')}
          unstyled
        >
          授权并继续
        </Button>
      </Toolbar>
    </article>
  )
}

function PopupButtonLoadingLabel({ label }: { label: string }) {
  return (
    <span className={buttonLoadingLabelClass}>
      <DotMatrixLoader variant="bar" className={buttonDotLoaderClass} />
      <span className="t-shimmer" data-text={label}>{label}</span>
    </span>
  )
}

function PopupSmartLoading({
  handlers,
  state
}: {
  handlers?: PopupSmartClassifierActionHandlers
  state: PopupSmartClassifierViewModel
}) {
  const loadingProgress = getSmartDisplayProgress(state.loadingProgress, state.loadingStep)
  const loadingPercent = Math.round(loadingProgress)
  return (
    <article className={loadingCardClass}>
      <div className={panelHeaderLargeMarginClass}>
        <p className={panelHeaderTitleClass}>智能分类</p>
        <PopupSmartExitButton handlers={handlers} />
      </div>
      <div className={loadingStageClass}>
        <div className={loadingBodyClass}>
          <div className="popup-smart-orb">
            <AiThinkingOrb state={getSmartLoadingOrbState(state.loadingStep)} size={64} className="opacity-90" />
          </div>
          <div className={loadingContentClass}>
            <p className={loadingCopyClass}>
              <span>{state.loadingLabel}</span>
              <small className={loadingStepClass} aria-hidden="true">
                <span className="tabular-nums">{loadingPercent}%</span>
              </small>
            </p>
            <Progress
              className={SHEEN_PROGRESS_TRACK_CLASS}
              indicatorClassName={SHEEN_PROGRESS_BAR_CLASS}
              indicatorProps={{ 'data-smart-progress-target': loadingProgress } as Record<string, string | number>}
              indicatorStyle={getSheenProgressBarStyle(loadingProgress)}
              label="智能分类进度"
              value={loadingProgress}
              style={getSheenProgressTrackStyle(loadingProgress)}
              aria-valuetext={`${state.loadingLabel} 第 ${state.loadingStep}/${state.loadingStepCount} 阶段，已完成 ${loadingPercent}%`}
              unstyled
            />
            {state.page?.title && (
              <p className="mt-2.5 mb-0 truncate text-left text-xs text-ds-text-muted" title={state.page.title}>
                {state.page.title}
              </p>
            )}
          </div>
        </div>
      </div>
    </article>
  )
}

function PopupSmartResult({
  handlers,
  state
}: {
  handlers?: PopupSmartClassifierActionHandlers
  state: PopupSmartClassifierViewModel
}) {
  const selected = state.recommendations.find(item => item.selected)
  const canSave = Boolean(selected && !state.saving && !state.saved)
  const needsSelection = !selected && !state.saving && !state.saved
  const saveLabel = needsSelection ? '先选文件夹' : selected?.isNew ? '新建并保存' : '确认保存'
  const saveButtonPhase = state.saving ? 'saving' : state.saved ? 'saved' : saveLabel
  const [savePhaseSwap, setSavePhaseSwap] = useState(() => ({ phase: saveButtonPhase, gen: 0 }))
  if (savePhaseSwap.phase !== saveButtonPhase) {
    setSavePhaseSwap({ phase: saveButtonPhase, gen: savePhaseSwap.gen + 1 })
  }

  return (
    <article className={resultCardClass}>
      <div className={panelHeaderWithMarginClass}>
        <p className={panelHeaderTitleClass}>推荐文件夹</p>
        <PopupSmartExitButton handlers={handlers} />
      </div>
      <div className={titleRowClass}>
        <Input
          id="smart-title-input"
          className={titleInputClass}
          type="text"
          spellCheck={false}
          maxLength={180}
          defaultValue={state.suggestedTitle}
          aria-label="推荐书签标题"
          onValueChange={(value) => handlers?.onTitleChange?.(value)}
          unstyled
        />
      </div>
      <div ref={scrollAreaRef} className={recommendationsClass} role="group" aria-label="选择保存位置">
        {state.recommendations.length ? (
          state.recommendations.map((recommendation) => (
            <Button
              className={cx(folderOptionBaseClass, recommendation.selected ? folderOptionSelectedClass : folderOptionDefaultClass)}
              type="button"
              data-smart-recommendation={recommendation.id}
              aria-label={[recommendation.isNew ? '新建' : '', recommendation.path || recommendation.title, (recommendation.scoreLabel || '匹配度') + ' ' + recommendation.confidence + '%'].filter(Boolean).join('，')}
              aria-pressed={recommendation.selected}
              aria-description={recommendation.reason || undefined}
              title={recommendation.reason || undefined}
              onClick={() => handlers?.onRecommendationSelect?.(recommendation.id)}
              key={recommendation.id}
              unstyled
            >
              <span className={folderMainClass}>
                <span className={folderHeadClass}>
                  <Icon name="Folder" className={folderIconClass} aria-hidden="true" />
                  <span className={folderNameClass} title={recommendation.title}>{recommendation.title}</span>
                </span>
                {recommendation.path !== recommendation.title && <span className={folderPathClass} title={recommendation.path}>{recommendation.path}</span>}
              </span>
              <span className={folderMetaClass}>
                {recommendation.isNew && <span className={newBadgeClass}>新建</span>}
                <Icon
                  name="Check"
                  className={cx(checkIconClass, 'transition-opacity duration-ds-fast ease-ds-standard', !recommendation.selected && 'opacity-0')}
                  aria-hidden="true"
                />
                <span className="popup-smart-confidence" title={recommendation.scoreLabel}>
                  {recommendation.confidence}%
                  <span aria-hidden="true" style={{ transform: `scaleX(${recommendation.confidence / 100})` }} />
                </span>
              </span>
            </Button>
          ))
        ) : (
          <div className={compactStateClass}>暂无推荐</div>
        )}
      </div>
      {state.recommendations.some(item => item.reason) && (
        <div className="popup-smart-reason">
          {selected?.reason && (
            <p className="m-0 line-clamp-2" key={selected.id} title={selected.reason}>
              {selected.reason}
            </p>
          )}
        </div>
      )}
      <div className={manualButtonSlotClass}>
        <PopupSmartManualButton handlers={handlers} />
      </div>
      <Toolbar className={actionsClass} unstyled>
        <Button
          className={secondaryActionButtonClass}
          type="button"
          data-smart-action="reset"
          onClick={() => handlers?.onAction?.('reset')}
          unstyled
        >
          取消
        </Button>
        <Button
          className={cx(
            state.saved ? savedActionButtonClass : primaryActionButtonClass,
            needsSelection && 'disabled:opacity-45'
          )}
          type="button"
          data-smart-action="save"
          disabled={!canSave}
          onClick={() => handlers?.onAction?.('save')}
          unstyled
        >
          <span className="inline-grid items-center justify-items-center">
            <span className="col-start-1 row-start-1 invisible pointer-events-none" aria-hidden="true">
              <PopupButtonLoadingLabel label="保存中…" />
            </span>
            <span className="col-start-1 row-start-1 invisible pointer-events-none" aria-hidden="true">
              <span className="popup-save-action-label">
                <Icon name="Check" size={14} className="popup-saved-check" trigger="none" aria-hidden="true" />
                <span>已保存</span>
              </span>
            </span>
            <span className="col-start-1 row-start-1 invisible pointer-events-none" aria-hidden="true">
              <span className="popup-save-action-label">
                <span>确认保存</span>
              </span>
            </span>
            <span
              key={savePhaseSwap.gen}
              className="curator-status-message-content col-start-1 row-start-1 inline-flex items-center justify-center"
              data-swap={savePhaseSwap.gen > 0 ? 'true' : undefined}
            >
              {state.saving ? (
                <PopupButtonLoadingLabel label="保存中…" />
              ) : (
                <span className="popup-save-action-label">
                  {state.saved ? (
                    <Icon name="Check" size={14} className="popup-saved-check" aria-hidden="true" />
                  ) : null}
                  {/* motion-contract:allow-raw-status: animated by parent savePhaseSwap + constrained by popup-critical-shell.test.ts */}
                  <span>{state.saved ? '已保存' : saveLabel}</span>
                </span>
              )}
            </span>
          </span>
        </Button>
      </Toolbar>
    </article>
  )
}
