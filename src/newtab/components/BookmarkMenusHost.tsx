import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { Icon, type IconName } from '../../ui/icons/Icon'
import { Button } from '../../ui/base/Button'
import { StatusMessage } from '../../ui/base/StatusMessage'
import { CopyActionContent } from '../../ui/actions/ActionFeedback'
import { InlineDialogPanel } from '../../ui/base/Dialog'
import { Input } from '../../ui/base/Input'
import { InlineMenuList, type InlineMenuAction } from '../../ui/base/Menu'
import { Select } from '../../ui/base/Select'
import { cx } from '../../ui/base/utils'
import { computeMenuAnchorOrigin } from '../../shared/anchor-origin'
import { BookmarkQuickTagPopover } from '../../ui/components/BookmarkQuickTagPopover'
import { NewtabDialogGlassSurface } from './NewtabDialogGlassSurface'
import { NewtabFloatingSurface, NewtabGlassSurface } from './NewtabGlassSurface'
import { NewtabQuicklinkPopover } from './NewtabQuicklinkPopover'
import { useNewtabZenMode } from '../newtab-zen-store'
import { NewtabBookmarkPeekHost } from './NewtabBookmarkPeekHost'
import {
  dispatchNewtabBookmarkQrTarget,
  dispatchNewtabBookmarkQuicklinkTarget,
  dispatchNewtabBookmarkQuickTagTarget,
  dispatchNewtabBookmarkReminderTarget,
  useNewtabBookmarkMenusView,
  type NewtabBookmarkAddMenuView,
  type NewtabBookmarkEditMenuView,
  type NewtabBookmarkFolderMenuView
} from '../newtab-bookmark-menu-store'
import type {
  BookmarkIconMode,
  BookmarkAddMenuViewModel,
  BookmarkEditMenuViewModel,
  BookmarkFolderMenuViewModel,
  BookmarkMenuActionIcon,
  BookmarkMenuActionViewModel,
  BookmarkMenuTextFieldViewModel
} from '../bookmark-menu-view-models'

const LazyBookmarkQrDialog = lazy(() =>
  import('../../ui/components/BookmarkQrDialog').then((module) => ({
    default: module.BookmarkQrDialog
  }))
)

const LazyBookmarkReminderDialog = lazy(() =>
  import('../../ui/components/BookmarkReminderDialog').then((module) => ({
    default: module.BookmarkReminderDialog
  }))
)

const MENU_ACTION_ICON_BY_ACTION: Record<BookmarkMenuActionIcon, IconName> = {
  bell: 'Bell',
  clock: 'Clock',
  copy: 'Copy',
  'external-link': 'ExternalLink',
  'file-text': 'FileText',
  folder: 'Folder',
  'folder-open': 'FolderOpen',
  'folder-plus': 'FolderPlus',
  move: 'Move',
  pin: 'Pin',
  plus: 'Plus',
  'qr-code': 'QrCode',
  refresh: 'RefreshCw',
  save: 'Save',
  sort: 'ArrowUpDown',
  tag: 'Tag',
  trash: 'Trash2'
}

