import { scrollAreaRef, useScrollAreaRef } from '../../ui/base/scroll-area'
import { Popover as BasePopover } from '@base-ui/react/popover'
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { computePopupDialogAnchor, type AnchorPoint, type PopupDialogAnchor } from '../../shared/anchor-origin'
import { BOOKMARK_TAG_TAGS_LIMIT } from '../../shared/bookmark-tags'
import { getMotionDurationMs, prefersReducedMotion } from '../../shared/motion'
import { getRecentPointerAnchor } from '../../shared/motion-preferences'
import { AiSetupPrompt } from '../../ui/ai/AiSetupPrompt'
import { Icon, type IconName } from '../../ui/icons/Icon'
import { Button } from '../../ui/base/Button'
import { HighlightedText } from '../../ui/base/HighlightedText'
import { StableLabel, StatusMessage } from '../../ui/base/StatusMessage'
import { CollapsiblePanel, CollapsibleRoot, CollapsibleTrigger } from '../../ui/base/Collapsible'
import { Input } from '../../ui/base/Input'
import { cx } from '../../ui/base/utils'
import { MenuHighlightTracker } from '../../ui/motion/MenuHighlightTracker'
import { MotionPanel } from '../../ui/motion/MotionPanel'
import {
  animateAnchoredDialog,
  animateVerticalCardResize,
  isKeyboardMotionInput,
  readBoxRect,
  REDUCED_MOTION_FADE_MS,
  type AnchoredDialogSnapshot,
  type AnchoredDialogTransitionHandle,
  type BoxRect,
  type VerticalCardResizeHandle,
  type VerticalCardResizeMetrics
} from '../../ui/motion/continuity'
import {
  dispatchPopupFolderPickerAction,
  dispatchPopupModalAction,
  usePopupModalsView,
  type PopupModalsView
} from '../popup-controller-store'
import { focusFolderPickerEdge } from '../popup-keyboard-navigation'
import { applySingleLineNotesEdit, displayNotesOnOneLine } from '../edit-bookmark-draft'
import { PopupFolderPickerHost } from './PopupFolderPickerHost'
import { PopupMoveRecommendations } from './PopupMoveRecommendations'
import type { PopupFolderPickerState } from './PopupViewModels'

const folderSearchShellClass = [
  'flex h-[38px] min-w-0 shrink-0 items-center gap-1.5 py-0 pl-3 pr-2 text-ds-text-primary',
  'transition-colors duration-ds-fast ease-ds-standard'
].join(' ')
const pickerGroupClass =
  'popup-folder-picker-group relative flex min-h-0 flex-col overflow-hidden rounded-ds-menu border border-ds-border-subtle bg-ds-app'
const pickerSearchClass =
  'border-b border-ds-border-subtle hover:border-ds-border-hover focus-within:border-ds-focus'
const folderSearchIconClass =
  'pointer-events-none flex-none text-ds-text-muted transition-colors duration-ds-fast ease-ds-standard'
const folderSearchInputClass =
  'min-w-0 flex-auto self-stretch border-0 bg-transparent pl-1 pr-0.5 py-0 text-sm leading-[1.4] text-ds-text-primary outline-none placeholder:text-ds-text-muted [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:hidden [&::-webkit-search-decoration]:appearance-none'
const modalButtonBaseClass = [
  'popup-modal-action inline-flex min-h-[34px] min-w-[88px] items-center justify-center gap-2 rounded-ds-sm border px-3 py-2 text-center text-xs font-semibold leading-none shadow-none',
  'transition-[border-color,background-color,color,scale] duration-ds-fast ease-ds-standard',
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:outline-offset-2',
  'active:scale-[0.985]',
  'disabled:pointer-events-none disabled:opacity-50 data-[disabled]:pointer-events-none data-[disabled]:opacity-50'
].join(' ')
const modalSecondaryButtonClass = [
  modalButtonBaseClass,
  'border-ds-border-subtle bg-ds-hover text-ds-text-primary',
  'hover:bg-ds-active hover:text-ds-text-primary',
  'focus-visible:bg-ds-active focus-visible:text-ds-text-primary'
].join(' ')
const modalPrimaryButtonClass = [
  modalButtonBaseClass,
  'border-transparent bg-ds-accent text-ds-accent-contrast',
  'hover:bg-ds-accent-hover hover:text-ds-accent-contrast',
  'focus-visible:bg-ds-accent-hover focus-visible:text-ds-accent-contrast'
].join(' ')
const modalDangerButtonClass = [
  modalButtonBaseClass,
  'border-ds-danger/45 bg-ds-danger-soft text-ds-danger-text',
  'hover:border-ds-danger hover:bg-ds-danger/25 hover:text-ds-danger-text',
  'focus-visible:border-ds-danger focus-visible:bg-ds-danger/25 focus-visible:text-ds-danger-text'
].join(' ')
const modalCompactButtonClass =
  cx(modalSecondaryButtonClass, 'min-h-[30px] min-w-0 flex-none px-2.5 py-0 text-xs')
const modalErrorActionButtonClass = [
  'inline-flex min-h-[26px] max-h-[30px] shrink-0 items-center justify-center whitespace-nowrap rounded-ds-sm border border-ds-danger/45 bg-ds-danger-soft px-2 py-1 text-center text-xs font-semibold leading-none text-ds-danger-text shadow-none',
  'transition-[border-color,background-color,color,scale] duration-ds-fast ease-ds-standard',
  'hover:border-ds-danger hover:bg-ds-danger/25 hover:text-ds-danger-text',
  'focus-visible:border-ds-danger focus-visible:bg-ds-danger/25 focus-visible:text-ds-danger-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:outline-offset-2',
  'active:scale-[0.985] motion-reduce:active:scale-100',
  'disabled:pointer-events-none disabled:opacity-50 data-[disabled]:pointer-events-none data-[disabled]:opacity-50'
].join(' ')
const modalCloseButtonClass = [
  'inline-flex size-8 shrink-0 items-center justify-center rounded-ds-sm border-0 bg-transparent p-0 text-ds-text-secondary shadow-none',
  'transition-[border-color,background-color,color,scale] duration-ds-fast ease-ds-standard',
  'hover:border-ds-border-hover hover:bg-ds-hover hover:text-ds-text-primary',
  'focus-visible:border-ds-border-hover focus-visible:bg-ds-hover focus-visible:text-ds-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:outline-offset-2',
  'active:scale-[var(--ds-press-scale)] motion-reduce:active:scale-100',
  'disabled:pointer-events-none disabled:opacity-50 data-[disabled]:pointer-events-none data-[disabled]:opacity-50'
].join(' ')
const modalFormClass = 'flex flex-col gap-3'
const modalFieldClass = 'flex flex-col gap-1.5'
const modalLabelClass = 'text-xs font-medium leading-tight text-ds-text-secondary'
const modalInputClass = [
  'min-h-[38px] w-full rounded-ds-sm border border-ds-border-subtle bg-ds-app px-3 text-[13px] leading-normal text-ds-text-primary outline-none',
  'transition-[border-color,background-color] duration-ds-fast ease-ds-standard',
  'placeholder:text-ds-text-muted',
  'hover:border-ds-border-hover focus:border-ds-focus',
  'disabled:opacity-50 data-[disabled]:opacity-50'
].join(' ')
const modalHeaderClass = 'flex shrink-0 items-center justify-between gap-2.5'
const modalHeaderCompactClass = cx(modalHeaderClass, 'items-start')
const modalHeaderCopyClass = 'min-w-0'
const modalTitleClass =
  'm-0 flex min-w-0 items-center gap-2.5 text-base font-semibold leading-tight text-ds-text-primary'
const modalEyebrowClass =
  'm-0 text-xs font-medium leading-4 text-ds-text-secondary'
const modalBookmarkCardClass =
  'relative flex min-w-0 flex-col gap-1'
const modalCardLabelClass =
  'm-0 text-xs leading-[1.35] tracking-[0.01em] text-ds-text-muted'
const modalCardTitleClass =
  'm-0 min-w-0 break-words text-xs font-semibold leading-[1.35] text-ds-text-primary'
const modalCardPathClass =
  'm-0 min-w-0 [overflow-wrap:anywhere] text-xs leading-[1.35] tracking-[0.01em] text-ds-text-muted'
const modalCardPathChangedClass = 'text-ds-text-secondary'
const modalPathRowClass = 'flex items-center gap-2'
const modalAiSetupPromptClass = [
  'grid grid-cols-[auto_minmax(0,1fr)] items-start gap-2',
  '[&_.ai-setup-prompt-copy]:grid [&_.ai-setup-prompt-copy]:gap-1',
  '[&_.ai-setup-prompt-icon]:inline-flex [&_.ai-setup-prompt-icon]:h-[26px] [&_.ai-setup-prompt-icon]:w-[26px] [&_.ai-setup-prompt-icon]:items-center [&_.ai-setup-prompt-icon]:justify-center',
  '[&_.ai-setup-prompt-icon]:rounded-ds-sm [&_.ai-setup-prompt-icon]:border [&_.ai-setup-prompt-icon]:border-ds-border [&_.ai-setup-prompt-icon]:bg-ds-text-primary/[0.04] [&_.ai-setup-prompt-icon]:text-ds-text-secondary'
].join(' ')
const modalNoteClass = 'm-0 text-[13px] leading-[1.55] text-ds-text-secondary'
const modalActionsClass = 'flex min-h-9 items-center justify-between gap-2.5'
const modalStackClass =
  'relative grid h-full max-h-full min-h-0 w-full min-w-0 place-items-center overflow-hidden p-4 outline-none'
const modalDismissLayerClass =
  'absolute inset-0 z-0 block cursor-default border-0 bg-transparent'
const modalCardShellClass = [
  'ds-modal-surface relative z-[1] flex min-h-0 min-w-0 flex-col gap-3 overflow-hidden rounded-ds-modal ds-inset-card text-ds-text-primary outline-none',
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:outline-offset-2'
].join(' ')
const modalStandardCardClass = cx(
  modalCardShellClass,
  'w-[min(398px,calc(100cqw_-_28px),calc(100vw_-_28px))] max-w-[398px] max-h-[calc(100%_-_28px)]'
)
const modalSmallCardClass = cx(
  modalCardShellClass,
  'w-[min(398px,calc(100cqw_-_28px),calc(100vw_-_28px))] max-w-[360px] max-h-[calc(100%_-_28px)]'
)
const modalSaveCardClass = cx(
  modalCardShellClass,
  'h-[min(488px,100%)] w-full max-w-[544px]'
)
const modalMoveCardClass = cx(modalCardShellClass, 'h-[min(524px,100%)] w-full max-w-[544px]')
const modalListClass = [
  'ds-scrollbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain border-0 bg-transparent p-1',
  '[scrollbar-gutter:stable]'
].join(' ')
const modalCompactListClass = cx(modalListClass, 'max-h-[170px]')
const editFolderPickerClass = 'edit-folder-picker flex min-h-0 flex-col'
const modalEditCardClass = cx(modalCardShellClass, 'popup-edit-modal w-full max-w-[480px] max-h-full')
const modalEditFormClass = 'popup-edit-form ds-scrollbar flex min-h-0 flex-col gap-2 overflow-y-auto overscroll-contain pb-1'
const modalEditInlineFieldClass = 'grid grid-cols-[36px_minmax(0,1fr)] items-center gap-2'
const modalEditTopFieldClass = 'grid grid-cols-[36px_minmax(0,1fr)] items-start gap-2'
const modalEditCompactInputClass = [
  'h-9 min-h-9 w-full rounded-ds-sm border border-ds-border-subtle bg-ds-app px-2.5 text-[13px] leading-normal text-ds-text-primary outline-none',
  'transition-[border-color,background-color] duration-ds-fast ease-ds-standard',
  'placeholder:text-ds-text-muted',
  'hover:border-ds-border-hover focus:border-ds-focus',
  'disabled:opacity-50 data-[disabled]:opacity-50'
].join(' ')
const modalTagFieldBoxClass = [
  'ds-scrollbar flex min-h-9 max-h-[58px] w-full flex-wrap items-center gap-1 overflow-y-auto rounded-ds-sm border border-ds-border-subtle bg-ds-app px-2 py-1 text-ds-text-primary',
  'transition-[border-color,background-color] duration-ds-fast ease-ds-standard',
  'hover:border-ds-border-hover focus-within:border-ds-focus'
].join(' ')
const modalTagInlineInputClass =
  'min-w-[88px] flex-1 border-0 bg-transparent px-0.5 py-0.5 text-[13px] leading-[1.35] text-ds-text-primary outline-none placeholder:text-ds-text-muted disabled:opacity-50'
