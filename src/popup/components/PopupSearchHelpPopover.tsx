import { useEffect, useState } from 'react'
import { Icon } from '../../ui/icons/Icon'
import { Button } from '../../ui/base/Button'
import { Popover } from '../../ui/base/Popover'
import {
  dispatchPopupChromeAction,
  usePopupChromeView,
  usePopupOpenTabsPermissionGranted
} from '../popup-controller-store'
import { parseSearchQuery, type SearchHasFilter } from '../../shared/search-query'
import { toggleSearchHasFilterInQuery } from '../../shared/search-status-sets'

const searchHelpPopoverClass =
  'ds-scrollbar max-h-[var(--available-height,460px)] w-[min(320px,var(--available-width,calc(100cqw_-_20px)))] max-w-[min(320px,var(--available-width,calc(100cqw_-_20px)))] gap-2.5 overflow-y-auto overscroll-contain rounded-ds-md border border-ds-border bg-ds-surface-2 p-3.5 text-xs leading-snug text-ds-text-secondary shadow-ds-popover focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:outline-offset-2'
const searchHelpTitleClass = 'text-[13px] font-semibold tracking-[-0.01em] text-ds-text-primary'
const statusSectionClass = 'grid gap-1.5 border-t border-ds-border-subtle pt-2.5'
const statusSectionHeadingClass = 'text-xs font-medium text-ds-text-muted'
const statusPillsListClass = 'flex flex-wrap gap-1.5'
const statusPillBaseClass = [
  'inline-flex min-h-6 max-w-full cursor-pointer items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium outline-none',
  'transition-colors duration-ds-fast ease-ds-standard',
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:outline-offset-1'
].join(' ')
const statusPillIdleClass =
  'border-ds-border bg-ds-surface-1 text-ds-text-primary hover:border-ds-border-hover hover:bg-ds-hover'
const statusPillActiveClass =
  'border-ds-accent bg-ds-accent-soft text-ds-accent-text'
const statusDangerPillIdleClass =
  'border-ds-danger/40 bg-ds-danger-soft text-ds-danger-text hover:border-ds-danger hover:bg-ds-danger-soft'
const statusDangerPillActiveClass =
  'border-ds-danger bg-ds-danger-soft text-ds-danger-text ring-1 ring-ds-danger/50'

const HEALTH_STATUS_PILLS: ReadonlyArray<{
  filter: SearchHasFilter
  label: string
  query: string
  danger?: boolean
}> = [
  { filter: 'snapshot', label: '有快照', query: 'has:snapshot' },
  { filter: 'highlights', label: '有摘录', query: 'has:highlights' },
  { filter: 'reminder', label: '有提醒', query: 'has:reminder' },
  { filter: 'read-later', label: '稍后阅读', query: 'has:read-later' },
  { filter: 'duplicate', label: '重复项', query: 'is:duplicate' },
  { filter: 'broken', label: '失效链接', query: 'is:broken', danger: true }
]
const searchHelpListClass = 'm-0 grid list-none gap-2 p-0'
const searchHelpItemClass = 'grid grid-cols-[46px_minmax(0,1fr)] items-center gap-2.5'
const searchHelpTagClass = 'text-right text-xs font-medium text-ds-text-muted'
const searchHelpExampleClass = 'flex min-w-0 flex-wrap items-center gap-1.5 text-ds-text-primary'
const searchHelpCodeClass =
  'rounded-ds-xs border border-ds-border-subtle bg-ds-page px-1.5 py-0.5 font-mono text-xs text-ds-text-primary'
const searchHelpHintClass = 'border-t border-ds-border-subtle pt-2 text-xs leading-normal text-ds-text-muted'
const openTabsPermissionRowClass = 'flex items-center justify-between gap-2 border-t border-ds-border-subtle pt-2'
const openTabsPermissionButtonClass = 'h-7 w-full justify-center gap-1.5 px-2.5 text-xs'
const searchHelpToggleClass = 'w-8 min-w-8 !p-0'

export function PopupSearchHelpPopover({
  onMounted,
  onOpenChange,
  open
}: {
  onMounted?: () => void
  onOpenChange: (open: boolean) => void
  open: boolean
}) {
  const [hasOpened, setHasOpened] = useState(open)
  const keepMounted = hasOpened || open

  useEffect(() => {
    onMounted?.()
  }, [onMounted])

  useEffect(() => {
    if (open) {
      setHasOpened(true)
    }
  }, [open])

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen && !hasOpened) {
      setHasOpened(true)
    }
    onOpenChange(nextOpen)
  }

  return (
    <Popover
      id="search-help-popover"
      className={searchHelpPopoverClass}
      title={<span className={searchHelpTitleClass}>高级搜索语法</span>}
      open={open}
      onOpenChange={handleOpenChange}
      keepMounted={keepMounted}
      positionMethod="fixed"
      triggerId="search-help-toggle"
      align="end"
      side="bottom"
      sideOffset={8}
      collisionPadding={10}
      collisionAvoidance={{ side: 'shift', align: 'shift', fallbackAxisSide: 'none' }}
      trigger={
        <Button
          id="search-help-toggle"
          className={searchHelpToggleClass}
          size="sm"
          variant="ghost"
          type="button"
          aria-label="查看高级搜索语法"
          title="查看高级搜索语法（tag / has / after / OR）"
          aria-controls="search-help-popover"
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              handleOpenChange(true)
            }
          }}
        >
          <Icon name="CircleHelp" size={16} aria-hidden="true" />
        </Button>
      }
    >
      {keepMounted ? (
        <PopupSearchHelpContent onClose={() => handleOpenChange(false)} />
      ) : null}
    </Popover>
  )
}