const MENU_SURFACE_CLASS = 'curator-motion-popover bookmark-menu-surface fixed z-[10030] overflow-hidden rounded-ds-lg border border-[var(--ui-divider)] bg-[var(--ui-bg-main)] ds-inset-panel text-[var(--ui-text-primary)] shadow-[var(--ui-shadow-panel)]'
const MENU_CLOSING_CLASS = 'is-closing pointer-events-none'
const MENU_FULL_WIDTH_CLASS = 'w-[276px]'
const MENU_ADD_EXPANDED_CLASS = 'w-[300px]'
const MENU_ADD_COLLAPSED_CLASS = 'w-[236px]'
const MENU_ROW_CLASS = 'grid min-h-9 grid-cols-[46px_minmax(0,1fr)] items-center gap-2 border-0 bg-transparent px-0 py-1 text-[13px] leading-[1.3] text-[var(--ui-text-secondary)]'
const MENU_ROW_LABEL_CLASS = 'min-w-0 pl-2 leading-[1.3]'
const MENU_CONTROL_CLASS = 'min-h-[30px] w-full min-w-0 rounded-[var(--ui-radius-control)] border border-[var(--ui-divider)] bg-[var(--ui-surface-raised)] px-[9px] text-[13px] text-[var(--ui-text-primary)] placeholder:text-[var(--ui-text-disabled)] focus:border-[var(--ui-focus-ring)] disabled:opacity-60'
const MENU_SELECT_TRIGGER_CLASS = 'base-select-trigger flex min-h-[30px] w-full min-w-0 items-center justify-start rounded-[var(--ui-radius-control)] border border-[var(--ui-divider)] bg-[var(--ui-surface-raised)] px-2 text-[13px] text-[var(--ui-text-primary)] outline-none [transition:background-color_var(--ds-motion-fast)_var(--ds-ease-standard),border-color_var(--ds-motion-fast)_var(--ds-ease-standard),color_var(--ds-motion-fast)_var(--ds-ease-standard)] data-[popup-open]:border-[var(--ui-focus-ring)] hover:border-[var(--ui-divider-strong)] hover:bg-[var(--ui-surface-hover)] focus-visible:border-[var(--ui-focus-ring)] disabled:opacity-60 motion-reduce:transition-none'
const MENU_SELECT_POPUP_CLASS = 'custom-select-list z-[10040] max-h-60 min-w-[var(--anchor-width)] overflow-hidden rounded-ds-menu border border-[var(--ui-divider)] bg-[var(--ui-bg-main)] ds-inset-menu text-[13px] text-[var(--ui-text-primary)] shadow-[var(--ui-shadow-panel)] outline-none'
const MENU_SELECT_OPTION_CLASS = 'flex cursor-default items-center justify-between gap-3 rounded-[var(--ui-radius-control)] px-2.5 py-2 outline-none [transition:background-color_var(--ds-motion-fast)_var(--ds-ease-standard),color_var(--ds-motion-fast)_var(--ds-ease-standard),opacity_var(--ds-motion-fast)_var(--ds-ease-standard)] data-[highlighted]:bg-[var(--ui-surface-hover)] data-[disabled]:opacity-45 motion-reduce:transition-none'
const MENU_ACTION_CLASS = 'bookmark-menu-action flex min-h-[30px] w-full cursor-pointer items-center justify-start gap-2.5 rounded-[var(--ui-radius-control)] bg-transparent px-2 text-left text-[13px] leading-none text-[var(--ui-text-primary)] outline-none [transition:background-color_var(--ds-motion-fast)_var(--ds-ease-standard),color_var(--ds-motion-fast)_var(--ds-ease-standard),opacity_var(--ds-motion-fast)_var(--ds-ease-standard)] data-[cascade-highlighted]:bg-[var(--ui-surface-hover)] data-[popup-open]:bg-[var(--ui-surface-hover)] focus-visible:bg-[var(--ui-surface-hover)] focus-visible:[outline:3px_solid_var(--ui-accent-soft)] focus-visible:outline-offset-0 disabled:cursor-default disabled:opacity-60 data-[disabled]:cursor-default data-[disabled]:opacity-60 motion-reduce:transition-none [&_svg]:h-[17px] [&_svg]:w-[17px] [&_svg]:shrink-0'
const MENU_DANGER_ACTION_CLASS = 'bookmark-menu-action-danger text-[var(--ui-danger)] data-[cascade-highlighted]:bg-[var(--ui-danger-soft)] focus-visible:bg-[var(--ui-danger-soft)]'
const MENU_ACTIONS_CLASS = 'bookmark-menu-actions grid gap-0.5'
const MENU_FEEDBACK_BOX_CLASS = 'bookmark-menu-feedback-box mx-0.5 rounded-[var(--ui-radius-control)] border border-[var(--ui-divider)] bg-[var(--ui-surface-raised)] shadow-none'
const MENU_FEEDBACK_CLASS = 'bookmark-menu-feedback text-xs leading-[1.45]'
const MENU_ERROR_CLASS = `${MENU_FEEDBACK_CLASS} bookmark-menu-error text-[var(--ui-danger)]`
const MENU_STATUS_CLASS = `${MENU_FEEDBACK_CLASS} bookmark-menu-status text-[var(--ui-accent-text)]`
const MENU_WARNING_STATUS_CLASS = `${MENU_FEEDBACK_CLASS} bookmark-menu-status bookmark-menu-warning text-[var(--ui-warning)]`