const modalTagChipClass =
  'inline-flex max-w-full items-center gap-1 rounded-full border border-ds-border bg-ds-surface-3 py-0.5 pl-2 pr-1 text-xs font-medium leading-tight text-ds-text-primary'
const modalTagChipRemoveClass = [
  'inline-flex size-4 shrink-0 items-center justify-center rounded-full border-0 bg-transparent p-0 text-ds-text-muted',
  'transition-colors duration-ds-fast ease-ds-standard',
  'hover:bg-ds-active hover:text-ds-text-primary',
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:outline-offset-1',
  'disabled:pointer-events-none disabled:opacity-45'
].join(' ')
const modalTagSuggestionClass = [
  'inline-flex max-w-full items-center gap-1 rounded-full border border-ds-border bg-ds-surface-2 px-2 py-0.5 text-xs font-medium leading-tight text-ds-text-secondary',
  'transition-[border-color,background-color,color] duration-ds-fast ease-ds-standard',
  'hover:border-ds-border-hover hover:bg-ds-hover hover:text-ds-text-primary',
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:outline-offset-1',
  'disabled:pointer-events-none disabled:opacity-45'
].join(' ')
const modalTagSuggestionSelectedClass =
  'border-ds-accent/55 bg-ds-accent-soft text-ds-text-primary hover:border-ds-accent hover:bg-ds-accent-soft hover:text-ds-text-primary'
const EDIT_TAG_CANDIDATES_LIST_ID = 'edit-tag-candidates-listbox'
const modalTagCandidatesPopupClass =
  'popup-tag-candidates ds-popover-surface grid w-[var(--anchor-width)] max-w-[calc(100vw_-_24px)] gap-1 rounded-ds-menu ds-inset-menu text-ds-text-primary outline-none'
const modalTagCandidatesListClass =
  'curator-menu-has-highlight ds-scrollbar relative grid max-h-[min(196px,calc(var(--available-height,220px)_-_16px))] gap-0.5 overflow-x-hidden overflow-y-auto'
const modalTagCandidateOptionClass = [
  'popup-tag-candidate-option relative z-[1] flex h-[30px] w-full min-w-0 cursor-pointer items-center gap-2 rounded-ds-sm border-0 bg-transparent px-2 text-left text-xs text-ds-text-primary outline-none',
  'transition-colors duration-ds-fast ease-ds-standard',
  'data-[highlighted=true]:bg-ds-hover disabled:cursor-default disabled:opacity-45'
].join(' ')
const modalEditFolderBarClass =
  'relative flex min-h-[34px] items-center gap-2'

function ModalHeading({ id, icon, children }: { id: string; icon: IconName; children: string }) {
  return (
    <h2 id={id} className={modalTitleClass}>
      <Icon name={icon} size={17} className="shrink-0 text-ds-text-secondary" aria-hidden="true" />
      {children}
    </h2>
  )
}

const POPUP_MODAL_SOURCE_SELECTOR =
  '.popup-main-row, .popup-folder-row, .popup-sync-page, #popup-selection-dock, button'

function resolvePopupModalSourceElement(candidate: EventTarget | null): HTMLElement | null {
  if (!(candidate instanceof Element)) return null
  if (candidate.closest('#modal-backdrop, [role="menu"], [role="dialog"]')) return null
  const matched = candidate.closest<HTMLElement>(POPUP_MODAL_SOURCE_SELECTOR)
  if (!matched || !matched.closest('#popup-root')) return null
  return matched
}

function findFallbackPopupModalSource(): HTMLElement | null {
  if (typeof document === 'undefined') return null
  const active = resolvePopupModalSourceElement(document.activeElement)
  if (active) return active
  return document.querySelector<HTMLElement>('#popup-root .popup-main-row[data-active="true"]')
}

function isRectInViewport(rect: BoxRect | null): rect is BoxRect {
  if (!rect || rect.width <= 0 || rect.height <= 0) return false
  return (
    rect.top + rect.height > 0 &&
    rect.top < window.innerHeight &&
    rect.left + rect.width > 0 &&
    rect.left < window.innerWidth
  )
}

export function PopupModalsHost({ sourceElement = null, closeDuration }: {
  sourceElement?: HTMLElement | null
  closeDuration: number
}) {
  const liveState = usePopupModalsView()
  const lastOpenStateRef = useRef(liveState)
  const state = liveState.open ? liveState : lastOpenStateRef.current
  const previousActiveRef = useRef<string | null>(null)
  const modalStackRef = useRef<HTMLDivElement | null>(null)
  const [popoverContainer, setPopoverContainer] = useState<HTMLDivElement | null>(null)
  const lastSourceElementRef = useRef<HTMLElement | null>(null)
  const activeSourceRef = useRef<{ element: HTMLElement | null; pointer: AnchorPoint | null } | null>(null)
  const activeAnchorRef = useRef<PopupDialogAnchor | null>(null)
  const wasOpenRef = useRef(false)
  const dialogTransitionRef = useRef<AnchoredDialogTransitionHandle | null>(null)
  const pendingFrameRef = useRef<number | null>(null)
  const canceledTokenRef = useRef(0)
  const liveEditOpen = liveState.open && liveState.edit.open
  const [editSession, setEditSession] = useState(() => ({ open: liveEditOpen, key: 0 }))
  if (editSession.open !== liveEditOpen) {
    setEditSession({
      open: liveEditOpen,
      key: liveEditOpen ? editSession.key + 1 : editSession.key
    })
  }
  const moveSearchRef = useRef<HTMLInputElement | null>(null)
  const smartFolderTitleRef = useRef<HTMLInputElement | null>(null)
  const smartFolderSearchRef = useRef<HTMLInputElement | null>(null)
  const aiProviderSettingsRef = useRef<HTMLButtonElement | null>(null)
  const editTitleRef = useRef<HTMLInputElement | null>(null)
  const editFolderSearchRef = useRef<HTMLInputElement | null>(null)
  const folderTitleRef = useRef<HTMLInputElement | null>(null)
  const folderCancelRef = useRef<HTMLButtonElement | null>(null)
  const batchTagInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    const recordSource = (event: Event) => {
      const source = resolvePopupModalSourceElement(event.target)
      if (source) {
        lastSourceElementRef.current = source
      }
    }
    document.addEventListener('pointerdown', recordSource, true)
    document.addEventListener('contextmenu', recordSource, true)
    document.addEventListener('keydown', recordSource, true)
    return () => {
      document.removeEventListener('pointerdown', recordSource, true)
      document.removeEventListener('contextmenu', recordSource, true)
      document.removeEventListener('keydown', recordSource, true)
      canceledTokenRef.current += 1
      if (pendingFrameRef.current !== null) {
        window.cancelAnimationFrame(pendingFrameRef.current)
        pendingFrameRef.current = null
      }
      dialogTransitionRef.current?.cancel()
      dialogTransitionRef.current = null
    }
  }, [])

  useLayoutEffect(() => {
    if (liveState.open) {
      lastOpenStateRef.current = liveState
    }
  }, [liveState])

  useLayoutEffect(() => {
    const wasOpen = wasOpenRef.current
    wasOpenRef.current = liveState.open
    if (wasOpen === liveState.open) return

    const stack = modalStackRef.current
    const hostPanel = stack?.closest<HTMLElement>('.popup-modal-host-panel') ?? null
    const card = stack?.querySelector<HTMLElement>('section') ?? null
    const runToken = ++canceledTokenRef.current

    if (pendingFrameRef.current !== null) {
      window.cancelAnimationFrame(pendingFrameRef.current)
      pendingFrameRef.current = null
    }

    // Capture live mid-flight transform/opacity before cancelling any active
    // transition so rapid open/close interruption takes over without a jump.
    const interruptedSnapshot: AnchoredDialogSnapshot | null =
      dialogTransitionRef.current?.getCurrentSnapshot() ?? null
    dialogTransitionRef.current?.cancel()
    dialogTransitionRef.current = null

    if (card) {
      card.style.visibility = ''
    }

    const reduced = prefersReducedMotion()
    const keyboard = isKeyboardMotionInput()
    const isNarrow = typeof window !== 'undefined' && window.innerWidth <= 560

    if (liveState.open && !wasOpen) {
      const sourceEl =
        (sourceElement?.isConnected ? sourceElement : null) ??
        (lastSourceElementRef.current?.isConnected ? lastSourceElementRef.current : null) ??
        findFallbackPopupModalSource()
      const recentPointer = keyboard ? null : getRecentPointerAnchor()
      const pointerPoint =
        recentPointer &&
        recentPointer.x >= 0 &&
        recentPointer.x <= window.innerWidth &&
        recentPointer.y >= 0 &&
        recentPointer.y <= window.innerHeight
          ? recentPointer
          : null
      activeSourceRef.current = { element: sourceEl, pointer: pointerPoint }

      if (reduced || !card || typeof card.animate !== 'function') {
        activeAnchorRef.current = null
        return
      }

      const openDuration = keyboard ? 140 : isNarrow ? 290 : 270
      const openOpacityDuration = keyboard ? 85 : isNarrow ? 130 : 120
      hostPanel?.style.setProperty('--popup-modal-open-dur', `${openDuration}ms`)

      const launchOpen = (): boolean => {
        if (runToken !== canceledTokenRef.current || !card.isConnected) return true
        const targetRect = readBoxRect(card)
        if (!targetRect || targetRect.width <= 0 || targetRect.height <= 0) return false
        card.style.visibility = ''

        const sourceRect = readBoxRect(activeSourceRef.current?.element)
        const triggerBox = isRectInViewport(sourceRect) ? sourceRect : null
        const anchor = computePopupDialogAnchor(
          targetRect,
          triggerBox,
          activeSourceRef.current?.pointer ?? null
        )
        activeAnchorRef.current = anchor

        const startScale = keyboard ? 0.96 : (anchor.hasAnchor ? 0.9 : 0.94)
        const handle = animateAnchoredDialog({
          card,
          direction: 'open',
          origin: anchor.origin,
          offsetX: anchor.enterX,
          offsetY: anchor.enterY,
          scale: startScale,
          duration: openDuration,
          opacityDuration: openOpacityDuration,
          keyboard,
          fromSnapshot: interruptedSnapshot,
          onFinish: () => {
            if (dialogTransitionRef.current === handle) {
              dialogTransitionRef.current = null
            }
          }
        })
        dialogTransitionRef.current = handle
        return true
      }

      if (!launchOpen()) {
        card.style.visibility = 'hidden'
        queueMicrotask(() => {
          if (!launchOpen() && runToken === canceledTokenRef.current) {
            pendingFrameRef.current = window.requestAnimationFrame(() => {
              pendingFrameRef.current = null
              if (!launchOpen() && card.isConnected) {
                card.style.visibility = ''
              }
            })
          }
        })
      }
      return
    }

    if (!liveState.open && wasOpen) {
      if (!closeDuration || !card || typeof card.animate !== 'function') {
        return
      }

      const closeOpacityDuration = keyboard ? 90 : isNarrow ? 150 : 135

      const currentCardRect = readBoxRect(card)
      const source = activeSourceRef.current
      const liveSourceRect = source?.element?.isConnected ? readBoxRect(source.element) : null
      const liveTriggerBox = isRectInViewport(liveSourceRect) ? liveSourceRect : null
      const anchor =
        currentCardRect && currentCardRect.width > 0 && currentCardRect.height > 0 && !interruptedSnapshot
          ? computePopupDialogAnchor(currentCardRect, liveTriggerBox, source?.pointer ?? null)
          : activeAnchorRef.current ?? {
              origin: '50% 50%',
              enterX: 0,
              enterY: 10,
              exitX: 0,
              exitY: 6,
              hasAnchor: false
            }

      const endScale = keyboard ? 0.97 : (anchor.hasAnchor ? 0.93 : 0.96)
      const handle = animateAnchoredDialog({
        card,
        direction: 'close',
        origin: anchor.origin,
        offsetX: anchor.exitX,
        offsetY: anchor.exitY,
        scale: endScale,
        duration: closeDuration,
        opacityDuration: closeOpacityDuration,
        keyboard,
        fromSnapshot: interruptedSnapshot,
        onFinish: () => {
          if (dialogTransitionRef.current === handle) {
            dialogTransitionRef.current = null
          }
        }
      })
      dialogTransitionRef.current = handle
    }
  }, [liveState.open, sourceElement, closeDuration])

  useEffect(() => {
    if (!liveState.open) {
      previousActiveRef.current = null
      return
    }

    const activeKey = liveState.active === 'folder'
      ? `folder:${liveState.folder.mode || ''}`
      : liveState.active
    if (activeKey !== previousActiveRef.current) {
      previousActiveRef.current = activeKey
      focusInitialModalControl(liveState.active, liveState.folder.mode, {
        aiProviderSettingsRef,
        batchTagInputRef,
        editTitleRef,
        folderCancelRef,
        folderTitleRef,
        moveSearchRef,
        smartFolderTitleRef
      })
    }

  }, [liveState.open, liveState.active, liveState.folder.mode])

  return (
    <div
      ref={modalStackRef}
      className={modalStackClass}
    >
      <Button
        className={modalDismissLayerClass}
        type="button"
        aria-label="关闭弹窗"
        disabled={
          (state.smartFolder.open && state.smartFolder.saving) ||
          (state.folder.open && state.folder.saving) ||
          (state.move.open && state.move.busy) ||
          (state.batchTag.open && state.batchTag.saving) ||
          (state.edit.open && state.edit.closeDisabled)
        }
        onClick={() => dispatchPopupModalAction('close')}
        unstyled
      />
      {state.move.open ? <MoveBookmarkModal searchRef={moveSearchRef} view={state.move} /> : null}
      {state.folder.open ? <FolderDialogModal cancelRef={folderCancelRef} titleRef={folderTitleRef} view={state.folder} /> : null}
      {state.smartFolder.open ? <SmartFolderModal titleRef={smartFolderTitleRef} searchRef={smartFolderSearchRef} view={state.smartFolder} /> : null}
      {state.aiProvider.open ? <AiProviderPromptModal settingsButtonRef={aiProviderSettingsRef} /> : null}
      {state.batchTag.open ? <BatchTagModal inputRef={batchTagInputRef} view={state.batchTag} /> : null}
      {state.edit.open ? (
        <EditBookmarkModal
          key={editSession.key}
          folderSearchRef={editFolderSearchRef}
          modalOpen={liveEditOpen}
          popoverContainer={popoverContainer}
          titleRef={editTitleRef}
          view={state.edit}
        />
      ) : null}
      <div ref={setPopoverContainer} className="pointer-events-none absolute inset-0 z-30" />
    </div>
  )
}