function PopupSearchHelpContent({ onClose }: { onClose: () => void }) {
  const { search } = usePopupChromeView()
  const openTabsPermissionGranted = usePopupOpenTabsPermissionGranted()
  const activeHasFilters = parseSearchQuery(search.query).hasFilters

  const handleToggleStatusFilter = (filter: SearchHasFilter, canonicalToken: string) => {
    const nextQuery = toggleSearchHasFilterInQuery(search.query, filter, canonicalToken)
    dispatchPopupChromeAction('apply-search-query', nextQuery)
    onClose()
  }

  return (
    <>
      <ul className={searchHelpListClass}>
        <li className={searchHelpItemClass}>
          <span className={searchHelpTagClass}>标签</span>
          <span className={searchHelpExampleClass}><code className={searchHelpCodeClass}>tag:前端</code></span>
        </li>
        <li className={searchHelpItemClass}>
          <span className={searchHelpTagClass}>属性</span>
          <span className={searchHelpExampleClass}>
            <code className={searchHelpCodeClass}>has:notes</code>
            <code className={searchHelpCodeClass}>has:snapshot</code>
            <code className={searchHelpCodeClass}>is:broken</code>
          </span>
        </li>
        <li className={searchHelpItemClass}>
          <span className={searchHelpTagClass}>时间</span>
          <span className={searchHelpExampleClass}>
            <code className={searchHelpCodeClass}>after:7d</code>
            <code className={searchHelpCodeClass}>最近2周</code>
          </span>
        </li>
        <li className={searchHelpItemClass}>
          <span className={searchHelpTagClass}>排序</span>
          <span className={searchHelpExampleClass}>
            <code className={searchHelpCodeClass}>sort:frequent</code>
            <code className={searchHelpCodeClass}>sort:recent</code>
          </span>
        </li>
        <li className={searchHelpItemClass}>
          <span className={searchHelpTagClass}>或条件</span>
          <span className={searchHelpExampleClass}><code className={searchHelpCodeClass}>docs OR 文档</code></span>
        </li>
        <li className={searchHelpItemClass}>
          <span className={searchHelpTagClass}>站点</span>
          <span className={searchHelpExampleClass}>
            <code className={searchHelpCodeClass}>site:github.com</code>
            <code className={searchHelpCodeClass}>url:/issues</code>
          </span>
        </li>
        <li className={searchHelpItemClass}>
          <span className={searchHelpTagClass}>目录</span>
          <span className={searchHelpExampleClass}>
            <code className={searchHelpCodeClass}>folder:"前端资料"</code>
            <code className={searchHelpCodeClass}>type:文档</code>
          </span>
        </li>
        <li className={searchHelpItemClass}>
          <span className={searchHelpTagClass}>原文</span>
          <span className={searchHelpExampleClass}><code className={searchHelpCodeClass}>"not found"</code></span>
        </li>
        <li className={searchHelpItemClass}>
          <span className={searchHelpTagClass}>排除</span>
          <span className={searchHelpExampleClass}>
            <code className={searchHelpCodeClass}>-youtube</code>
            <span>或</span>
            <code className={searchHelpCodeClass}>-"短视频"</code>
          </span>
        </li>
      </ul>

      <section className={statusSectionClass} aria-label="资产与健康度筛选">
        <span className={statusSectionHeadingClass}>状态筛选</span>
        <div id="popup-status-filter-pills" className={statusPillsListClass}>
          {HEALTH_STATUS_PILLS.map((pill) => {
            const active = activeHasFilters.includes(pill.filter)
            const toneClass = pill.danger
              ? (active ? statusDangerPillActiveClass : statusDangerPillIdleClass)
              : (active ? statusPillActiveClass : statusPillIdleClass)
            return (
              <button
                key={pill.filter}
                type="button"
                data-status-filter-pill={pill.filter}
                aria-pressed={active}
                title={`筛选：${pill.query}`}
                className={`${statusPillBaseClass} ${toneClass}`}
                onClick={() => handleToggleStatusFilter(pill.filter, pill.query)}
              >
                {pill.label}
              </button>
            )
          })}
        </div>
      </section>

      <span className={searchHelpHintClass}>条件可组合；引号内按原文查找。</span>
      {!openTabsPermissionGranted ? (
        <div className={openTabsPermissionRowClass}>
          <Button
            id="popup-enable-open-tabs-indicator"
            className={openTabsPermissionButtonClass}
            size="sm"
            variant="secondary"
            type="button"
            onClick={() => {
              dispatchPopupChromeAction('request-open-tabs-permission')
              onClose()
            }}
          >
            <Icon name="Eye" size={13} aria-hidden="true" />
            <span>开启“已打开”标签提示</span>
          </Button>
        </div>
      ) : null}
    </>
  )
}