export function BookmarkMenusHost() {
  const menus = useNewtabBookmarkMenusView()
  const zenMode = useNewtabZenMode()
  const [qrDialogMounted, setQrDialogMounted] = useState(false)
  const [reminderDialogMounted, setReminderDialogMounted] = useState(false)

  useEffect(() => {
    if (menus.qrTarget && !qrDialogMounted) {
      setQrDialogMounted(true)
    }
  }, [menus.qrTarget, qrDialogMounted])

  useEffect(() => {
    if (zenMode && menus.quickTagTarget) {
      dispatchNewtabBookmarkQuickTagTarget(null)
    }
  }, [zenMode, menus.quickTagTarget])

  useEffect(() => {
    if (menus.reminderTarget && !reminderDialogMounted) {
      setReminderDialogMounted(true)
    }
  }, [menus.reminderTarget, reminderDialogMounted])

  return (
    <>
      {menus.edit ? <BookmarkEditMenuHost key={`edit:${menus.edit.sessionId}`} view={menus.edit} /> : null}
      {menus.add ? <BookmarkAddMenuHost key={`add:${menus.add.sessionId}`} view={menus.add} /> : null}
      {menus.folder ? <BookmarkFolderMenuHost key={`folder:${menus.folder.sessionId}`} view={menus.folder} /> : null}
      {qrDialogMounted ? (
        <NewtabDialogGlassSurface>
          <Suspense fallback={null}>
            <LazyBookmarkQrDialog
            open={Boolean(menus.qrTarget)}
            onOpenChange={(nextOpen) => {
              if (!nextOpen) {
                const returnFocusElement = menus.qrTarget?.returnFocusElement
                dispatchNewtabBookmarkQrTarget(null)
                if (returnFocusElement) {
                  window.requestAnimationFrame(() => {
                    if (returnFocusElement.isConnected) {
                      returnFocusElement.focus({ preventScroll: true })
                    }
                  })
                }
              }
            }}
              title={menus.qrTarget?.title ?? ''}
              url={menus.qrTarget?.url ?? ''}
            />
          </Suspense>
        </NewtabDialogGlassSurface>
      ) : null}
      {reminderDialogMounted ? (
        <NewtabDialogGlassSurface>
          <Suspense fallback={null}>
            <LazyBookmarkReminderDialog
            open={Boolean(menus.reminderTarget)}
            onOpenChange={(nextOpen) => {
              if (!nextOpen) {
                const returnFocusElement = menus.reminderTarget?.returnFocusElement
                dispatchNewtabBookmarkReminderTarget(null)
                if (returnFocusElement) {
                  window.requestAnimationFrame(() => {
                    if (returnFocusElement.isConnected) {
                      returnFocusElement.focus({ preventScroll: true })
                    }
                  })
                }
              }
            }}
            bookmarkId={menus.reminderTarget?.bookmarkId}
            title={menus.reminderTarget?.title ?? ''}
            url={menus.reminderTarget?.url ?? ''}
              onScheduled={(item, updatedExisting) => {
                menus.reminderTarget?.onScheduled?.(item.title, updatedExisting)
              }}
            />
          </Suspense>
        </NewtabDialogGlassSurface>
      ) : null}
      <NewtabQuicklinkPopover
        target={menus.quicklinkTarget}
        onClose={() => {
          const returnFocusElement = menus.quicklinkTarget?.returnFocusElement
          dispatchNewtabBookmarkQuicklinkTarget(null)
          if (returnFocusElement) {
            window.requestAnimationFrame(() => {
              if (returnFocusElement.isConnected) {
                returnFocusElement.focus({ preventScroll: true })
              }
            })
          }
        }}
      />
      <BookmarkQuickTagPopover
        target={menus.quickTagTarget}
        surface="newtab"
        SurfaceComponent={NewtabFloatingSurface}
        onClose={(options) => {
          const returnFocusElement = menus.quickTagTarget?.returnFocusElement
          dispatchNewtabBookmarkQuickTagTarget(null)
          if (options?.restoreFocus && returnFocusElement) {
            window.requestAnimationFrame(() => {
              if (returnFocusElement.isConnected) {
                returnFocusElement.focus({ preventScroll: true })
              }
            })
          }
        }}
      />
      <NewtabBookmarkPeekHost />
    </>
  )
}