function PopupModalFeedback({
  id = 'popup-modal-error',
  message = '',
  className = '',
  inline = false,
  overlay = false
}: {
  id?: string
  message?: string
  className?: string
  inline?: boolean
  overlay?: boolean
}) {
  const { error, errorAction } = usePopupModalsView()
  const text = message || error
  if (!text) return null
  const activeAction = !message && errorAction ? errorAction : null
  const actionButton = activeAction ? (
    <Button
      id="popup-modal-error-action"
      className={modalErrorActionButtonClass}
      type="button"
      disabled={Boolean(activeAction.disabled)}
      onClick={() => dispatchPopupModalAction('modal-error-action')}
      unstyled
    >
      {activeAction.label}
    </Button>
  ) : null
  if (inline) {
    if (actionButton) {
      return (
        <div className={cx('flex max-h-[34px] min-w-0 items-center gap-2', className)}>
          <StatusMessage
            id={id}
            tone="error"
            style={{ blockSize: 'auto', maxBlockSize: '34px' }}
            className="m-0 min-w-0 flex-1 text-xs leading-[1.4]"
          >
            {text}
          </StatusMessage>
          {actionButton}
        </div>
      )
    }
    return (
      <StatusMessage
        id={id}
        tone="error"
        style={{ blockSize: 'auto', maxBlockSize: '34px' }}
        className={cx('m-0 min-w-0 text-xs leading-[1.4]', className)}
      >
        {text}
      </StatusMessage>
    )
  }
  if (overlay) {
    return (
      <div
        className={cx(
          'absolute inset-x-0 bottom-0 z-[2] rounded-b-ds-sm border-t border-ds-danger/35 bg-[color-mix(in_srgb,var(--ds-danger)_14%,var(--ds-surface-1))] px-3 py-2 shadow-[var(--ds-shadow-bar-top)]',
          className
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <StatusMessage
            id={id}
            tone="error"
            style={{ blockSize: 'auto', maxBlockSize: 'calc(3 * 1lh)' }}
            className="m-0 min-w-0 flex-1 text-xs leading-normal"
          >
            {text}
          </StatusMessage>
          {actionButton}
        </div>
      </div>
    )
  }
  if (actionButton) {
    return (
      <div className={cx('flex min-w-0 shrink-0 items-center gap-2', className)}>
        <StatusMessage
          id={id}
          tone="error"
          style={{ blockSize: 'auto', maxBlockSize: 'calc(3 * 1lh)' }}
          className="m-0 min-w-0 flex-1 text-xs leading-normal"
        >
          {text}
        </StatusMessage>
        {actionButton}
      </div>
    )
  }
  return (
    <StatusMessage
      id={id}
      tone="error"
      style={{ blockSize: 'auto', maxBlockSize: 'calc(3 * 1lh)' }}
      className={cx('m-0 shrink-0 text-xs leading-normal', className)}
    >
      {text}
    </StatusMessage>
  )
}

function FolderSearch({
  inputRef,
  className,
  htmlFor,
  inputId,
  placeholder,
  label,
  mode,
  controls,
  value,
  action,
  disabled = false
}: {
  action: string
  className?: string
  controls: string
  disabled?: boolean
  htmlFor: string
  inputId: string
  inputRef?: RefObject<HTMLInputElement | null>
  label: string
  mode: PopupFolderPickerState['mode']
  placeholder: string
  value: string
}) {
  return (
    <label className={cx(folderSearchShellClass, className)} htmlFor={htmlFor}>
      <Icon name="Search" className={folderSearchIconClass} size={16} aria-hidden="true" />
      <Input
        ref={inputRef}
        id={inputId}
        className={folderSearchInputClass}
        type="text"
        role="searchbox"
        spellCheck={false}
        autoComplete="off"
        placeholder={placeholder}
        aria-label={label}
        aria-controls={controls}
        value={value}
        disabled={disabled}
        onValueChange={(nextValue) => dispatchPopupModalAction(action, nextValue)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
            return
          }
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
            return
          }

          const list = document.getElementById(controls)
          // In a modal, ↑/↓ always enter the list from the nearest edge, so
          // the key does not depend on the current query contents.
          const edge = event.key === 'ArrowUp' ? 'last' : 'first'
          if (focusFolderPickerEdge(list, mode, edge)) {
            event.preventDefault()
          }
        }}
        unstyled
      />
    </label>
  )
}

