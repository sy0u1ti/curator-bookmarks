import { useMemo, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { getSnapshotFaviconSrc } from '../../shared/content-snapshot-reader'
import { StableLabel, StatusMessage } from '../../ui/base/StatusMessage'
import { cx } from '../../ui/base/utils'
import { EmptyState } from '../../ui/base/EmptyState'
import { Icon } from '../../ui/icons/Icon'
import type { NewtabOpenTabsLensView } from '../open-tabs-search'
import { NewtabGlassSurface } from './NewtabGlassSurface'

const ACTION_BTN_CLASS = [
  'inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-ds-sm border-0 bg-transparent p-0 text-[rgba(245,245,247,0.72)] outline-none',
  'transition-colors duration-[var(--ui-motion-fast)] hover:bg-[rgba(245,245,247,0.14)] hover:text-[var(--ui-text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ui-focus-ring)] disabled:cursor-default disabled:opacity-45'
].join(' ')

function LensTabFavicon({ url, favIconUrl }: { url: string; favIconUrl: string }) {
  const src = useMemo(() => favIconUrl || getSnapshotFaviconSrc(url), [favIconUrl, url])
  const [failed, setFailed] = useState(false)
  if (!src || failed) {
    return <Icon name="Globe" size={14} className="shrink-0 text-[rgba(245,245,247,0.68)]" aria-hidden="true" />
  }
  return (
    <img
      src={src}
      alt=""
      width={14}
      height={14}
      className="block h-3.5 w-3.5 shrink-0 rounded-ds-xs object-contain"
      onError={() => setFailed(true)}
    />
  )
}

export function NewtabOpenTabsLens({ view }: { view: NewtabOpenTabsLensView }) {
  const keepInputFocus = (event: ReactMouseEvent<HTMLElement>) => {
    event.preventDefault()
  }

  return (
    <div id="newtab-open-tabs-lens" className="relative grid min-w-0 gap-1.5 px-1 pb-1">
      <div className="flex min-w-0 items-center justify-between gap-2 px-1.5 py-0.5">
        <span className="inline-flex min-w-0 items-center gap-1.5 text-xs font-semibold text-[rgba(245,245,247,0.88)]">
          <Icon name="Layers" size={13} className="shrink-0 text-[var(--ui-accent-text)]" aria-hidden="true" />
          <span className="truncate">当前窗口标签页</span>
          <span className="font-mono text-[11px] tabular-nums text-[rgba(245,245,247,0.66)]">
            {view.tabs.length}
          </span>
        </span>
        {view.permissionGranted && view.tabs.length > 0 ? (
          <NewtabGlassSurface
            as="button"
            tone="chip"
            id="newtab-open-tabs-archive-all"
            type="button"
            disabled={view.archiving}
            onMouseDown={keepInputFocus}
            onClick={view.onArchiveAll}
            className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full border border-[var(--newtab-glass-stroke)] px-2.5 text-[11px] font-medium text-[var(--ui-text-primary)] outline-none transition-colors duration-[var(--ui-motion-fast)] hover:border-[var(--newtab-glass-slider-fill)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ui-focus-ring)] disabled:cursor-default disabled:opacity-50"
          >
            <Icon name="FolderPlus" size={12} aria-hidden="true" />
            <StableLabel
              text={view.archiving ? '归档中…' : `归档窗口标签（${view.tabs.length}）`}
              reserve={['归档中…', `归档窗口标签（${view.tabs.length}）`]}
            />
          </NewtabGlassSurface>
        ) : null}
      </div>

      {view.error ? (
        <div className="pointer-events-none absolute inset-x-1.5 top-8 z-10">
          <StatusMessage
            tone="error"
            lines={1}
            className="pointer-events-auto rounded-ds-sm border border-ds-danger/35 bg-ds-surface-2 px-2.5 py-1 text-xs shadow-ds-popover"
          >
            {view.error}
          </StatusMessage>
        </div>
      ) : null}

      {view.permissionGranted === false ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-ds-md border border-[var(--newtab-glass-stroke)] bg-[rgba(245,245,247,0.05)] px-3 py-2.5">
          <span className="text-xs text-[rgba(245,245,247,0.82)]">需授权读取标签页以检索与切换当前窗口网页</span>
          <NewtabGlassSurface
            as="button"
            tone="chip"
            id="newtab-open-tabs-grant-btn"
            type="button"
            onMouseDown={keepInputFocus}
            onClick={view.onRequestPermission}
            className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border border-[var(--ds-accent-line)] bg-[var(--ds-accent-soft)] px-3 text-xs font-medium text-[var(--ds-accent-text)] outline-none"
          >
            授权读取标签页
          </NewtabGlassSurface>
        </div>
      ) : view.loading ? (
        <div className="px-2 py-3 text-center text-xs text-[rgba(245,245,247,0.68)]">读取窗口标签页…</div>
      ) : view.tabs.length === 0 ? (
        <EmptyState
          size="inline"
          align="center"
          icon={view.filterQuery ? 'Search' : 'Globe'}
          title={view.filterQuery ? '未找到匹配的打开标签页' : '当前窗口暂无可切换的网页标签页'}
          live={Boolean(view.filterQuery)}
        />
      ) : (
        <div
          id="newtab-open-tabs-list"
          role="listbox"
          aria-label="当前窗口标签页"
          className="ds-scrollbar grid max-h-[280px] gap-0.5 overflow-y-auto [scrollbar-gutter:stable]"
        >
          {view.tabs.map((tab, idx) => {
            const active = idx === view.activeIndex
            const isBusy = view.busyTabId === tab.tabId || view.archiving
            return (
              <div
                key={tab.tabId}
                role="option"
                aria-selected={active}
                data-newtab-open-tab={tab.tabId}
                data-active={active ? 'true' : undefined}
                data-busy={isBusy ? 'true' : undefined}
                onMouseEnter={() => view.onHoverIndex(idx)}
                className={cx(
                  'open-tabs-row flex h-[44px] min-w-0 items-center gap-2 rounded-ds-sm px-2 transition-colors duration-[var(--ui-motion-fast)]',
                  active ? 'bg-[rgba(245,245,247,0.14)]' : 'hover:bg-[rgba(245,245,247,0.08)]'
                )}
              >
                <button
                  type="button"
                  data-newtab-open-tab-switch={tab.tabId}
                  onMouseDown={keepInputFocus}
                  onClick={() => view.onSwitchTab(tab)}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 border-0 bg-transparent p-0 text-left text-[var(--ui-text-primary)] outline-none"
                >
                  <LensTabFavicon url={tab.url} favIconUrl={tab.favIconUrl} />
                  <span className="grid min-w-0 flex-1 gap-0.5">
                    <span className="truncate text-[13px] font-medium leading-tight text-[var(--ui-text-primary)]">
                      {tab.title}
                    </span>
                    <span className="flex min-w-0 items-center gap-1.5 text-[11px] leading-tight text-[rgba(245,245,247,0.66)]">
                      <span className="min-w-0 truncate">{tab.domain || tab.url}</span>
                      {tab.bookmarked ? (
                        <span
                          data-newtab-open-tab-bookmarked="true"
                          className="inline-flex h-4 shrink-0 items-center rounded-ds-xs border border-ds-success/40 bg-ds-success-soft px-1 text-[10px] font-medium leading-none text-ds-success-text"
                        >
                          已收藏
                        </span>
                      ) : null}
                    </span>
                  </span>
                </button>

                <div className="open-tabs-row-actions flex shrink-0 items-center gap-0.5">
                  {!tab.bookmarked ? (
                    <button
                      type="button"
                      disabled={isBusy}
                      data-newtab-open-tab-action="save"
                      aria-label={`收藏标签页：${tab.title}`}
                      title="收藏到书签栏"
                      onMouseDown={keepInputFocus}
                      onClick={() => view.onSaveTab(tab)}
                      className={ACTION_BTN_CLASS}
                    >
                      <Icon name="BookmarkPlus" size={14} aria-hidden="true" />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    disabled={isBusy}
                    data-newtab-open-tab-action="read-later"
                    aria-label={`加入稍后阅读：${tab.title}`}
                    title="加入稍后阅读"
                    onMouseDown={keepInputFocus}
                    onClick={() => view.onReadLaterTab(tab)}
                    className={ACTION_BTN_CLASS}
                  >
                    <Icon name="Clock" size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    data-newtab-open-tab-action="close"
                    aria-label={`关闭标签页：${tab.title}`}
                    title="关闭此标签页"
                    onMouseDown={keepInputFocus}
                    onClick={() => view.onCloseTab(tab)}
                    className={cx(ACTION_BTN_CLASS, 'hover:bg-ds-danger-soft hover:text-ds-danger-text')}
                  >
                    <Icon name="X" size={13} aria-hidden="true" />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