function BookmarkEditMenuHost({ view }: { view: NewtabBookmarkEditMenuView }) {
  const ref = useRef<HTMLElement | null>(null)
  const firstInputRef = useRef<HTMLInputElement | null>(null)
  const actionRefs = useBookmarkActionRefs(view.menu.actions)
  const position = useBookmarkMenuPosition(ref, view.menu.x, view.menu.y)

  useBookmarkMenuExit(ref, view.closing, view.onExitComplete)

  useBookmarkMenuLayout(ref, {
    actionRefs,
    closing: view.closing,
    firstInputRef,
    focusAction: view.focusAction,
    focusFirst: view.focusFirst
  })

  return (
    <NewtabGlassSurface as="section" tone="panel"
      className={cx(
        'bookmark-edit-menu',
        MENU_SURFACE_CLASS,
        MENU_FULL_WIDTH_CLASS,
        view.closing && cx('is-closing', MENU_CLOSING_CLASS)
      )}
      data-newtab-bookmark-menu-surface=""
      inert={view.closing}
      style={{
        left: position.left,
        top: position.top,
        '--transform-origin': position.origin,
        '--bookmark-menu-enter-x': `${position.enterX}px`,
        '--bookmark-menu-enter-y': `${position.enterY}px`
      } as CSSProperties}
      onKeyDownCapture={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          view.menu.onCloseRequest()
        }
      }}
      ref={ref}
    >
      <BookmarkEditMenu actionRefs={actionRefs} active={!view.closing} firstInputRef={firstInputRef} menu={view.menu} />
    </NewtabGlassSurface>
  )
}

function BookmarkFolderMenuHost({ view }: { view: NewtabBookmarkFolderMenuView }) {
  const ref = useRef<HTMLElement | null>(null)
  const firstInputRef = useRef<HTMLInputElement | null>(null)
  const actionRefs = useBookmarkActionRefs(view.menu.actions)
  const position = useBookmarkMenuPosition(ref, view.menu.x, view.menu.y)

  useBookmarkMenuExit(ref, view.closing, view.onExitComplete)

  useBookmarkMenuLayout(ref, {
    actionRefs,
    closing: view.closing,
    firstInputRef,
    focusAction: view.focusAction,
    focusFirst: view.focusFirst
  })

  return (
    <NewtabGlassSurface as="section" tone="panel"
      className={cx(
        'bookmark-folder-menu',
        MENU_SURFACE_CLASS,
        MENU_FULL_WIDTH_CLASS,
        view.closing && cx('is-closing', MENU_CLOSING_CLASS)
      )}
      data-newtab-bookmark-menu-surface=""
      inert={view.closing}
      style={{
        left: position.left,
        top: position.top,
        '--transform-origin': position.origin,
        '--bookmark-menu-enter-x': `${position.enterX}px`,
        '--bookmark-menu-enter-y': `${position.enterY}px`
      } as CSSProperties}
      onKeyDownCapture={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          view.menu.onCloseRequest()
        }
      }}
      ref={ref}
    >
      <BookmarkFolderMenu
        actionRefs={actionRefs}
        active={!view.closing}
        firstInputRef={firstInputRef}
        menu={view.menu}
      />
    </NewtabGlassSurface>
  )
}

function BookmarkAddMenuHost({ view }: { view: NewtabBookmarkAddMenuView }) {
  const ref = useRef<HTMLElement | null>(null)
  const firstInputRef = useRef<HTMLInputElement | null>(null)
  const actionRefs = useBookmarkActionRefs(view.menu.actions)
  const position = useBookmarkMenuPosition(ref, view.menu.x, view.menu.y)
  const className = [
    'bookmark-add-menu',
    MENU_SURFACE_CLASS,
    view.menu.expanded ? cx('expanded', MENU_ADD_EXPANDED_CLASS) : MENU_ADD_COLLAPSED_CLASS,
    view.closing ? cx('is-closing', MENU_CLOSING_CLASS) : ''
  ].filter(Boolean).join(' ')

  useBookmarkMenuExit(ref, view.closing, view.onExitComplete)

  useBookmarkMenuLayout(ref, {
    actionRefs,
    closing: view.closing,
    firstInputRef,
    focusFirst: view.focusFirst
  })

  return (
    <NewtabGlassSurface as="section" tone="panel"
      className={className}
      data-expanded={view.menu.expanded ? 'true' : 'false'}
      data-newtab-bookmark-menu-surface=""
      inert={view.closing}
      style={{
        left: position.left,
        top: position.top,
        '--transform-origin': position.origin,
        '--bookmark-menu-enter-x': `${position.enterX}px`,
        '--bookmark-menu-enter-y': `${position.enterY}px`
      } as CSSProperties}
      onKeyDownCapture={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          view.menu.onCloseRequest()
        }
      }}
      ref={ref}
    >
      <BookmarkAddMenu actionRefs={actionRefs} firstInputRef={firstInputRef} menu={view.menu} />
    </NewtabGlassSurface>
  )
}