function MoveBookmarkModal({
  searchRef,
  view
}: {
  searchRef: RefObject<HTMLInputElement | null>
  view: PopupModalsView['move']
}) {
  const { error } = usePopupModalsView()
  const createInputRef = useRef<HTMLInputElement | null>(null)
  const previousCreateOpenRef = useRef(view.createOpen)

  useEffect(() => {
    const wasOpen = previousCreateOpenRef.current
    previousCreateOpenRef.current = view.createOpen
    if (!wasOpen && view.createOpen) {
      const input = createInputRef.current
      if (input) {
        input.focus({ preventScroll: true })
        if (input.value) {
          input.select()
        }
      }
    } else if (wasOpen && !view.createOpen && view.open) {
      searchRef.current?.focus({ preventScroll: true })
    }
  }, [searchRef, view.createOpen, view.open])

  return (
    <section id="move-modal" className={modalMoveCardClass} aria-labelledby="move-modal-title" tabIndex={-1}>
      <header className={modalHeaderClass}>
        <div className={modalHeaderCopyClass}>
          <ModalHeading id="move-modal-title" icon="Move">{view.heading || '移动书签'}</ModalHeading>
        </div>
        <Button id="close-move-modal" className={modalCloseButtonClass} type="button" aria-label="关闭移动面板" disabled={view.busy} onClick={() => dispatchPopupModalAction('close')} unstyled>
          <Icon name="X" size={16} aria-hidden="true" />
        </Button>
      </header>
      <div className={modalBookmarkCardClass}>
        <p className={modalCardLabelClass}>{view.cardLabel || '当前书签'}</p>
        <p id="move-bookmark-title" className={cx(modalCardTitleClass, 'truncate')} title={view.title}>{view.title}</p>
        <p id="move-bookmark-path" className={cx(modalCardPathClass, 'truncate')} title={view.path}>{view.path}</p>
      </div>
      {view.createOpen ? (
        <div id="move-inline-create" className="flex shrink-0 flex-col gap-2">
          <div className="flex items-center gap-2">
            <Input
              ref={createInputRef}
              id="move-inline-create-input"
              className={cx(modalInputClass, 'min-w-0 flex-1')}
              type="text"
              maxLength={180}
              spellCheck={false}
              autoComplete="off"
              placeholder="新文件夹名称"
              aria-label="新文件夹名称"
              value={view.createTitle}
              disabled={view.createSaving}
              onValueChange={(nextValue) => dispatchPopupModalAction('move-create-title-change', nextValue)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
                if (event.key === 'Enter') {
                  event.preventDefault()
                  if (!view.createSaveDisabled) {
                    dispatchPopupModalAction('move-create-submit')
                  }
                }
              }}
              unstyled
            />
            <Button
              id="move-inline-create-submit"
              className={cx(modalPrimaryButtonClass, 'min-h-[34px] min-w-0 shrink-0 px-3')}
              type="button"
              disabled={view.createSaveDisabled}
              onClick={() => dispatchPopupModalAction('move-create-submit')}
              unstyled
            >
              <StableLabel
                text={view.createSaving ? '移入中…' : '创建并移入'}
                reserve={['创建并移入', '移入中…']}
              />
            </Button>
            <Button
              id="move-inline-create-cancel"
              className={modalCloseButtonClass}
              type="button"
              aria-label="取消新建文件夹"
              disabled={view.createSaving}
              onClick={() => dispatchPopupModalAction('move-create-close')}
              unstyled
            >
              <Icon name="X" size={15} aria-hidden="true" />
            </Button>
          </div>
          <div className="grid min-w-0 items-center">
            <div
              className={cx(
                'col-start-1 row-start-1 flex min-w-0 items-center gap-1.5 text-xs text-ds-text-secondary transition-[opacity,visibility] [transition-behavior:allow-discrete] duration-ds-fast ease-ds-standard motion-reduce:transition-none',
                view.createError ? 'invisible opacity-0 pointer-events-none' : 'opacity-100'
              )}
              aria-hidden={Boolean(view.createError) || undefined}
            >
              <Icon name="FolderOpen" size={13} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
              <span id="move-inline-create-parent-path" className="min-w-0 truncate">{view.createParentPath}</span>
            </div>
            {view.createError ? (
              <div className="col-start-1 row-start-1 min-w-0">
                <StatusMessage
                  id="move-inline-create-error"
                  tone="error"
                  lines={1}
                  className="m-0 min-w-0 text-xs leading-4"
                >
                  {view.createError}
                </StatusMessage>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
      <div className={cx(pickerGroupClass, 'flex-1')}>
        <div className={cx(pickerSearchClass, 'flex shrink-0 items-center gap-2')}>
          <FolderSearch
            inputRef={searchRef}
            className="flex-1"
            htmlFor="move-search-input"
            inputId="move-search-input"
            placeholder={view.createOpen ? '搜索上级文件夹' : '搜索目标文件夹'}
            label={view.createOpen ? '搜索新建位置的上级文件夹' : '搜索移动目标文件夹'}
            mode="move"
            controls="move-folder-list"
            value={view.query}
            action="move-query-change"
            disabled={view.busy}
          />
          {!view.createOpen ? (
            <Button
              id="move-inline-create-toggle"
              className={cx(modalCompactButtonClass, 'mr-1')}
              type="button"
              title="新建文件夹并移入"
              disabled={view.busy}
              onClick={() => dispatchPopupModalAction('move-create-open')}
              unstyled
            >
              <Icon name="FolderPlus" size={14} aria-hidden="true" />
              <span>新建</span>
            </Button>
          ) : null}
        </div>
        <PopupMoveRecommendations
          visible={!view.createOpen && !view.query.trim()}
          busy={view.busy}
          items={view.recommendations}
          onSelect={(folderId) => dispatchPopupFolderPickerAction({ action: 'select', folderId, mode: 'move' })}
        />
        <PopupFolderPickerHost id="move-folder-list" className={cx(modalListClass, error && 'pb-14')} mode="move" />
        <PopupModalFeedback overlay />
      </div>
    </section>
  )
}

function FolderDialogModal({
  cancelRef,
  titleRef,
  view
}: {
  cancelRef: RefObject<HTMLButtonElement | null>
  titleRef: RefObject<HTMLInputElement | null>
  view: PopupModalsView['folder']
}) {
  const modalRef = useRef<HTMLElement | null>(null)
  const surfaceRef = useRef<HTMLDivElement | null>(null)
  const upperRef = useRef<HTMLDivElement | null>(null)
  const lowerRef = useRef<HTMLDivElement | null>(null)
  const pickerSlotRef = useRef<HTMLDivElement | null>(null)
  const parentSearchRef = useRef<HTMLInputElement | null>(null)
  const resizeHandleRef = useRef<VerticalCardResizeHandle | null>(null)
  const reducedFadeRef = useRef<Animation | null>(null)
  const closedMetricsRef = useRef<VerticalCardResizeMetrics | null>(null)
  const previousPickerOpenRef = useRef(view.parentPickerOpen)
  const isDelete = view.mode === 'delete'
  const isCreate = view.mode === 'create'
  const heading = isDelete ? '删除文件夹' : isCreate ? '新建文件夹' : '重命名文件夹'
  const deleteSummary = view.bookmarkCount > 0 && view.subfolderCount > 0
    ? `${view.subfolderCount} 个子文件夹 · ${view.bookmarkCount} 个书签 · 书签进回收站，可撤销`
    : view.bookmarkCount > 0
      ? `${view.bookmarkCount} 个书签 · 书签进回收站，可撤销`
      : view.subfolderCount > 0
        ? `${view.subfolderCount} 个空子文件夹 · 可撤销`
        : '空文件夹 · 可撤销'

  const effectivePickerOpen = isCreate && view.open && view.parentPickerOpen
  const [pickerState, setPickerState] = useState(() => ({
    lastOpen: effectivePickerOpen,
    closing: false
  }))
  if (pickerState.lastOpen !== effectivePickerOpen) {
    setPickerState({
      lastOpen: effectivePickerOpen,
      closing: !effectivePickerOpen && isCreate && view.open
    })
  }
  const renderPicker = isCreate && (effectivePickerOpen || pickerState.closing)

  useEffect(() => () => {
    resizeHandleRef.current?.cancel()
    resizeHandleRef.current = null
    reducedFadeRef.current?.cancel()
    reducedFadeRef.current = null
  }, [])

  useLayoutEffect(() => {
    const modal = modalRef.current
    const surface = surfaceRef.current
    const upper = upperRef.current
    const lower = lowerRef.current
    const picker = pickerSlotRef.current
    const wasOpen = previousPickerOpenRef.current
    previousPickerOpenRef.current = effectivePickerOpen

    if (!isCreate || !view.open) {
      resizeHandleRef.current?.cancel()
      resizeHandleRef.current = null
      reducedFadeRef.current?.cancel()
      reducedFadeRef.current = null
      closedMetricsRef.current = null
      return
    }

    if (!effectivePickerOpen && !pickerState.closing) {
      if (
        modal &&
        upper &&
        lower &&
        !modal.hasAttribute('data-morph-animating') &&
        !modal.hasAttribute('data-dialog-animating')
      ) {
        const cardRect = readBoxRect(modal)
        const upperRect = readBoxRect(upper)
        const lowerRect = readBoxRect(lower)
        if (cardRect && upperRect && lowerRect) {
          closedMetricsRef.current = {
            cardRect,
            upperTop: upperRect.top,
            lowerTop: lowerRect.top
          }
        }
      }
      return
    }

    if (!modal || !surface || !upper || !lower || !picker) {
      if (pickerState.closing) {
        setPickerState((prev) => (prev.closing ? { ...prev, closing: false } : prev))
      }
      return
    }

    if (wasOpen === effectivePickerOpen) return

    const liveMetrics = resizeHandleRef.current?.getCurrentMetrics() ?? null
    resizeHandleRef.current?.cancel()
    resizeHandleRef.current = null
    reducedFadeRef.current?.cancel()
    reducedFadeRef.current = null

    const reduced = prefersReducedMotion()
    const keyboard = isKeyboardMotionInput()
    const isNarrow = typeof window !== 'undefined' && window.innerWidth <= 560

    if (reduced) {
      if (effectivePickerOpen) {
        if (typeof picker.animate === 'function') {
          reducedFadeRef.current = picker.animate(
            [{ opacity: 0 }, { opacity: 1 }],
            { duration: REDUCED_MOTION_FADE_MS, easing: 'linear' }
          )
        }
      } else if (pickerState.closing) {
        if (typeof picker.animate === 'function') {
          const anim = picker.animate(
            [{ opacity: 1 }, { opacity: 0 }],
            { duration: REDUCED_MOTION_FADE_MS, easing: 'linear', fill: 'forwards' }
          )
          anim.onfinish = () => {
            if (reducedFadeRef.current === anim) {
              reducedFadeRef.current = null
            }
            setPickerState((prev) => (prev.closing ? { ...prev, closing: false } : prev))
          }
          reducedFadeRef.current = anim
        } else {
          setPickerState((prev) => (prev.closing ? { ...prev, closing: false } : prev))
        }
      }
      return
    }

    // If the outer dialog is still flying in from its anchor, let the picker
    // settle cleanly without fighting the outer dialog entrance.
    if (modal.hasAttribute('data-morph-animating') || modal.hasAttribute('data-dialog-animating')) {
      if (pickerState.closing) {
        setPickerState((prev) => (prev.closing ? { ...prev, closing: false } : prev))
      }
      return
    }

    const expandedCardRect = readBoxRect(modal)
    const expandedUpperRect = readBoxRect(upper)
    const expandedLowerRect = readBoxRect(lower)
    const pickerRect = readBoxRect(picker)
    if (!expandedCardRect || !expandedUpperRect || !expandedLowerRect || !pickerRect) {
      if (pickerState.closing) {
        setPickerState((prev) => (prev.closing ? { ...prev, closing: false } : prev))
      }
      return
    }

    const rowGap = Number.parseFloat(getComputedStyle(modal).rowGap) || 12
    const deltaHeight = pickerRect.height + rowGap
    const computedClosedHeight = Math.max(80, expandedCardRect.height - deltaHeight)
    const halfDelta = (expandedCardRect.height - computedClosedHeight) / 2
    const computedClosedMetrics: VerticalCardResizeMetrics = {
      cardRect: {
        left: expandedCardRect.left,
        top: expandedCardRect.top + halfDelta,
        width: expandedCardRect.width,
        height: computedClosedHeight
      },
      upperTop: expandedUpperRect.top + halfDelta,
      lowerTop: expandedLowerRect.top - halfDelta
    }

    if (effectivePickerOpen) {
      const cached = closedMetricsRef.current
      const useCached = Boolean(
        cached &&
        Math.abs(cached.cardRect.width - expandedCardRect.width) <= 1.5 &&
        Math.abs(cached.cardRect.height - computedClosedHeight) <= 2.5
      )
      const fromMetrics = liveMetrics ?? (useCached ? cached! : computedClosedMetrics)
      const expandDuration = keyboard ? 190 : isNarrow ? 300 : 260

      const handle = animateVerticalCardResize({
        modal,
        surface,
        upper,
        lower,
        content: picker,
        fromCardRect: fromMetrics.cardRect,
        toCardRect: expandedCardRect,
        fromUpperTop: fromMetrics.upperTop,
        toUpperTop: expandedUpperRect.top,
        fromLowerTop: fromMetrics.lowerTop,
        toLowerTop: expandedLowerRect.top,
        direction: 'expand',
        duration: expandDuration,
        onFinish: () => {
          if (resizeHandleRef.current === handle) {
            resizeHandleRef.current = null
          }
        }
      })
      resizeHandleRef.current = handle
      return
    }

    if (pickerState.closing) {
      const fromMetrics: VerticalCardResizeMetrics = liveMetrics ?? {
        cardRect: expandedCardRect,
        upperTop: expandedUpperRect.top,
        lowerTop: expandedLowerRect.top
      }
      // Compute target closed geometry from the live expanded DOM so a newly
      // selected long folder path that wrapped onto two lines never snaps on finish.
      const toMetrics = computedClosedMetrics
      const collapseDuration = keyboard ? 160 : isNarrow ? 250 : 220

      const handle = animateVerticalCardResize({
        modal,
        surface,
        upper,
        lower,
        content: picker,
        fromCardRect: fromMetrics.cardRect,
        toCardRect: toMetrics.cardRect,
        fromUpperTop: fromMetrics.upperTop,
        toUpperTop: toMetrics.upperTop,
        fromLowerTop: fromMetrics.lowerTop,
        toLowerTop: toMetrics.lowerTop,
        direction: 'collapse',
        duration: collapseDuration,
        onFinish: () => {
          if (resizeHandleRef.current === handle) {
            resizeHandleRef.current = null
          }
          closedMetricsRef.current = toMetrics
          setPickerState((prev) => (prev.closing ? { ...prev, closing: false } : prev))
        }
      })
      resizeHandleRef.current = handle
    }
  }, [effectivePickerOpen, isCreate, pickerState.closing, view.open])

  const previousFocusPickerOpenRef = useRef(view.parentPickerOpen)
  useEffect(() => {
    const wasOpen = previousFocusPickerOpenRef.current
    previousFocusPickerOpenRef.current = view.parentPickerOpen
    if (!isCreate || !view.open) return
    if (!wasOpen && view.parentPickerOpen) {
      parentSearchRef.current?.focus({ preventScroll: true })
    } else if (wasOpen && !view.parentPickerOpen) {
      titleRef.current?.focus({ preventScroll: true })
    }
  }, [isCreate, titleRef, view.open, view.parentPickerOpen])

  const headerBlock = (
    <header className={modalHeaderClass}>
      <div className={modalHeaderCopyClass}>
        <ModalHeading id="folder-modal-title" icon={isDelete ? 'Trash2' : isCreate ? 'FolderPlus' : 'PencilLine'}>{heading}</ModalHeading>
      </div>
      <Button
        id="close-folder-modal"
        className={modalCloseButtonClass}
        type="button"
        aria-label={`关闭${heading}面板`}
        disabled={view.saving}
        onClick={() => dispatchPopupModalAction('close')}
        unstyled
      >
        <Icon name="X" size={16} aria-hidden="true" />
      </Button>
    </header>
  )

  const footerBlock = (
    <footer className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2.5">
      <div className="min-w-0">
        <PopupModalFeedback id="folder-modal-error" message={view.error} inline />
      </div>
      <div className="flex items-center justify-end gap-2">
        <Button
          ref={cancelRef}
          id="cancel-folder-modal"
          className={modalSecondaryButtonClass}
          type="button"
          disabled={view.saving}
          onClick={() => dispatchPopupModalAction('close')}
          unstyled
        >
          取消
        </Button>
        <Button
          id="confirm-folder-modal"
          className={isDelete ? modalDangerButtonClass : modalPrimaryButtonClass}
          type="button"
          disabled={view.saveDisabled}
          onClick={() => dispatchPopupModalAction('save-folder-dialog')}
          unstyled
        >
          <StableLabel
            text={view.saveLabel}
            reserve={isDelete ? ['确认删除', '删除中…'] : isCreate ? ['创建', '创建中…'] : ['保存', '保存中…']}
          />
        </Button>
      </div>
    </footer>
  )

  if (isCreate) {
    return (
      <section
        ref={modalRef}
        id="folder-modal"
        className={cx(modalStandardCardClass, 'popup-folder-modal')}
        aria-labelledby="folder-modal-title"
        tabIndex={-1}
      >
        <div ref={surfaceRef} className="popup-folder-surface" aria-hidden="true" />
        <div ref={upperRef} className="popup-folder-upper flex shrink-0 flex-col gap-3">
          {headerBlock}
          <div className={modalBookmarkCardClass}>
            <p className={modalCardLabelClass}>创建位置</p>
            <div className={modalPathRowClass}>
              <p
                id="folder-modal-path"
                className={cx(
                  modalCardPathClass,
                  'flex-auto',
                  view.parentChanged ? modalCardPathChangedClass : ''
                )}
              >
                {view.parentPath || view.targetPath}
              </p>
              <Button
                id="folder-parent-picker-button"
                className={modalCompactButtonClass}
                type="button"
                aria-expanded={view.parentPickerOpen}
                aria-controls="folder-parent-picker"
                disabled={view.saving}
                onClick={() => dispatchPopupModalAction('folder-parent-picker-toggle')}
                unstyled
              >
                {view.parentPickerOpen ? '收起' : '更改'}
              </Button>
            </div>
          </div>
        </div>
        {renderPicker ? (
          <div
            ref={pickerSlotRef}
            id="folder-parent-picker"
            className={cx(pickerGroupClass, 'popup-folder-picker-slot flex-1')}
            data-closing={pickerState.closing ? 'true' : undefined}
            aria-hidden={pickerState.closing ? 'true' : undefined}
            inert={pickerState.closing}
          >
            <FolderSearch
              inputRef={parentSearchRef}
              className={pickerSearchClass}
              htmlFor="folder-parent-search-input"
              inputId="folder-parent-search-input"
              placeholder="搜索上级文件夹"
              label="搜索上级文件夹"
              mode="folder-create"
              controls="folder-parent-list"
              value={view.parentQuery}
              action="folder-parent-query-change"
              disabled={view.saving}
            />
            <PopupFolderPickerHost
              id="folder-parent-list"
              className={modalCompactListClass}
              mode="folder-create"
              data-squircle-subtree="off"
            />
          </div>
        ) : null}
        <div ref={lowerRef} className="popup-folder-lower flex shrink-0 flex-col gap-3">
          <div className={modalFieldClass}>
            <label className={modalLabelClass} htmlFor="folder-title-input">文件夹名称</label>
            <Input
              ref={titleRef}
              id="folder-title-input"
              className={modalInputClass}
              type="text"
              maxLength={180}
              spellCheck={false}
              autoComplete="off"
              placeholder="输入文件夹名称"
              value={view.title}
              disabled={view.saving}
              onValueChange={(nextValue) => dispatchPopupModalAction('folder-title-change', nextValue)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
                if (event.key === 'Enter') {
                  event.preventDefault()
                  if (!view.saveDisabled) {
                    dispatchPopupModalAction('save-folder-dialog')
                  }
                }
              }}
              unstyled
            />
          </div>
          {footerBlock}
        </div>
      </section>
    )
  }

  return (
    <section
      ref={modalRef}
      id="folder-modal"
      className={modalSmallCardClass}
      aria-labelledby="folder-modal-title"
      tabIndex={-1}
    >
      {headerBlock}
      {isDelete ? (
        <>
          <div ref={scrollAreaRef} className={cx(modalBookmarkCardClass, 'ds-scrollbar min-h-0 overflow-y-auto pt-1')}>
            <p id="delete-folder-title" className="m-0 flex items-center gap-2 text-sm font-semibold [overflow-wrap:anywhere]">
              <Icon name="Folder" size={14} className="shrink-0 text-ds-text-secondary" aria-hidden="true" />
              {view.targetTitle}
            </p>
            <p id="delete-folder-path" className={cx(modalCardPathClass, 'pl-[22px]')}>{view.targetPath}</p>
          </div>
          <p id="delete-folder-summary" className={modalNoteClass}>{deleteSummary}</p>
        </>
      ) : (
        <div className={cx(modalFormClass, 'min-h-0 flex-1')}>
          <div className={modalBookmarkCardClass}>
            <p className={modalCardLabelClass}>当前位置</p>
            <div className={modalPathRowClass}>
              <p id="folder-modal-path" className={cx(modalCardPathClass, 'flex-auto')}>
                {view.targetPath}
              </p>
            </div>
          </div>
          <div className={modalFieldClass}>
            <label className={modalLabelClass} htmlFor="folder-title-input">文件夹名称</label>
            <Input
              ref={titleRef}
              id="folder-title-input"
              className={modalInputClass}
              type="text"
              maxLength={180}
              spellCheck={false}
              autoComplete="off"
              placeholder="输入新名称"
              value={view.title}
              disabled={view.saving}
              onValueChange={(nextValue) => dispatchPopupModalAction('folder-title-change', nextValue)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
                if (event.key === 'Enter') {
                  event.preventDefault()
                  if (!view.saveDisabled) {
                    dispatchPopupModalAction('save-folder-dialog')
                  }
                }
              }}
              unstyled
            />
          </div>
        </div>
      )}
      {footerBlock}
    </section>
  )
}

function SmartFolderModal({
  titleRef,
  searchRef,
  view
}: {
  titleRef: RefObject<HTMLInputElement | null>
  searchRef: RefObject<HTMLInputElement | null>
  view: PopupModalsView['smartFolder']
}) {
  const { error } = usePopupModalsView()
  const hasError = Boolean(view.error || error)
  return (
    <section id="smart-folder-modal" className={modalSaveCardClass} aria-labelledby="smart-folder-modal-title" tabIndex={-1}>
      <header className={modalHeaderClass}>
        <ModalHeading id="smart-folder-modal-title" icon="BookmarkPlus">保存书签</ModalHeading>
        <Button id="close-smart-folder-modal" className={modalCloseButtonClass} type="button" aria-label="关闭书签保存面板" disabled={view.saving} onClick={() => dispatchPopupModalAction('close')} unstyled>
          <Icon name="X" size={16} aria-hidden="true" />
        </Button>
      </header>
      <div className={cx(modalFieldClass, 'shrink-0')}>
        <label className={modalLabelClass} htmlFor="smart-folder-title-input">书签名称</label>
        <Input
          ref={titleRef}
          id="smart-folder-title-input"
          className={modalInputClass}
          type="text"
          value={view.title}
          maxLength={512}
          autoComplete="off"
          disabled={view.saving}
          aria-invalid={!view.title.trim()}
          aria-describedby={view.error ? 'smart-folder-page-url smart-folder-error' : 'smart-folder-page-url'}
          onValueChange={(value) => dispatchPopupModalAction('smart-folder-title-change', value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
              return
            }
            event.preventDefault()
            if (!view.saveDisabled && !event.repeat) {
              dispatchPopupModalAction('save-smart-folder')
            }
          }}
          unstyled
        />
        <div className="flex min-w-0 items-center gap-1.5 text-ds-text-muted">
          <Icon name="Link2" size={12} className="shrink-0" aria-hidden="true" />
          <p id="smart-folder-page-url" className={cx(modalCardPathClass, 'truncate')} title={view.urlLabel}>{view.urlLabel}</p>
        </div>
      </div>
      <div className={cx(pickerGroupClass, 'flex-1')}>
        <FolderSearch
          inputRef={searchRef}
          className={pickerSearchClass}
          htmlFor="smart-folder-search-input"
          inputId="smart-folder-search-input"
          placeholder="搜索目标文件夹"
          label="搜索目标文件夹"
          mode="smart"
          controls="smart-folder-list"
          value={view.query}
          action="smart-folder-query-change"
          disabled={view.saving}
        />
        <PopupFolderPickerHost id="smart-folder-list" className={cx(modalListClass, hasError && 'pb-14')} mode="smart" />
        <PopupModalFeedback id="smart-folder-error" message={view.error} overlay />
      </div>
      <footer className={cx(modalActionsClass, 'shrink-0')}>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Icon name="Folder" size={15} className="shrink-0 text-ds-text-secondary" aria-hidden="true" />
          <p className={cx(modalCardLabelClass, 'shrink-0 @max-[450px]/popup:sr-only')}>保存到</p>
          <p id="smart-folder-selected-path" className={cx(modalCardTitleClass, 'truncate')} title={view.selectedPath}>
            {view.selectedPath || '请选择文件夹'}
          </p>
        </div>
        <Button
          id="save-smart-folder-button"
          className={cx(modalPrimaryButtonClass, 'shrink-0')}
          type="button"
          disabled={view.saveDisabled}
          aria-busy={view.saving}
          onClick={() => dispatchPopupModalAction('save-smart-folder')}
          unstyled
        >
          <StableLabel text={view.saveLabel} reserve={['保存书签', '保存更改']} />
          <Icon name="CornerDownLeft" size={13} className="opacity-70" aria-hidden="true" />
        </Button>
      </footer>
    </section>
  )
}

