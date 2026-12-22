import { displayUrl } from '../../shared/text.js'
import { Button } from '../../ui/base/Button'
import { CheckboxControl } from '../../ui/base/Checkbox'
import { useListExit } from '../../ui/motion/useListExit'
import {
  OPTION_LIST_ROW_CLASS,
  OPTION_LIST_SECTION_CLASS,
  OPTION_RESULT_CHECKBOX_CLASS
} from './option-layout-classes.js'
import { handleRedirectAction } from '../options-controller'
import { useRedirectResultsState } from './redirect-results-store.js'
import { OptionEmptyState } from './OptionEmptyState.js'
import type { RedirectResultViewModel } from './redirect-results-types.js'

const REDIRECT_RESULTS_LIST_CLASS = `${OPTION_LIST_SECTION_CLASS} mt-3 flex flex-col divide-y divide-ds-border-subtle`
const REDIRECT_CARD_CLASS =
  `${OPTION_LIST_ROW_CLASS} data-[selected=true]:bg-ds-selected`
const REDIRECT_CARD_HEAD_CLASS =
  'flex min-w-0 items-start justify-between gap-3 max-[760px]:flex-col'
const REDIRECT_CARD_HEAD_LEFT_CLASS = 'flex min-w-0 flex-wrap items-center gap-2.5'
const REDIRECT_CHECK_CLASS =
  'inline-flex items-center gap-2 text-xs font-semibold text-ds-text-secondary'
const REDIRECT_CARD_ACTIONS_CLASS = 'flex min-w-0 flex-wrap items-center justify-end gap-2.5'
const REDIRECT_CARD_ACTION_CLASS = 'shrink-0'
const REDIRECT_CARD_COPY_CLASS = 'mt-3 min-w-0'
const REDIRECT_CARD_TITLE_CLASS =
  'block min-w-0 text-[15px] font-semibold leading-[1.4] text-ds-text-primary [overflow-wrap:anywhere]'
const REDIRECT_CARD_DETAIL_CLASS =
  'mt-2 text-[13px] leading-[1.6] text-ds-text-secondary [overflow-wrap:anywhere] [word-break:break-word]'
const REDIRECT_INLINE_URL_CLASS =
  'font-mono text-xs font-medium text-ds-text-primary [overflow-wrap:anywhere] [word-break:break-word]'
const REDIRECT_CARD_PATH_CLASS =
  'mt-2 mb-0 text-[13px] leading-[1.6] text-ds-text-muted [overflow-wrap:anywhere] [word-break:break-word]'
const REDIRECT_STATUS_BADGE_CLASS =
  'inline-flex min-h-6 max-w-full items-center justify-center rounded-full border border-ds-success/35 bg-ds-success-soft px-2.5 text-xs font-semibold leading-none tracking-[0] text-ds-success-text transition-colors duration-ds-fast motion-reduce:transition-none [overflow-wrap:anywhere]'

export function RedirectResults() {
  const state = useRedirectResultsState()
  const rows = useListExit(state.results, (result) => String(result.id), 'redirects')

  if (!rows.length) {
    return (
      <div className="mt-6 max-[760px]:mt-4">
        <OptionEmptyState
          title="没有待更新的重定向"
          description="检测发现原地址与最终地址不同的书签后，会出现在这里。"
          actions={[{ action: 'run-availability', label: '去做可用性检测', variant: 'primary' }]}
        />
      </div>
    )
  }

  return (
    <div className={REDIRECT_RESULTS_LIST_CLASS}>
      {rows.map((row) => (
        <div
          key={row.key}
          ref={row.ref}
          className="t-list-exit"
          data-exiting={row.exiting ? 'true' : 'false'}
          inert={row.exiting || undefined}
        >
          <div className="t-list-exit-inner">
            <RedirectResultCard
              locked={state.locked}
              result={row.item}
              selected={state.selectedIds.has(String(row.item.id))}
            />
          </div>
        </div>
      ))}
    </div>
  )
}

function RedirectResultCard({
  locked,
  result,
  selected
}: {
  locked: boolean
  result: RedirectResultViewModel
  selected: boolean
}) {
  const selectionLabel = getRedirectResultActionLabel('选择重定向书签', result)
  const updateLabel = getRedirectResultActionLabel('更新为最终地址', result)
  const openFinalLabel = getRedirectResultActionLabel('打开最终链接', result)
  const finalUrl = result.finalUrl || result.url

  return (
    <article
      className={REDIRECT_CARD_CLASS}
      data-selected={selected ? 'true' : undefined}
    >
      <div className={REDIRECT_CARD_HEAD_CLASS}>
        <div className={REDIRECT_CARD_HEAD_LEFT_CLASS}>
          <label className={REDIRECT_CHECK_CLASS} htmlFor={`redirect-result-${result.id}`}>
            <CheckboxControl
              id={`redirect-result-${result.id}`}
              aria-label={selectionLabel}
              checked={selected}
              className={OPTION_RESULT_CHECKBOX_CLASS}
              disabled={locked}
              onCheckedChange={(checked) => handleRedirectAction({
                action: 'toggle-result',
                bookmarkId: result.id,
                checked
              })}
              unstyled
            />
            <span aria-hidden="true">选择</span>
          </label>
          <span className={REDIRECT_STATUS_BADGE_CLASS}>已跳转</span>
        </div>
        <div className={REDIRECT_CARD_ACTIONS_CLASS}>
          <Button variant="secondary" size="sm"
            className={REDIRECT_CARD_ACTION_CLASS}
            type="button"
            aria-label={updateLabel}
            disabled={locked}
            onClick={() => handleRedirectAction({
              action: 'update-result',
              bookmarkId: result.id
            })}
          >
            更新为最终地址
          </Button>
          <Button size="sm" variant="secondary" aria-label={openFinalLabel}
            render={<a aria-label={openFinalLabel} href={finalUrl} target="_blank" rel="noreferrer noopener" />}>
            打开最终链接
          </Button>
        </div>
      </div>
      <div className={REDIRECT_CARD_COPY_CLASS}>
        <strong className={REDIRECT_CARD_TITLE_CLASS}>{result.title || '未命名书签'}</strong>
        <div className={REDIRECT_CARD_DETAIL_CLASS}>
          原地址：<span className={REDIRECT_INLINE_URL_CLASS}>{displayUrl(result.url)}</span>
        </div>
        <div className={REDIRECT_CARD_DETAIL_CLASS}>
          最终地址：<span className={REDIRECT_INLINE_URL_CLASS}>{displayUrl(finalUrl)}</span>
        </div>
        <p className={REDIRECT_CARD_PATH_CLASS} title={result.path || '未归档路径'}>
          {result.path || '未归档路径'}
        </p>
      </div>
    </article>
  )
}

function getRedirectResultActionLabel(
  action: string,
  result: Pick<RedirectResultViewModel, 'title' | 'url' | 'finalUrl'>
): string {
  const title = String(result?.title || displayUrl(result?.finalUrl || result?.url) || '未命名书签')
    .replace(/\s+/g, ' ')
    .trim()
  const safeTitle = title.length > 48 ? `${title.slice(0, 47).trim()}...` : title

  return `${action}：${safeTitle || '未命名书签'}`
}