type BookmarkActionRefMap = Map<string, RefObject<HTMLElement | null>>

function useBookmarkMenuExit(
  ref: RefObject<HTMLElement | null>,
  closing: boolean,
  onExitComplete: () => void
) {
  useLayoutEffect(() => {
    if (!closing) return

    let cancelled = false
    // Disabled or interrupted transitions do not emit transitionend. Waiting
    // for the current animations also completes when there is no exit motion.
    const animations = ref.current?.getAnimations() ?? []
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
      if (!cancelled) onExitComplete()
    })
    return () => { cancelled = true }
  }, [closing, onExitComplete, ref])
}

function useBookmarkActionRefs(actions: BookmarkMenuActionViewModel[]): BookmarkActionRefMap {
  return useMemo(() => {
    const next = new Map<string, RefObject<HTMLElement | null>>()
    for (const action of actions) {
      if (!action.actionId) {
        continue
      }
      next.set(action.actionId, { current: null })
    }
    return next
  }, [actions])
}

function useBookmarkMenuLayout(
  ref: React.RefObject<HTMLElement | null>,
  {
    actionRefs,
    closing,
    firstInputRef,
    focusAction = '',
    focusFirst
  }: {
    actionRefs: BookmarkActionRefMap
    closing: boolean
    firstInputRef: RefObject<HTMLInputElement | null>
    focusAction?: string
    focusFirst: boolean
  }
) {
  useLayoutEffect(() => {
    const menu = ref.current
    if (!menu) {
      return
    }

    if (closing) {
      return
    }

    const focusedAction = focusAction ? actionRefs.get(focusAction)?.current : null
    if (focusedAction && !isDisabledFocusTarget(focusedAction)) {
      focusedAction.focus()
      return
    }

    const firstInput = firstInputRef.current
    if (focusFirst && firstInput) {
      firstInput.focus()
      firstInput.select()
    }
  }, [actionRefs, closing, firstInputRef, focusAction, focusFirst, ref])
}

function useBookmarkMenuPosition(
  ref: React.RefObject<HTMLElement | null>,
  x: number,
  y: number
) {
  const [position, setPosition] = useState(() => ({
    left: x,
    top: y,
    origin: '0px 0px',
    enterX: -4,
    enterY: -4
  }))

  useLayoutEffect(() => {
    const menu = ref.current
    if (!menu) {
      setPosition((current) =>
        current.left === x && current.top === y
          ? current
          : { left: x, top: y, origin: '0px 0px', enterX: -4, enterY: -4 }
      )
      return
    }

    const updatePosition = () => {
      const clamped = getClampedMenuPosition(menu, x, y)
      const anchor = computeMenuAnchorOrigin(
        { x, y },
        {
          left: clamped.left,
          top: clamped.top,
          width: clamped.width,
          height: clamped.height
        }
      )
      const next = {
        left: clamped.left,
        top: clamped.top,
        origin: anchor.origin,
        enterX: anchor.enterX,
        enterY: anchor.enterY
      }
      setPosition((current) =>
        current.left === next.left &&
          current.top === next.top &&
          current.origin === next.origin &&
          current.enterX === next.enterX &&
          current.enterY === next.enterY
          ? current
          : next
      )
    }

    updatePosition()

    const observer = new ResizeObserver(updatePosition)
    observer.observe(menu)
    window.addEventListener('resize', updatePosition)

    return () => {
      observer.disconnect()
      window.removeEventListener('resize', updatePosition)
    }
  }, [ref, x, y])

  return position
}

function isDisabledFocusTarget(element: HTMLElement): boolean {
  return (element instanceof HTMLButtonElement && element.disabled) ||
    element.getAttribute('aria-disabled') === 'true'
}

function getClampedMenuPosition(
  menu: HTMLElement,
  menuX: number,
  menuY: number
): { left: number; top: number; width: number; height: number } {
  const margin = 16
  const menuWidth = menu.offsetWidth || menu.getBoundingClientRect().width
  const menuHeight = menu.offsetHeight || menu.getBoundingClientRect().height
  const viewport = getMenuViewportSize()
  const left = Math.max(
    margin,
    Math.min(menuX, viewport.width - menuWidth - margin)
  )
  const top = Math.max(
    margin,
    Math.min(menuY, viewport.height - menuHeight - margin)
  )
  return { left, top, width: menuWidth, height: menuHeight }
}