function AiProviderPromptModal({
  settingsButtonRef
}: {
  settingsButtonRef: RefObject<HTMLButtonElement | null>
}) {
  return (
    <section id="ai-provider-prompt-modal" className={modalSmallCardClass} aria-labelledby="ai-provider-prompt-title" tabIndex={-1}>
      <header className={modalHeaderCompactClass}>
        <div className={modalHeaderCopyClass}>
          <p className={modalEyebrowClass}>AI 搜索</p>
          <ModalHeading id="ai-provider-prompt-title" icon="Bot">请配置 AI 服务</ModalHeading>
        </div>
        <Button id="close-ai-provider-prompt" className={modalCloseButtonClass} type="button" aria-label="关闭 AI 服务配置提示" onClick={() => dispatchPopupModalAction('close')} unstyled>
          <Icon name="X" size={16} aria-hidden="true" />
        </Button>
      </header>
      <AiSetupPrompt
        className={modalAiSetupPromptClass}
        description="普通搜索已包含本地规则。语义搜索需要先配置 AI 服务。"
        descriptionClassName={modalNoteClass}
        titleClassName="sr-only"
        title="AI 服务配置提示"
      />
      <footer className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2.5">
        <div className="min-w-0">
          <PopupModalFeedback inline />
        </div>
        <div className="flex items-center justify-end gap-2">
          <Button id="cancel-ai-provider-prompt" className={modalSecondaryButtonClass} type="button" onClick={() => dispatchPopupModalAction('close')} unstyled>暂不配置</Button>
          <Button ref={settingsButtonRef} id="open-ai-provider-settings" className={modalPrimaryButtonClass} type="button" onClick={() => dispatchPopupModalAction('open-ai-settings')} unstyled>配置 AI 服务</Button>
        </div>
      </footer>
    </section>
  )
}

