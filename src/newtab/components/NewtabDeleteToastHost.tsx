import { Button } from '../../ui/base/Button'
import { StableLabel } from '../../ui/base/StatusMessage'
import { ToastList, type ToastItem } from '../../ui/base/Toast'
import {
  dismissNewtabNoticeToast,
  dispatchNewtabDeleteToastDismiss,
  dispatchNewtabDeleteToastOpenRecycle,
  dispatchNewtabDeleteToastUndo,
  useNewtabDeleteToastView,
  useNewtabNoticeToastView
} from '../newtab-delete-toast-store'

export function NewtabDeleteToastHost() {
  const toast = useNewtabDeleteToastView()
  const notice = useNewtabNoticeToastView()
  const showUndoAction = toast ? toast.showUndoAction !== false : false
  const showRecycleAction = toast ? toast.showRecycleAction !== false : false
  const hasActions = showUndoAction || showRecycleAction
  const items: ToastItem[] = []

  if (notice) {
    items.push({
      actions: (
        <div className="newtab-delete-toast-actions">
          {notice.actionLabel && notice.onAction ? (
            <Button
              type="button"
              className="newtab-delete-toast-action"
              onClick={() => {
                const action = notice.onAction
                dismissNewtabNoticeToast()
                action?.()
              }}
              unstyled
            >
              {notice.actionLabel}
            </Button>
          ) : null}
          <Button
            type="button"
            className="newtab-delete-toast-action"
            aria-label={`关闭通知：${notice.title}`}
            data-dismiss-toast="newtab-notice-toast"
            onClick={dismissNewtabNoticeToast}
            unstyled
          >
            关闭
          </Button>
        </div>
      ),
      countdownMs: notice.countdownMs,
      description: notice.detail,
      id: 'newtab-notice-toast',
      title: notice.title,
      type: notice.tone === 'error' ? 'error' : 'success'
    })
  }

  if (toast) {
    items.push({
      actions: (
        <div className="newtab-delete-toast-actions">
          {showUndoAction ? (
            <Button
              type="button"
              className="newtab-delete-toast-action"
              disabled={toast.busy}
              aria-label={toast.undoAriaLabel || `撤销删除：${toast.bookmarkLabel}`}
              onClick={dispatchNewtabDeleteToastUndo}
              unstyled
            >
              <StableLabel text={toast.busy ? '恢复中' : '撤销'} reserve={['恢复中', '撤销']} />
            </Button>
          ) : null}
          {showRecycleAction ? (
            <Button
              type="button"
              className="newtab-delete-toast-action"
              aria-label={`打开回收站查看：${toast.bookmarkLabel}`}
              onClick={dispatchNewtabDeleteToastOpenRecycle}
              unstyled
            >
              回收站
            </Button>
          ) : null}
          {!hasActions ? (
            <Button
              type="button"
              className="newtab-delete-toast-action"
              disabled={toast.busy}
              aria-label={`关闭通知：${toast.title || '已删除书签'}`}
              data-dismiss-toast="newtab-delete-toast"
              onClick={dispatchNewtabDeleteToastDismiss}
              unstyled
            >
              关闭
            </Button>
          ) : null}
        </div>
      ),
      description: toast.detail,
      id: 'newtab-delete-toast',
      title: toast.title || '已删除书签',
      type: toast.tone === 'error' ? 'error' : 'success'
    })
  }

  return (
    <section
      className="newtab-delete-toast"
      data-newtab-bookmark-menu-surface=""
      aria-live="polite"
      aria-atomic="true"
    >
      <ToastList
        className="flex flex-col items-end gap-2"
        contentClassName="newtab-delete-toast-copy"
        descriptionClassName="newtab-delete-toast-description"
        items={items}
        limit={2}
        rootClassName="t-toast newtab-delete-toast-panel"
        titleClassName="newtab-delete-toast-title"
        timeout={0}
        unstyled
      />
    </section>
  )
}
