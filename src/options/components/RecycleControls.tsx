import { Button } from '../../ui/base/Button'
import { RollingNumber } from '../../ui/motion/RollingNumber'
import { SelectionDock } from './SelectionDock'
import { handleRecycleAction } from '../options-controller'
import { T14A_HANDOFF_COPY } from './inbox-recycle-handoff-copy.js'
import { useRecycleControlsState } from './recycle-controls-store.js'

const RECYCLE_HEADER_CLASS = 'mt-6 flex flex-wrap items-center justify-between gap-3 max-[760px]:mt-4'
const RECYCLE_HEADER_COPY_CLASS = 'min-w-0'
const RECYCLE_HEADER_TITLE_CLASS =
  'block text-sm font-semibold leading-5 tracking-[-0.01em] text-ds-text-primary'
const RECYCLE_HEADER_SUBTITLE_CLASS =
  'mt-1 mb-0 text-xs leading-[1.5] text-ds-text-secondary'
const RECYCLE_HEADER_ACTIONS_CLASS =
  'flex min-w-0 flex-wrap items-center justify-end gap-2.5 max-[760px]:items-start max-[760px]:justify-start'

export function RecycleControls() {
  const state = useRecycleControlsState()
  const hasEntries = state.entryCount > 0
  const hasSelection = state.selectedCount > 0

  return (
    <>
      <SelectionDock open={hasSelection} label="已选回收站条目操作">
        <div className="options-selection-bar">
          <div className="options-selection-summary">
            <strong className={RECYCLE_HEADER_TITLE_CLASS}>
              <RollingNumber animate={hasSelection} text={`${state.selectedCount} 条已选择`} numericValue={state.selectedCount} />
            </strong>
          </div>
          <div className="options-selection-actions">
            <Button
              size="sm"
              type="button"
              variant="secondary"
              aria-label="取消选择回收站书签"
              disabled={state.locked}
              focusableWhenDisabled={state.locked}
              onClick={() => handleRecycleAction('clear-selection')}
            >
              取消选择
            </Button>
            <Button
              size="sm"
              type="button"
              aria-label="批量恢复回收站已选书签"
              disabled={state.locked || !hasSelection}
              focusableWhenDisabled={state.locked}
              onClick={() => handleRecycleAction('restore-selected')}
            >
              恢复所选
            </Button>
            <Button
              size="sm"
              type="button"
              variant="danger"
              aria-label="清除回收站已选记录"
              disabled={state.locked || !hasSelection}
              focusableWhenDisabled={state.locked}
              onClick={() => handleRecycleAction('clear-selected')}
            >
              清除所选
            </Button>
          </div>
        </div>
      </SelectionDock>

      {hasEntries ? (
        <div className={RECYCLE_HEADER_CLASS}>
          <div className={RECYCLE_HEADER_COPY_CLASS}>
            <strong className={RECYCLE_HEADER_TITLE_CLASS}>回收站条目</strong>
            <p className={RECYCLE_HEADER_SUBTITLE_CLASS} data-recycle-inbox-boundary-note="true">
              {T14A_HANDOFF_COPY.T14A_RECYCLE_RESTORE_INBOX_BOUNDARY_NOTE}
            </p>
          </div>
          <div className={RECYCLE_HEADER_ACTIONS_CLASS}>
            <Button
              size="sm"
              type="button"
              variant="secondary"
              aria-label="全选回收站条目"
              disabled={state.locked}
              focusableWhenDisabled={state.locked}
              onClick={() => handleRecycleAction('select-all')}
            >
              全选全部记录
            </Button>
            <Button
              size="sm"
              type="button"
              variant="danger"
              aria-label="清空全部回收站记录"
              disabled={state.locked}
              focusableWhenDisabled={state.locked}
              onClick={() => handleRecycleAction('clear-all')}
            >
              清空回收站
            </Button>
          </div>
        </div>
      ) : null}
    </>
  )
}