function EditBookmarkModal({
  folderSearchRef,
  modalOpen,
  popoverContainer,
  titleRef,
  view
}: {
  folderSearchRef: RefObject<HTMLInputElement | null>
  modalOpen: boolean
  popoverContainer: HTMLDivElement | null
  titleRef: RefObject<HTMLInputElement | null>
  view: PopupModalsView['edit']
}) {
  const modalRef = useRef<HTMLElement | null>(null)
  const { error, errorAction } = usePopupModalsView()
  const metadataLoadFailed =
    !view.metadataLoaded &&
    errorAction?.action === 'retry-edit-metadata' &&
    !errorAction.disabled

  useLayoutEffect(() => {
    const modal = modalRef.current
    if (!modal) return
    const flowChildren = Array.from(modal.children).filter(
      element =>
        !element.classList.contains('popup-edit-surface') &&
        !element.classList.contains('curator-scroll-rail')
    )
    const fixedBlocks = flowChildren.map(element =>
      element.classList.contains('edit-folder-accordion') ? element.firstElementChild : element
    ).filter((element): element is HTMLElement => element instanceof HTMLElement)
    const formBlock = modal.querySelector<HTMLElement>('.popup-edit-form')
    const measure = () => {
      const style = getComputedStyle(modal)
      const rowGap = Number.parseFloat(style.rowGap) || 0
      const chromePadding =
        (Number.parseFloat(style.paddingTop) || 0) +
        (Number.parseFloat(style.paddingBottom) || 0) +
        (Number.parseFloat(style.borderTopWidth) || 0) +
        (Number.parseFloat(style.borderBottomWidth) || 0)
      const containerHeight = modal.parentElement?.clientHeight || window.innerHeight
      const verticalMargin = 32
      const minPickerHeight = 160
      const nonFormHeight =
        fixedBlocks.reduce((total, element) => total + (element === formBlock ? 0 : element.offsetHeight), 0) +
        Math.max(0, flowChildren.length - 1) * rowGap +
        chromePadding
      const setVar = (name: string, val: string) => {
        if (modal.style.getPropertyValue(name) !== val) {
          modal.style.setProperty(name, val)
        }
      }
      const maxFormHeight = formBlock
        ? Math.floor(Math.max(96, containerHeight - verticalMargin - nonFormHeight - minPickerHeight))
        : null
      if (formBlock && maxFormHeight !== null) {
        setVar('--popup-edit-form-max-height', `${maxFormHeight}px`)
      }
      const openFormHeight = formBlock && maxFormHeight !== null
        ? Math.min(formBlock.offsetHeight, maxFormHeight)
        : 0
      const height = nonFormHeight + openFormHeight
      setVar('--popup-edit-rest-height', `${height}px`)
      const availablePanelHeight = Math.max(0, containerHeight - height - verticalMargin)
      const panelHeight = Math.floor(Math.min(320, availablePanelHeight) / 2) * 2
      setVar('--popup-edit-panel-height', `${panelHeight}px`)
      setVar('--popup-edit-open-shift', `${panelHeight / 2}px`)
    }
    measure()
    const observer = new ResizeObserver(measure)
    fixedBlocks.forEach(element => observer.observe(element))
    if (modal.parentElement) {
      observer.observe(modal.parentElement)
    }
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [])

  return (
    <section ref={modalRef} id="edit-modal" className={modalEditCardClass} data-squircle="off" aria-labelledby="edit-modal-title" tabIndex={-1}>
      <div className="popup-edit-surface" aria-hidden="true" />
      <header className={cx(modalHeaderClass, 'popup-edit-upper')}>
        <ModalHeading id="edit-modal-title" icon="PencilLine">编辑书签</ModalHeading>
        <Button id="close-edit-modal" className={modalCloseButtonClass} type="button" aria-label="关闭编辑面板" disabled={view.closeDisabled} onClick={() => dispatchPopupModalAction('close')} unstyled>
          <Icon name="X" size={16} aria-hidden="true" />
        </Button>
      </header>
      <EditFolderDisclosure folderSearchRef={folderSearchRef} view={view} />
      <div ref={scrollAreaRef} className={cx(modalEditFormClass, 'popup-edit-lower')}>
        <label className={modalEditInlineFieldClass} htmlFor="edit-title-input">
          <span className={modalLabelClass}>标题</span>
          <Input
            ref={titleRef}
            id="edit-title-input"
            className={modalEditCompactInputClass}
            type="text"
            spellCheck={false}
            maxLength={512}
            value={view.title}
            disabled={view.titleDisabled}
            onValueChange={(nextValue) => dispatchPopupModalAction('edit-title-change', nextValue)}
            onKeyDown={handleEditInputKeydown}
            unstyled
          />
        </label>
        <label className={modalEditInlineFieldClass} htmlFor="edit-url-input">
          <span className={modalLabelClass}>网址</span>
          <Input
            id="edit-url-input"
            aria-describedby={error ? 'popup-modal-error' : undefined}
            className={modalEditCompactInputClass}
            type="url"
            spellCheck={false}
            inputMode="url"
            value={view.url}
            disabled={view.urlDisabled}
            onValueChange={(nextValue) => dispatchPopupModalAction('edit-url-change', nextValue)}
            onKeyDown={handleEditInputKeydown}
            unstyled
          />
        </label>
        <EditBookmarkTagField
          metadataLoadFailed={metadataLoadFailed}
          modalOpen={modalOpen}
          popoverContainer={popoverContainer}
          view={view}
        />
        <label className={modalEditInlineFieldClass} htmlFor="edit-notes-input">
          <span className={modalLabelClass}>备注</span>
          <Input
            id="edit-notes-input"
            className={modalEditCompactInputClass}
            type="text"
            maxLength={1000}
            placeholder={
              metadataLoadFailed
                ? '备注加载失败，请重试'
                : !view.metadataLoaded
                  ? '正在加载备注…'
                  : '添加个人备注，支持关键词搜索'
            }
            value={displayNotesOnOneLine(view.notes)}
            disabled={view.notesDisabled}
            onValueChange={(value) => dispatchPopupModalAction('edit-notes-change', applySingleLineNotesEdit(view.notes, value))}
            onKeyDown={handleEditInputKeydown}
            unstyled
          />
        </label>
      </div>
      <div className="popup-edit-lower">
        <footer className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2.5">
          <div className="min-w-0">
            <PopupModalFeedback inline />
          </div>
          <div className="flex items-center justify-end gap-2">
            <Button id="cancel-edit" className={modalSecondaryButtonClass} type="button" disabled={view.cancelDisabled} onClick={() => dispatchPopupModalAction('close')} unstyled>取消</Button>
            <Button id="save-edit" className={modalPrimaryButtonClass} type="button" disabled={view.saveDisabled} onClick={() => dispatchPopupModalAction('save-edit')} unstyled>
              <StableLabel text={view.saveLabel} reserve={['保存', '未修改', '保存中…']} />
            </Button>
          </div>
        </footer>
      </div>
    </section>
  )
}

interface EditTagCandidatesSnapshot {
  alreadyAdded: string
  candidates: PopupModalsView['edit']['tagCandidates']
  createCandidate: PopupModalsView['edit']['tagCreateCandidate']
  limitReached: boolean
  query: string
}

function EditBookmarkTagField({
  metadataLoadFailed,
  modalOpen,
  popoverContainer,
  view
}: {
  metadataLoadFailed: boolean
  modalOpen: boolean
  popoverContainer: HTMLDivElement | null
  view: PopupModalsView['edit']
}) {
  const [tagBoxEl, setTagBoxEl] = useState<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const tagListScrollRef = useScrollAreaRef(listRef)
  const composingRef = useRef(false)
  const [inputFocused, setInputFocused] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const [browseAllOpen, setBrowseAllOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const [retainedSnapshot, setRetainedSnapshot] = useState<EditTagCandidatesSnapshot | null>(null)

  const trimmedInput = view.tagInput.trim()
  const highlightQuery = trimmedInput.replace(/^#+/, '').trim()
  const hasQuery = trimmedInput.length > 0
  const hasContent =
    view.tagCandidates.length > 0 ||
    Boolean(view.tagCreateCandidate) ||
    Boolean(view.tagAlreadyAdded) ||
    (view.tagLimitReached && hasQuery)
  const candidatesOpen =
    modalOpen &&
    !view.tagsDisabled &&
    !view.folderPickerOpen &&
    inputFocused &&
    !dismissed &&
    (hasQuery || browseAllOpen) &&
    hasContent

  const selectableCandidates = view.tagLimitReached ? [] : view.tagCandidates
  const selectableCreate = view.tagCreateCandidate?.canCreate ? view.tagCreateCandidate : null
  const selectableCount = selectableCandidates.length + (selectableCreate ? 1 : 0)
  const safeActiveIndex = selectableCount > 0 ? Math.min(activeIndex, selectableCount - 1) : -1

  const liveSnapshot: EditTagCandidatesSnapshot = {
    alreadyAdded: view.tagAlreadyAdded,
    candidates: view.tagCandidates,
    createCandidate: view.tagCreateCandidate,
    limitReached: view.tagLimitReached,
    query: highlightQuery
  }

  useEffect(() => {
    if (candidatesOpen) {
      setRetainedSnapshot(liveSnapshot)
    }
  }, [
    candidatesOpen,
    view.tagAlreadyAdded,
    view.tagCandidates,
    view.tagCreateCandidate,
    view.tagLimitReached,
    highlightQuery
  ])

  useEffect(() => {
    if (view.folderPickerOpen) {
      setBrowseAllOpen(false)
      setDismissed(true)
    }
  }, [view.folderPickerOpen])

  useEffect(() => {
    if (!candidatesOpen) return
    const activeNode = listRef.current?.querySelector<HTMLElement>('[role="option"][data-highlighted="true"]')
    activeNode?.scrollIntoView({ block: 'nearest' })
  }, [candidatesOpen, safeActiveIndex, view.tagInput])

  const displaySnapshot = candidatesOpen ? liveSnapshot : retainedSnapshot
  const displayCandidates = displaySnapshot?.candidates ?? []
  const displayCreate = displaySnapshot?.createCandidate ?? null
  const displayAlreadyAdded = displaySnapshot?.alreadyAdded ?? ''
  const displayLimitReached = displaySnapshot?.limitReached ?? false
  const displayHighlightTerms = displaySnapshot?.query ? [displaySnapshot.query] : []
  const displayError =
    displayCreate && !displayCreate.canCreate
      ? displayCreate.error
      : displayLimitReached
        ? `单条书签最多 ${BOOKMARK_TAG_TAGS_LIMIT} 个标签。`
        : ''

  const activeOptionId =
    candidatesOpen && safeActiveIndex >= 0
      ? safeActiveIndex < selectableCandidates.length
        ? `edit-tag-candidate-option-${safeActiveIndex}`
        : 'edit-tag-candidate-create'
      : undefined

  const selectExistingTag = (tag: string) => {
    if (view.tagsDisabled || view.tagLimitReached) return
    setBrowseAllOpen(false)
    setDismissed(false)
    setActiveIndex(0)
    dispatchPopupModalAction('edit-tag-add', tag)
    inputRef.current?.focus({ preventScroll: true })
  }

  const createNewTag = () => {
    if (view.tagsDisabled || !view.tagCreateCandidate?.canCreate) return
    setBrowseAllOpen(false)
    setDismissed(false)
    setActiveIndex(0)
    dispatchPopupModalAction('edit-tag-add', view.tagCreateCandidate.normalizedTags.join(','))
    inputRef.current?.focus({ preventScroll: true })
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (composingRef.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return

    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault()
      if (!view.saveDisabled) {
        dispatchPopupModalAction('save-edit')
      }
      return
    }

    if (event.key === 'Escape' && candidatesOpen) {
      event.preventDefault()
      event.stopPropagation()
      event.nativeEvent.stopPropagation()
      event.nativeEvent.stopImmediatePropagation()
      setDismissed(true)
      setBrowseAllOpen(false)
      return
    }

    if (event.key === 'ArrowDown') {
      if (candidatesOpen && selectableCount > 0) {
        event.preventDefault()
        setActiveIndex((prev) => (prev + 1) % selectableCount)
        return
      }
      if (!candidatesOpen && !view.tagsDisabled && hasContent) {
        event.preventDefault()
        setDismissed(false)
        setBrowseAllOpen(true)
        setActiveIndex(0)
        return
      }
    }

    if (event.key === 'ArrowUp' && candidatesOpen && selectableCount > 0) {
      event.preventDefault()
      setActiveIndex((prev) => (prev - 1 + selectableCount) % selectableCount)
      return
    }

    if (event.key === 'Enter') {
      event.preventDefault()
      if (candidatesOpen && safeActiveIndex >= 0) {
        if (safeActiveIndex < selectableCandidates.length) {
          selectExistingTag(selectableCandidates[safeActiveIndex].tag)
        } else if (selectableCreate) {
          createNewTag()
        }
        return
      }
      if (view.tagInput.trim()) {
        if (view.tagCreateCandidate && !view.tagCreateCandidate.canCreate) {
          setDismissed(false)
          return
        }
        if (view.tagLimitReached && !view.tagAlreadyAdded) {
          setDismissed(false)
          return
        }
        setBrowseAllOpen(false)
        dispatchPopupModalAction('edit-tag-commit')
      } else if (!view.saveDisabled) {
        dispatchPopupModalAction('save-edit')
      }
      return
    }

    if (event.key === ',' || event.key === '，') {
      event.preventDefault()
      if (view.tagInput.trim()) {
        if (view.tagCreateCandidate && !view.tagCreateCandidate.canCreate) {
          setDismissed(false)
          return
        }
        setBrowseAllOpen(false)
        dispatchPopupModalAction('edit-tag-commit')
      }
      return
    }

    if (event.key === 'Backspace' && !view.tagInput && view.manualTags.length) {
      event.preventDefault()
      dispatchPopupModalAction('edit-tag-remove', view.manualTags[view.manualTags.length - 1])
    }
  }

  return (
    <div className={modalEditTopFieldClass}>
      <label className={cx(modalLabelClass, 'pt-2')} htmlFor="edit-tags-input">标签</label>
      <div className="flex min-w-0 flex-col">
        <div
          ref={setTagBoxEl}
          className={modalTagFieldBoxClass}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !view.tagsDisabled) {
              event.preventDefault()
              inputRef.current?.focus({ preventScroll: true })
            }
          }}
        >
          {view.manualTags.map((tag) => (
            <span key={tag} className={modalTagChipClass}>
              <span className="min-w-0 truncate">{tag}</span>
              <button
                type="button"
                className={modalTagChipRemoveClass}
                aria-label={`移除标签 ${tag}`}
                disabled={view.tagsDisabled}
                onClick={() => dispatchPopupModalAction('edit-tag-remove', tag)}
              >
                <Icon name="X" size={11} aria-hidden="true" />
              </button>
            </span>
          ))}
          <Input
            ref={inputRef}
            id="edit-tags-input"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={candidatesOpen}
            aria-controls={candidatesOpen ? EDIT_TAG_CANDIDATES_LIST_ID : undefined}
            aria-activedescendant={activeOptionId}
            className={modalTagInlineInputClass}
            type="text"
            spellCheck={false}
            autoComplete="off"
            placeholder={
              metadataLoadFailed
                ? '标签加载失败，请重试'
                : !view.metadataLoaded
                  ? '正在加载标签…'
                  : view.manualTags.length
                    ? '继续添加标签…'
                    : '输入标签，回车或逗号添加'
            }
            value={view.tagInput}
            disabled={view.tagsDisabled}
            onFocus={() => {
              setInputFocused(true)
              setDismissed(false)
            }}
            onBlur={() => {
              setInputFocused(false)
              setBrowseAllOpen(false)
            }}
            onCompositionStart={() => {
              composingRef.current = true
            }}
            onCompositionEnd={() => {
              composingRef.current = false
            }}
            onValueChange={(nextValue) => {
              setDismissed(false)
              setActiveIndex(0)
              if (!nextValue.trim()) {
                setBrowseAllOpen(false)
              }
              dispatchPopupModalAction('edit-tag-input-change', nextValue)
            }}
            onKeyDown={handleKeyDown}
            unstyled
          />
        </div>

        <BasePopover.Root
          open={candidatesOpen}
          modal={false}
          onOpenChange={(nextOpen, details) => {
            if (!nextOpen) {
              const target = details?.event?.target
              if (
                details?.reason === 'outside-press' &&
                target instanceof Node &&
                tagBoxEl?.contains(target)
              ) {
                details.cancel()
                return
              }
              setDismissed(true)
              setBrowseAllOpen(false)
            }
          }}
          onOpenChangeComplete={(nextOpen) => {
            if (!nextOpen) {
              setRetainedSnapshot(null)
            }
          }}
        >
          <BasePopover.Portal container={popoverContainer ?? undefined}>
            <BasePopover.Positioner
              anchor={tagBoxEl ?? undefined}
              side="bottom"
              align="start"
              sideOffset={6}
              collisionPadding={12}
              className="pointer-events-auto z-30 outline-none"
            >
              {displaySnapshot ? (
                <BasePopover.Popup
                  id="edit-tag-candidates-popover"
                  data-filtering={hasQuery ? 'true' : undefined}
                  inert={!candidatesOpen || undefined}
                  initialFocus={false}
                  finalFocus={false}
                  onMouseDown={(event) => event.preventDefault()}
                  render={<MotionPanel variant="popover" className={modalTagCandidatesPopupClass} />}
                >
                  <div
                    ref={tagListScrollRef}
                    id={EDIT_TAG_CANDIDATES_LIST_ID}
                    role="listbox"
                    aria-label="已有标签候选"
                    className={modalTagCandidatesListClass}
                  >
                    <MenuHighlightTracker
                      containerRef={listRef}
                      selector='[role="option"][data-highlighted="true"]'
                      syncKey={`${candidatesOpen ? 1 : 0}:${displaySnapshot.query}:${safeActiveIndex}:${selectableCount}`}
                    />
                    {displayCandidates.map((candidate, index) => {
                      const highlighted = !displayLimitReached && index === safeActiveIndex
                      return (
                        <button
                          key={candidate.tag}
                          id={`edit-tag-candidate-option-${index}`}
                          type="button"
                          role="option"
                          tabIndex={-1}
                          aria-selected={highlighted}
                          disabled={displayLimitReached}
                          data-edit-tag-candidate={candidate.tag}
                          data-highlighted={highlighted ? 'true' : undefined}
                          className={modalTagCandidateOptionClass}
                          onPointerDown={(event) => event.preventDefault()}
                          onPointerMove={(event) => {
                            if (candidatesOpen && !displayLimitReached && !highlighted && (event.movementX || event.movementY)) {
                              setActiveIndex(index)
                            }
                          }}
                          onClick={() => {
                            if (candidatesOpen) selectExistingTag(candidate.tag)
                          }}
                        >
                          <span className="inline-flex w-3 shrink-0 items-center justify-center font-mono text-[11px] text-ds-text-muted" aria-hidden="true">#</span>
                          <span className="min-w-0 flex-1 truncate font-medium">
                            <HighlightedText terms={displayHighlightTerms} text={candidate.tag} />
                          </span>
                          {candidate.aiSuggested ? (
                            <span className="shrink-0 rounded-ds-xs border border-ds-border-subtle px-1 font-mono text-[9px] leading-tight text-ds-text-muted">
                              AI
                            </span>
                          ) : null}
                          {candidate.count > 1 ? (
                            <span className="shrink-0 font-mono text-[10px] tabular-nums text-ds-text-muted">
                              {candidate.count}
                            </span>
                          ) : null}
                        </button>
                      )
                    })}
                    {displayCandidates.length > 0 && displayCreate ? (
                      <div className="my-0.5 h-px bg-ds-border-subtle" role="separator" />
                    ) : null}
                    {displayCreate ? (
                      <button
                        id="edit-tag-candidate-create"
                        type="button"
                        role="option"
                        tabIndex={-1}
                        aria-selected={displayCreate.canCreate && safeActiveIndex === selectableCandidates.length}
                        disabled={!displayCreate.canCreate}
                        data-edit-tag-create="true"
                        data-highlighted={
                          displayCreate.canCreate && safeActiveIndex === selectableCandidates.length
                            ? 'true'
                            : undefined
                        }
                        className={cx(
                          modalTagCandidateOptionClass,
                          displayCreate.canCreate && 'text-ds-accent-text'
                        )}
                        onPointerDown={(event) => event.preventDefault()}
                        onPointerMove={(event) => {
                          if (
                            candidatesOpen &&
                            displayCreate.canCreate &&
                            safeActiveIndex !== selectableCandidates.length &&
                            (event.movementX || event.movementY)
                          ) {
                            setActiveIndex(selectableCandidates.length)
                          }
                        }}
                        onClick={() => {
                          if (candidatesOpen) createNewTag()
                        }}
                      >
                        <Icon name="Plus" size={12} className="shrink-0" aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate">新建「{displayCreate.tag}」</span>
                      </button>
                    ) : null}
                    {displayAlreadyAdded ? (
                      <div
                        className="flex h-7 items-center gap-2 px-2 text-xs text-ds-text-muted"
                        data-edit-tag-already-added={displayAlreadyAdded}
                      >
                        <Icon name="Check" size={12} className="shrink-0" aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate">#{displayAlreadyAdded}</span>
                        <span className="shrink-0 text-[11px]">已添加</span>
                      </div>
                    ) : null}
                  </div>
                  {displayError ? (
                    <div className="border-t border-ds-border-subtle px-2 pt-1.5 pb-0.5 text-[11px] leading-4 text-ds-danger-text">
                      {displayError}
                    </div>
                  ) : null}
                </BasePopover.Popup>
              ) : null}
            </BasePopover.Positioner>
          </BasePopover.Portal>
        </BasePopover.Root>
      </div>
    </div>
  )
}

