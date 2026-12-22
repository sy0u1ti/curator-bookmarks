import { useCallback, useEffect, useMemo, useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { countValidAiContextPackBookmarks } from '../../shared/ai-context-pack'
import { CloseButton } from '../../ui/base/CloseButton'
import { Tooltip } from '../../ui/base/Tooltip'
import { cx } from '../../ui/base/utils'
import { AiContextPackDialogContent } from '../../ui/components/AiContextPackDialog'
import { Icon } from '../../ui/icons/Icon'
import {
  closePopupAiContextPack,
  registerPopupAiContextPackOpenHook,
  restorePopupAiContextPackFocus,
  usePopupAiContextPackState
} from '../popup-ai-context-store'
import { closePopupQuickTag } from '../popup-quick-tag-state'
import { setPopupSyncOpen } from '../popup-sync-state'
import { usePopupHostEnvironment } from './PopupContent'

registerPopupAiContextPackOpenHook(() => {
  setPopupSyncOpen(false)
  closePopupQuickTag()
})

export function PopupAiContextPackPanel({
  className,
  exiting = false
}: {
  className?: string
  exiting?: boolean
}) {
  const state = usePopupAiContextPackState()
  const { portalContainer } = usePopupHostEnvironment()
  const panelRef = useRef<HTMLElement | null>(null)
  const validItemCount = useMemo(
    () => countValidAiContextPackBookmarks(state.bookmarks),
    [state.bookmarks]
  )

  useEffect(() => {
    if (exiting || !state.open) return
    const frame = window.requestAnimationFrame(() => {
      if (panelRef.current && !panelRef.current.contains(document.activeElement)) {
        panelRef.current.focus({ preventScroll: true })
      }
    })
    return () => window.cancelAnimationFrame(frame)
  }, [exiting, state.open])

  const closePanel = useCallback((restoreFocus = true) => {
    closePopupAiContextPack()
    if (restoreFocus) {
      restorePopupAiContextPackFocus()
    }
  }, [])

  const handleKeyDown = useCallback((event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing || event.key !== 'Escape') return
    const target = event.target as HTMLElement | null
    if (target?.closest('[role="menu"], [role="listbox"], [role="dialog"]')) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    closePanel(true)
  }, [closePanel])

  return (
    <section
      ref={panelRef}
      tabIndex={exiting ? undefined : -1}
      id={exiting ? undefined : 'ai-context-pack-dialog'}
      data-popup-ai-context-pack-panel="true"
      aria-label="打包给 AI"
      className={cx(
        'popup-surface @container/pack flex min-h-0 flex-col overflow-hidden border-0 bg-ds-surface-1 text-ds-text-primary outline-none',
        className
      )}
      onKeyDown={exiting ? undefined : handleKeyDown}
    >
      <header className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-ds-border-subtle px-3 @max-[420px]/pack:gap-1.5 @max-[420px]/pack:px-2">
        <div className="flex min-w-0 flex-1 items-center gap-2 @max-[420px]/pack:gap-1.5">
          <Icon name="Package" size={14} className="shrink-0 text-ds-accent-text" aria-hidden="true" />
          <h2 className="m-0 shrink-0 text-xs font-semibold text-ds-text-primary">打包给 AI</h2>
          <span className="min-w-0 truncate text-xs text-ds-text-muted" title={state.scopeLabel || '已选书签'}>
            {state.scopeLabel || '已选书签'}
          </span>
          <span className="inline-flex h-5 shrink-0 items-center justify-center rounded-full bg-ds-surface-2 px-2 text-[11px] font-medium tabular-nums text-ds-text-secondary">
            {validItemCount} 条
          </span>
        </div>
        <Tooltip content="返回书签列表 (Esc)" side="bottom">
          <CloseButton
            label="关闭 AI 资料打包"
            size="icon-sm"
            variant="ghost"
            iconSize={14}
            onClick={() => closePanel(true)}
          />
        </Tooltip>
      </header>

      <AiContextPackDialogContent
        open={!exiting && state.open}
        scopeLabel={state.scopeLabel}
        bookmarks={state.bookmarks}
        portalContainer={portalContainer}
        layout="workspace"
      />
    </section>
  )
}