function getMenuViewportSize(): { width: number; height: number } {
  const visualViewport = window.visualViewport
  return {
    width: Math.min(
      window.innerWidth,
      visualViewport?.width ?? window.innerWidth
    ),
    height: Math.min(
      window.innerHeight,
      visualViewport?.height ?? window.innerHeight
    )
  }
}

function BookmarkEditMenu({
  actionRefs,
  active,
  firstInputRef,
  menu
}: {
  actionRefs: BookmarkActionRefMap
  active: boolean
  firstInputRef: RefObject<HTMLInputElement | null>
  menu: BookmarkEditMenuViewModel
}) {
  const customIconInputRef = useRef<HTMLInputElement | null>(null)
  const handleIconModeChange = (nextMode: string | null) => {
    const normalizedMode: BookmarkIconMode = nextMode === 'custom' ? 'custom' : 'website'
    if (normalizedMode === 'website') {
      void menu.onIconModeChange('website')
      return
    }

    const input = customIconInputRef.current
    if (!input) {
      void menu.onCustomIconFileSelect(null)
      return
    }

    input.value = ''
    input.click()
  }

  return (
    <InlineDialogPanel
      className="bookmark-menu-popover-shell bookmark-edit-menu-shell"
      aria-label="书签设置"
      initialFocus={false}
      finalFocus={false}
    >
      <div className="bookmark-menu-fields">
        <BookmarkMenuTextField field={menu.fields[0]} inputRef={firstInputRef} />
        <BookmarkMenuTextField field={menu.fields[1]} />
        <div className={cx('bookmark-menu-row', MENU_ROW_CLASS)}>
          <span className={MENU_ROW_LABEL_CLASS}>图标</span>
          <Select
            ariaLabel="图标"
            disabled={menu.iconModeDisabled}
            itemClassName={MENU_SELECT_OPTION_CLASS}
            value={menu.iconMode}
            options={[
              { value: 'website', label: '网站图标' },
              { value: 'custom', label: '自定义图片' }
            ]}
            onValueChange={handleIconModeChange}
            popupAttributes={{ 'data-newtab-bookmark-menu-surface': '' }}
            popupClassName={MENU_SELECT_POPUP_CLASS}
            positionerClassName="z-[10040]"
            triggerClassName={MENU_SELECT_TRIGGER_CLASS}
            unstyled
            valueClassName="min-w-0 truncate"
          />
          <Input
            ref={customIconInputRef}
            type="file"
            accept="image/*"
            hidden
            tabIndex={-1}
            onChange={(event) => {
              const input = event.currentTarget
              void menu.onCustomIconFileSelect(input.files?.[0] || null)
              input.value = ''
            }}
            unstyled
          />
        </div>
      </div>
      <div className="bookmark-menu-actions-wrap">
        <BookmarkMenuActions actionRefs={actionRefs} actions={menu.actions} active={active} label="书签操作" />
        <BookmarkMenuFeedback error={menu.error} status={menu.status} statusTone={menu.statusTone} />
      </div>
    </InlineDialogPanel>
  )
}