function EditFolderDisclosure({
  folderSearchRef,
  view
}: {
  folderSearchRef: RefObject<HTMLInputElement | null>
  view: PopupModalsView['edit']
}) {
  const panelRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const closeTimerRef = useRef<number | null>(null)

  useEffect(() => {
    const panel = panelRef.current
    if (panel) {
      panel.inert = true
      panel.setAttribute('aria-hidden', 'true')
    }
    return () => {
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current)
    }
  }, [])

  return (
    <CollapsibleRoot
      className="edit-folder-accordion"
      onOpenChange={(open) => {
        if (closeTimerRef.current !== null) {
          window.clearTimeout(closeTimerRef.current)
          closeTimerRef.current = null
        }
        const panel = panelRef.current
        if (panel) {
          panel.inert = !open
          panel.setAttribute('aria-hidden', String(!open))
        }
        dispatchPopupModalAction('edit-folder-picker-change', String(open))
        if (open) {
          focusElement(folderSearchRef)
        } else {
          closeTimerRef.current = window.setTimeout(() => {
            closeTimerRef.current = null
            if (panelRef.current?.isConnected) {
              dispatchPopupModalAction('edit-folder-query-change', '')
            }
          }, getMotionDurationMs('--acc-collapse', 220, panel ?? undefined))
        }
      }}
    >
      <div className={cx(modalEditFolderBarClass, 'popup-edit-upper')}>
        <Icon name="Folder" size={14} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
        <p
          id="edit-bookmark-path"
          className={cx(modalCardPathClass, 'min-w-0 flex-1 truncate', view.pathChanged ? modalCardPathChangedClass : '')}
          title={view.path}
        >
          {view.path}
        </p>
        <CollapsibleTrigger
          ref={triggerRef}
          id="edit-folder-picker-button"
          className={modalCompactButtonClass}
          type="button"
          aria-controls="edit-folder-picker"
          disabled={view.closeDisabled}
        >
          <span className="popup-edit-toggle-closed">更改</span>
          <span className="popup-edit-toggle-open">收起</span>
        </CollapsibleTrigger>
      </div>
      <CollapsiblePanel
        ref={panelRef}
        id="edit-folder-picker"
        className={editFolderPickerClass}
        aria-label="选择书签文件夹"
        hidden={false}
      >
        <div className={cx(pickerGroupClass, 'flex-1')}>
          <FolderSearch
            inputRef={folderSearchRef}
            className={pickerSearchClass}
            htmlFor="edit-folder-search-input"
            inputId="edit-folder-search-input"
            placeholder="搜索目标文件夹"
            label="搜索编辑目标文件夹"
            mode="edit"
            controls="edit-folder-list"
            value={view.folderQuery}
            action="edit-folder-query-change"
            disabled={view.folderSearchDisabled}
          />
          <PopupFolderPickerHost
            id="edit-folder-list"
            className={modalListClass}
            mode="edit"
            data-squircle-subtree="off"
            onFolderSelectStart={() => {
              if (triggerRef.current?.getAttribute('aria-expanded') === 'true') {
                triggerRef.current.click()
              }
            }}
          />
        </div>
      </CollapsiblePanel>
    </CollapsibleRoot>
  )
}

function handleEditInputKeydown(event: React.KeyboardEvent<HTMLInputElement>) {
  if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
  if (event.key === 'Enter') {
    event.preventDefault()
    dispatchPopupModalAction('save-edit')
  }
}

interface ModalFocusRefs {
  aiProviderSettingsRef: RefObject<HTMLElement | null>
  batchTagInputRef: RefObject<HTMLInputElement | null>
  editTitleRef: RefObject<HTMLInputElement | null>
  folderCancelRef: RefObject<HTMLButtonElement | null>
  folderTitleRef: RefObject<HTMLInputElement | null>
  moveSearchRef: RefObject<HTMLElement | null>
  smartFolderTitleRef: RefObject<HTMLInputElement | null>
}

function focusInitialModalControl(
  active: PopupModalsView['active'],
  folderMode: PopupModalsView['folder']['mode'],
  refs: ModalFocusRefs
) {
  if (active === 'move') {
    focusElement(refs.moveSearchRef)
    return
  }
  if (active === 'folder') {
    if (folderMode === 'delete') {
      focusElement(refs.folderCancelRef)
    } else {
      focusElement(refs.folderTitleRef, folderMode === 'rename')
    }
    return
  }
  if (active === 'smart-folder') {
    focusElement(refs.smartFolderTitleRef, true)
    return
  }
  if (active === 'ai-provider') {
    focusElement(refs.aiProviderSettingsRef)
    return
  }
  if (active === 'batch-tag') {
    focusElement(refs.batchTagInputRef)
    return
  }
  if (active === 'edit') {
    focusElement(refs.editTitleRef, true)
  }
}

function focusElement(ref: RefObject<HTMLElement | null>, select = false) {
  window.requestAnimationFrame(() => {
    const element = ref.current
    if (!(element instanceof HTMLElement) || element.closest('[inert], [hidden], [aria-hidden="true"]')) {
      return
    }
    element.focus({ preventScroll: true })
    if (select && 'select' in element && typeof element.select === 'function') {
      element.select()
    }
  })
}

function BatchTagModal({
  inputRef,
  view
}: {
  inputRef: RefObject<HTMLInputElement | null>
  view: PopupModalsView['batchTag']
}) {
  const selectedKeys = new Set(view.tags.map((tag) => tag.toLowerCase()))

  return (
    <section
      id="batch-tag-modal"
      className={cx(modalStandardCardClass, 'gap-3.5')}
      aria-labelledby="batch-tag-modal-title"
      tabIndex={-1}
    >
      <header className={modalHeaderCompactClass}>
        <div className={modalHeaderCopyClass}>
          <p className={modalEyebrowClass}>已选 {view.bookmarkCount} 个书签</p>
          <ModalHeading id="batch-tag-modal-title" icon="Tag">批量添加标签</ModalHeading>
        </div>
        <Button
          id="close-batch-tag-modal"
          className={modalCloseButtonClass}
          type="button"
          aria-label="关闭批量标签弹窗"
          disabled={view.saving}
          onClick={() => dispatchPopupModalAction('close')}
          unstyled
        >
          <Icon name="X" size={16} aria-hidden="true" />
        </Button>
      </header>
      <div className={modalFormClass}>
        <div className={modalFieldClass}>
          <label className={modalLabelClass} htmlFor="batch-tag-input">要添加的标签</label>
          <div className={modalTagFieldBoxClass}>
            {view.tags.map((tag) => (
              <span key={tag} className={modalTagChipClass}>
                <span className="min-w-0 truncate">{tag}</span>
                <button
                  type="button"
                  className={modalTagChipRemoveClass}
                  aria-label={`移除待添加标签 ${tag}`}
                  disabled={view.saving}
                  onClick={() => dispatchPopupModalAction('batch-tag-remove', tag)}
                >
                  <Icon name="X" size={11} aria-hidden="true" />
                </button>
              </span>
            ))}
            <Input
              ref={inputRef}
              id="batch-tag-input"
              className={modalTagInlineInputClass}
              type="text"
              spellCheck={false}
              autoComplete="off"
              aria-describedby={view.error ? 'batch-tag-modal-error' : undefined}
              placeholder={view.tags.length ? '继续输入标签…' : '输入标签，用逗号或回车分隔'}
              value={view.input}
              disabled={view.saving}
              onValueChange={(nextValue) => dispatchPopupModalAction('batch-tag-input-change', nextValue)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
                if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                  event.preventDefault()
                  dispatchPopupModalAction('save-batch-tag')
                  return
                }
                if (event.key === 'Enter') {
                  event.preventDefault()
                  if (view.input.trim()) {
                    dispatchPopupModalAction('batch-tag-commit')
                  } else if (!view.saveDisabled) {
                    dispatchPopupModalAction('save-batch-tag')
                  }
                  return
                }
                if (event.key === ',' || event.key === '，') {
                  event.preventDefault()
                  if (view.input.trim()) {
                    dispatchPopupModalAction('batch-tag-commit')
                  }
                  return
                }
                if (event.key === 'Backspace' && !view.input && view.tags.length) {
                  event.preventDefault()
                  dispatchPopupModalAction('batch-tag-remove', view.tags[view.tags.length - 1])
                }
              }}
              unstyled
            />
          </div>
        </div>
        {view.libraryTags.length ? (
          <div className={modalFieldClass}>
            <span className={modalLabelClass}>从已有标签选择</span>
            <div
              className="ds-scrollbar flex max-h-[124px] flex-wrap gap-1.5 overflow-y-auto [scrollbar-gutter:stable]"
              role="group"
              aria-label="已有标签"
            >
              {view.libraryTags.map((tag) => {
                const selected = selectedKeys.has(tag.toLowerCase())
                return (
                  <button
                    key={tag}
                    type="button"
                    className={cx(
                      modalTagSuggestionClass,
                      selected ? modalTagSuggestionSelectedClass : ''
                    )}
                    aria-pressed={selected}
                    disabled={view.saving}
                    onClick={() => dispatchPopupModalAction('batch-tag-toggle', tag)}
                  >
                    <Icon name={selected ? 'Check' : 'Plus'} size={11} className="shrink-0" aria-hidden="true" />
                    <span className="min-w-0 truncate">{tag}</span>
                  </button>
                )
              })}
            </div>
          </div>
        ) : null}
      </div>
      <footer className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2.5">
        <div className="min-w-0">
          <PopupModalFeedback id="batch-tag-modal-error" message={view.error} inline />
        </div>
        <div className="flex items-center justify-end gap-2">
          <Button
            id="cancel-batch-tag"
            className={modalSecondaryButtonClass}
            type="button"
            disabled={view.saving}
            onClick={() => dispatchPopupModalAction('close')}
            unstyled
          >
            取消
          </Button>
          <Button
            id="save-batch-tag"
            className={modalPrimaryButtonClass}
            type="button"
            disabled={view.saveDisabled}
            onClick={() => dispatchPopupModalAction('save-batch-tag')}
            unstyled
          >
            <StableLabel text={view.saveLabel} reserve={['添加标签', '保存中…']} />
          </Button>
        </div>
      </footer>
    </section>
  )
}