function BookmarkFolderMenu({
  actionRefs,
  active,
  firstInputRef,
  menu
}: {
  actionRefs: BookmarkActionRefMap
  active: boolean
  firstInputRef: RefObject<HTMLInputElement | null>
  menu: BookmarkFolderMenuViewModel
}) {
  const subfolderInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!active || !menu.subfolderExpanded) return
    const input = subfolderInputRef.current
    if (!input || input.disabled) return
    input.focus({ preventScroll: true })
    input.select()
  }, [active, menu.subfolderExpanded])

  return (
    <InlineDialogPanel
      className="bookmark-menu-popover-shell bookmark-folder-menu-shell"
      aria-label={`管理文件夹：${menu.title}`}
      initialFocus={false}
      finalFocus={false}
    >
      <div className="bookmark-menu-fields">
        {menu.canRename ? (
          <BookmarkMenuTextField field={menu.nameField} inputRef={menu.subfolderExpanded ? undefined : firstInputRef} />
        ) : (
          <div className={MENU_ROW_CLASS}>
            <span className={MENU_ROW_LABEL_CLASS}>目录</span>
            <span className="truncate px-1 text-[13px] font-medium text-[var(--ui-text-primary)]">{menu.title}</span>
          </div>
        )}
        {menu.subfolderExpanded && menu.subfolderField ? (
          <div className="mt-1 grid gap-1.5 border-t border-[var(--ui-divider)] pt-2">
            <BookmarkMenuTextField field={menu.subfolderField} inputRef={subfolderInputRef} />
            {menu.subfolderAction ? (
              <BookmarkMenuActions actionRefs={actionRefs} active={active} actions={[menu.subfolderAction]} label="新建子文件夹操作" />
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="bookmark-menu-actions-wrap">
        <BookmarkMenuActions actionRefs={actionRefs} active={active} actions={menu.actions} label="文件夹操作" />
        <BookmarkMenuFeedback error={menu.error} status={menu.status} statusTone={menu.statusTone} />
      </div>
    </InlineDialogPanel>
  )
}

function BookmarkAddMenu({
  actionRefs,
  firstInputRef,
  menu
}: {
  actionRefs: BookmarkActionRefMap
  firstInputRef: RefObject<HTMLInputElement | null>
  menu: BookmarkAddMenuViewModel
}) {
  const mode = menu.mode || (menu.expanded ? 'bookmark' : 'collapsed')

  useEffect(() => {
    if (mode === 'collapsed') return
    const input = firstInputRef.current
    if (!input || input.disabled) return
    input.focus({ preventScroll: true })
  }, [firstInputRef, mode])

  return (
    <InlineDialogPanel
      className="bookmark-menu-popover-shell bookmark-add-menu-shell"
      aria-label={mode === 'folder' ? '新建文件夹' : '添加新标签页书签'}
      initialFocus={false}
      finalFocus={false}
    >
      {mode === 'bookmark' ? (
        <div className="bookmark-add-menu-content is-expanded">
          <div className="bookmark-menu-fields bookmark-add-menu-fields">
            <BookmarkMenuTextField field={menu.fields[0]} inputRef={firstInputRef} />
            <BookmarkMenuTextField field={menu.fields[1]} />
          </div>
          <div className="bookmark-menu-actions-wrap">
            <BookmarkMenuActions actionRefs={actionRefs} actions={menu.actions} label="添加书签操作" />
            <BookmarkMenuFeedback error={menu.error} status="" />
          </div>
        </div>
      ) : mode === 'folder' && menu.folderField ? (
        <div className="bookmark-add-menu-content is-expanded">
          <div className="bookmark-menu-fields bookmark-add-menu-fields">
            <BookmarkMenuTextField field={menu.folderField} inputRef={firstInputRef} />
          </div>
          <div className="bookmark-menu-actions-wrap">
            <BookmarkMenuActions
              actionRefs={actionRefs}
              actions={menu.folderAction ? [menu.folderAction] : menu.actions}
              label="新建文件夹操作"
            />
            <BookmarkMenuFeedback error={menu.error} status="" />
          </div>
        </div>
      ) : (
        <div className="bookmark-add-menu-content is-collapsed grid gap-0.5">
          <Button
            className={cx(MENU_ACTION_CLASS, 'bookmark-add-menu-trigger hover:bg-[var(--ui-surface-hover)]')}
            type="button"
            onClick={() => {
              void menu.onExpand()
            }}
            unstyled
          >
            <span className="bookmark-add-menu-trigger-icon">
              <MenuActionIcon icon="plus" />
            </span>
            <span className="bookmark-add-menu-trigger-label">添加书签</span>
          </Button>
          {menu.onExpandFolder ? (
            <Button
              className={cx(MENU_ACTION_CLASS, 'bookmark-add-folder-trigger hover:bg-[var(--ui-surface-hover)]')}
              type="button"
              onClick={() => {
                void menu.onExpandFolder?.()
              }}
              unstyled
            >
              <span className="bookmark-add-menu-trigger-icon">
                <MenuActionIcon icon="folder-plus" />
              </span>
              <span className="bookmark-add-menu-trigger-label">新建文件夹</span>
            </Button>
          ) : null}
          {menu.onOpenManager ? (
            <Button
              className={cx(MENU_ACTION_CLASS, 'bookmark-open-manager-trigger hover:bg-[var(--ui-surface-hover)]')}
              type="button"
              onClick={() => {
                menu.onOpenManager?.()
              }}
              unstyled
            >
              <span className="bookmark-add-menu-trigger-icon">
                <MenuActionIcon icon="folder-open" />
              </span>
              <span className="bookmark-add-menu-trigger-label">打开书签管理</span>
            </Button>
          ) : null}
        </div>
      )}
    </InlineDialogPanel>
  )
}

function BookmarkMenuTextField({
  field,
  inputRef
}: {
  field: BookmarkMenuTextFieldViewModel
  inputRef?: RefObject<HTMLInputElement | null>
}) {
  return (
    <label className={cx('bookmark-menu-row', MENU_ROW_CLASS)}>
      <span className={MENU_ROW_LABEL_CLASS}>{field.label}</span>
      <Input
        className={MENU_CONTROL_CLASS}
        type={field.type}
        placeholder={field.placeholder}
        defaultValue={field.value}
        disabled={field.disabled}
        spellCheck={false}
        ref={inputRef}
        onChange={(event) => {
          field.onChange(event.currentTarget.value)
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
          if (event.key === 'Enter') {
            event.preventDefault()
            void field.onEnter()
          }
        }}
        unstyled
      />
    </label>
  )
}

function BookmarkMenuActions({
  actionRefs,
  actions,
  active = true,
  label
}: {
  actionRefs: BookmarkActionRefMap
  actions: BookmarkMenuActionViewModel[]
  active?: boolean
  label: string
}) {
  return (
    <InlineMenuList
      actions={actions.map((action) => toInlineMenuAction(action, actionRefs))}
      active={active}
      animated={false}
      className={MENU_ACTIONS_CLASS}
      label={label}
      submenuAttributes={{ 'data-newtab-bookmark-menu-surface': '' }}
    />
  )
}

function toInlineMenuAction(
  action: BookmarkMenuActionViewModel,
  actionRefs: BookmarkActionRefMap
): InlineMenuAction {
  return {
    id: action.id,
    label: action.feedback
      ? <CopyActionContent feedback={action.feedback} label={action.label} />
      : action.hint
        ? (
          <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
            <span className="min-w-0 truncate">{action.label}</span>
            <span className="shrink-0 text-[11px] text-ds-text-muted">{action.hint}</span>
          </span>
        )
        : action.label,
    icon: action.feedback ? undefined : MENU_ACTION_ICON_BY_ACTION[action.icon],
    children: action.children ? () => action.children!().map(child => toInlineMenuAction(child, actionRefs)) : undefined,
    disabled: action.disabled,
    destructive: action.variant === 'danger',
    separatorBefore: action.separatorBefore,
    className: cx(MENU_ACTION_CLASS, action.variant === 'danger' && MENU_DANGER_ACTION_CLASS),
    onSelect: action.onSelect,
    closeOnSelect: false,
    itemRef: action.actionId ? actionRefs.get(action.actionId) : undefined,
    attributes: {
      'aria-label': action.ariaLabel,
      ...(action.feedback?.status === 'pending' ? { 'aria-busy': 'true' } : {})
    }
  }
}

function MenuActionIcon({ icon }: { icon: BookmarkMenuActionIcon }) {
  return <Icon name={MENU_ACTION_ICON_BY_ACTION[icon]} aria-hidden="true" />
}

function BookmarkMenuFeedback({
  error,
  status,
  statusTone
}: {
  error: string
  status: string
  statusTone?: 'warning' | ''
}) {
  const message = error || status
  const hasMessage = Boolean(message)
  const tone = error ? 'error' : statusTone === 'warning' ? 'warning' : 'neutral'
  return (
    <div
      className="bookmark-menu-feedback-collapse"
      data-open={hasMessage ? 'true' : 'false'}
      aria-hidden={!hasMessage || undefined}
      inert={!hasMessage || undefined}
    >
      <div className="bookmark-menu-feedback-collapse-inner">
        <div
          className={MENU_FEEDBACK_BOX_CLASS}
          data-tone={tone}
          data-empty={!hasMessage || undefined}
        >
          <StatusMessage
            className={error ? MENU_ERROR_CLASS : statusTone === 'warning' ? MENU_WARNING_STATUS_CLASS : MENU_STATUS_CLASS}
            tone={tone}
          >
            {message}
          </StatusMessage>
        </div>
      </div>
    </div>
  )
}
