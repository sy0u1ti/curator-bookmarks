import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Button } from '../../ui/base/Button'
import { HoldConfirmButton } from '../../ui/actions/HoldConfirmButton'
import { DialogBackdrop, DialogBody, DialogHeader, DialogOverlay, DialogPanel } from '../../ui/base/Dialog'
import { CloseButton } from '../../ui/base/CloseButton'
import { Input } from '../../ui/base/Input'
import { Icon } from '../../ui/icons/Icon'
import { cx } from '../../ui/base/utils'
import { handleFolderPickerAction, handleOptionsModalAction } from '../options-controller'
import { aiNamingState, availabilityState } from '../shared-options/state.js'
import {
  formatFocusReturnAnnouncement,
  formatPickerSrSelected,
  handleContainerTabLoop,
  T06_PICKER_CLEAR_SEARCH_ARIA,
  T06_PICKER_DIALOG_CLOSE_ARIA,
  T06_PICKER_SEARCH_ARIA,
  T06_PICKER_TREE_ARIA
} from './folder-picker-a11y.js'
import { FolderPickerResults } from './FolderPickerResults.js'
import { getFolderPickerResultsSnapshot } from './folder-picker-results-store.js'
import { getOptionsFocusTarget } from './options-focus-target-store.js'
import {
  OPTIONS_MODAL_ACTIONS_CLASS,
  OPTIONS_MODAL_BACKDROP_CLASS,
  OPTIONS_MODAL_BUTTON_CLASS,
  OPTIONS_MODAL_COPY_CLASS,
  OPTIONS_MODAL_COPY_GROUP_CLASS,
  OPTIONS_MODAL_DANGER_BUTTON_CLASS,
  OPTIONS_MODAL_PANEL_CLASS,
  OPTIONS_MODAL_PRIMARY_BUTTON_CLASS,
  OPTIONS_MODAL_RESULTS_CLASS,
  OPTIONS_MODAL_SEARCH_CLASS,
  OPTIONS_MODAL_SEARCH_INPUT_CLASS,
  OPTIONS_MODAL_SEARCH_LABEL_CLASS,
  OPTIONS_MODAL_TITLE_CLASS,
  OPTIONS_MODAL_WIDE_PANEL_CLASS
} from './options-modal-classes.js'
import {
  getOptionsModalsSnapshot,
  useConfirmModalState,
  useMoveModalState,
  useScopeModalState
} from './options-modals-store.js'
import type { OptionsModalKey } from './options-modals-types.js'

type OptionsModalAnnouncement = {
  kind: 'filter' | 'toggle' | 'selection' | 'focus-return' | ''
  text: string
}

const SEARCH_CLEAR_BUTTON_CLASS =
  'inline-flex size-6 shrink-0 items-center justify-center rounded-ds-xs text-ds-text-muted outline-none duration-ds-fast ease-ds-standard hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-ds-focus motion-reduce:transition-none'

function describeFocusTarget(element: HTMLElement | null): string {
  if (!element) return ''
  const label = element.getAttribute('aria-label')?.trim()
  if (label) return label
  return element.textContent?.replace(/\s+/g, ' ').trim() || ''
}

function ModalBackdrop({
  labelledBy,
  describedBy,
  className = OPTIONS_MODAL_PANEL_CLASS,
  consumePendingSelection,
  finalFocusId,
  initialFocusRef,
  modal,
  open,
  onAnnounce,
  onClearFilterAnnouncement,
  onDismiss,
  onClosed,
  children
}: {
  labelledBy: string
  describedBy?: string
  className?: string
  consumePendingSelection?: () => string | null
  finalFocusId?: string
  initialFocusRef?: RefObject<HTMLElement | null>
  modal: OptionsModalKey
  open: boolean
  onAnnounce?: (announcement: OptionsModalAnnouncement) => void
  onClearFilterAnnouncement?: () => void
  onDismiss: () => void
  onClosed?: () => void
  children: ReactNode
}) {
  const panelRef = useRef<HTMLDivElement | null>(null)
  const wasOpenRef = useRef(open)
  const awaitingFocusReturnRef = useRef(false)

  const confirmFocusReturn = useCallback(() => {
    if (!awaitingFocusReturnRef.current) {
      return
    }
    const target = getOptionsFocusTarget(finalFocusId)
    if (target && document.activeElement === target) {
      awaitingFocusReturnRef.current = false
      const label = describeFocusTarget(target)
      if (label) {
        onAnnounce?.({ kind: 'focus-return', text: formatFocusReturnAnnouncement(label) })
      }
    }
  }, [finalFocusId, onAnnounce])

  useEffect(() => {
    const wasOpen = wasOpenRef.current
    wasOpenRef.current = open
    if (!wasOpen && open) {
      awaitingFocusReturnRef.current = false
      onAnnounce?.({ kind: '', text: '' })
      return
    }
    if (!wasOpen || open) {
      return
    }
    const confirmedSelectionTarget = consumePendingSelection?.() ?? null
    if (confirmedSelectionTarget) {
      awaitingFocusReturnRef.current = false
      onAnnounce?.({ kind: 'selection', text: formatPickerSrSelected(confirmedSelectionTarget) })
      return
    }
    onClearFilterAnnouncement?.()
    awaitingFocusReturnRef.current = true
    confirmFocusReturn()
    if (!awaitingFocusReturnRef.current) {
      return
    }
    const handleFocusIn = (event: FocusEvent) => {
      if (!awaitingFocusReturnRef.current) {
        return
      }
      if (event.target instanceof Node && panelRef.current?.contains(event.target)) {
        return
      }
      confirmFocusReturn()
      awaitingFocusReturnRef.current = false
    }
    document.addEventListener('focusin', handleFocusIn, true)
    queueMicrotask(confirmFocusReturn)
    return () => {
      document.removeEventListener('focusin', handleFocusIn, true)
    }
  }, [confirmFocusReturn, consumePendingSelection, onAnnounce, onClearFilterAnnouncement, open])

  return (
    <DialogOverlay
      className="fixed inset-0 z-30 grid place-items-center p-5 pointer-events-none"
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && open) {
          onDismiss()
        }
      }}
      onOpenChangeComplete={(nextOpen) => {
        if (!nextOpen) {
          confirmFocusReturn()
          onClosed?.()
        }
      }}
      modal
      disablePointerDismissal
    >
      <DialogBackdrop
        className={OPTIONS_MODAL_BACKDROP_CLASS}
        onClick={() => {
          if (open) {
            onDismiss()
          }
        }}
      />
      <DialogPanel
        ref={panelRef}
        layout={modal === 'move' || modal === 'scope' ? 'workspace' : 'centered'}
        className={className}
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        onKeyDown={(event) => handleContainerTabLoop(event, panelRef.current)}
        initialFocus={() => initialFocusRef?.current || true}
        finalFocus={() => {
          return getOptionsFocusTarget(finalFocusId) || true
        }}
      >
        {children}
      </DialogPanel>
    </DialogOverlay>
  )
}

function confirmButtonClass(tone: 'danger' | 'warning') {
  return cx(
    OPTIONS_MODAL_BUTTON_CLASS,
    tone === 'danger' ? OPTIONS_MODAL_DANGER_BUTTON_CLASS : OPTIONS_MODAL_PRIMARY_BUTTON_CLASS
  )
}

function ConfirmModal({
  onAnnounce,
  onClearFilterAnnouncement
}: {
  onAnnounce: (announcement: OptionsModalAnnouncement) => void
  onClearFilterAnnouncement: () => void
}) {
  const confirm = useConfirmModalState()
  const cancelConfirmRef = useRef<HTMLElement | null>(null)

  return (
    <ModalBackdrop
      labelledBy="confirm-modal-title"
      describedBy="confirm-modal-copy"
      initialFocusRef={cancelConfirmRef}
      finalFocusId={confirm.finalFocusId}
      modal="confirm"
      open={confirm.open}
      onAnnounce={onAnnounce}
      onClearFilterAnnouncement={onClearFilterAnnouncement}
      onDismiss={() => handleOptionsModalAction({ action: 'dismiss', modal: 'confirm', requestId: confirm.requestId })}
    >
      <>
        <h2 id="confirm-modal-title" className={OPTIONS_MODAL_TITLE_CLASS}>{confirm.title}</h2>
        {confirm.copy.includes('\n') ? (
          <div id="confirm-modal-copy" className={OPTIONS_MODAL_COPY_GROUP_CLASS}>
            {confirm.copy.split('\n').map((line, index) => (
              <p key={index} className="m-0">{line}</p>
            ))}
          </div>
        ) : (
          <p id="confirm-modal-copy" className={OPTIONS_MODAL_COPY_CLASS}>{confirm.copy}</p>
        )}
        <div className={OPTIONS_MODAL_ACTIONS_CLASS}>
          <Button
            className={OPTIONS_MODAL_BUTTON_CLASS}
            ref={cancelConfirmRef}
            type="button"
            variant="secondary"
            onClick={() => handleOptionsModalAction({ action: 'cancel', modal: 'confirm', requestId: confirm.requestId })}
          >
            {confirm.cancelLabel}
          </Button>
          {confirm.holdToConfirm ? (confirm.open ? (
            <HoldConfirmButton
              key={confirm.requestId}
              className={confirmButtonClass(confirm.tone)}
              type="button"
              variant="danger"
              label={confirm.confirmLabel}
              onConfirm={() => handleOptionsModalAction({ action: 'confirm', modal: 'confirm', requestId: confirm.requestId })}
            />
          ) : (
            <Button
              className={confirmButtonClass(confirm.tone)}
              type="button"
              variant="danger"
              disabled
            >
              {`按住${confirm.confirmLabel}`}
            </Button>
          )) : (
            <Button
              className={confirmButtonClass(confirm.tone)}
              type="button"
              variant={confirm.tone === 'danger' ? 'danger' : 'primary'}
              onClick={() => handleOptionsModalAction({ action: 'confirm', modal: 'confirm', requestId: confirm.requestId })}
            >
              {confirm.confirmLabel}
            </Button>
          )}
        </div>
      </>
    </ModalBackdrop>
  )
}

/** The scope the controller really uses; a refused selection leaves it unchanged. */
function readScopeFolderId(finalFocusId: string): string {
  return String((finalFocusId === 'ai-scope-trigger' ? aiNamingState : availabilityState).scopeFolderId || '')
}

function isMoveModalLocked(): boolean {
  const modalSnapshot = getOptionsModalsSnapshot().move
  const listSnapshot = getFolderPickerResultsSnapshot('move')
  return (
    modalSnapshot.open &&
    listSnapshot.treeOptions.length > 0 &&
    listSnapshot.treeOptions.every((option) => option.disabled)
  )
}

function MoveModal({
  onAnnounce,
  onClearFilterAnnouncement
}: {
  onAnnounce: (announcement: OptionsModalAnnouncement) => void
  onClearFilterAnnouncement: () => void
}) {
  const move = useMoveModalState()
  const moveSearchRef = useRef<HTMLInputElement | null>(null)
  const moveListRef = useRef<HTMLDivElement | null>(null)
  const pendingSelectionRef = useRef<{ folderId: string; target: string } | null>(null)
  const hasQuery = Boolean(move.query.trim())
  const isLocked = useCallback(() => {
    return pendingSelectionRef.current !== null || isMoveModalLocked()
  }, [])
  const clearPendingSelection = useCallback(() => {
    if (isLocked()) {
      return
    }
    pendingSelectionRef.current = null
  }, [isLocked])
  const consumePendingSelection = useCallback(() => {
    const target = pendingSelectionRef.current?.target ?? null
    pendingSelectionRef.current = null
    return target
  }, [])
  const clearQuery = () => {
    clearPendingSelection()
    moveSearchRef.current?.focus({ preventScroll: true })
    handleOptionsModalAction({ action: 'search-change', modal: 'move', query: '' })
  }

  return (
    <ModalBackdrop
      labelledBy="move-modal-title"
      describedBy="move-modal-copy"
      className={OPTIONS_MODAL_WIDE_PANEL_CLASS}
      consumePendingSelection={consumePendingSelection}
      initialFocusRef={moveSearchRef}
      finalFocusId={move.finalFocusId}
      modal="move"
      onAnnounce={onAnnounce}
      onClearFilterAnnouncement={onClearFilterAnnouncement}
      onDismiss={() => {
        handleOptionsModalAction({ action: 'dismiss', modal: 'move' })
        if (!getOptionsModalsSnapshot().move.open) {
          pendingSelectionRef.current = null
        }
      }}
      open={move.open}
    >
      <>
        <DialogHeader className="flex items-start justify-between gap-3">
          <h2 id="move-modal-title" className={OPTIONS_MODAL_TITLE_CLASS}>批量移动书签</h2>
          <CloseButton label={T06_PICKER_DIALOG_CLOSE_ARIA} variant="ghost" size="icon" className="shrink-0"
            onClick={() => {
              handleOptionsModalAction({ action: 'cancel', modal: 'move' })
              if (!getOptionsModalsSnapshot().move.open) {
                pendingSelectionRef.current = null
              }
            }} />
        </DialogHeader>
        <p id="move-modal-copy" className={OPTIONS_MODAL_COPY_CLASS}>
          {move.copy}
        </p>
        <label className={OPTIONS_MODAL_SEARCH_CLASS} htmlFor="move-search-input">
          <span className={OPTIONS_MODAL_SEARCH_LABEL_CLASS}>搜索目标文件夹</span>
          <Icon name="Search" size={14} aria-hidden="true" />
          <Input
            unstyled
            id="move-search-input"
            ref={moveSearchRef}
            className={OPTIONS_MODAL_SEARCH_INPUT_CLASS}
            type="search"
            placeholder={T06_PICKER_SEARCH_ARIA}
            aria-label={T06_PICKER_SEARCH_ARIA}
            aria-controls="move-folder-results"
            value={move.query}
            onValueChange={(query) => {
              clearPendingSelection()
              handleOptionsModalAction({
                action: 'search-change',
                modal: 'move',
                query
              })
            }}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
                return
              }
              event.preventDefault()
              handleFolderPickerAction({
                action: 'search-keydown',
                key: event.key,
                kind: 'move'
              })
            }}
          />
          <Button
            unstyled
            type="button"
            aria-label={T06_PICKER_CLEAR_SEARCH_ARIA}
            tabIndex={hasQuery ? 0 : -1}
            inert={!hasQuery || undefined}
            className={cx(
              SEARCH_CLEAR_BUTTON_CLASS,
              'transition-[opacity,visibility,background-color,color] [transition-behavior:allow-discrete]',
              hasQuery ? 'opacity-100' : 'invisible opacity-0 pointer-events-none'
            )}
            onClick={clearQuery}
          >
            <Icon name="X" size={13} aria-hidden="true" />
          </Button>
        </label>
        <DialogBody
          ref={moveListRef}
          id="move-folder-results"
          className={OPTIONS_MODAL_RESULTS_CLASS}
          role="tree"
          aria-label={T06_PICKER_TREE_ARIA}
        >
          <FolderPickerResults
            kind="move"
            listRef={moveListRef}
            onAnnounce={onAnnounce}
            onClearFilterAnnouncement={onClearFilterAnnouncement}
            onClearPendingSelection={clearPendingSelection}
            onSelectAttempt={(folderId, target) => {
              if (isMoveModalLocked()) {
                pendingSelectionRef.current = { folderId, target }
              }
            }}
            open={move.open}
            onClearQuery={clearQuery}
          />
        </DialogBody>
      </>
    </ModalBackdrop>
  )
}

function ScopeModal({
  onAnnounce,
  onClearFilterAnnouncement
}: {
  onAnnounce: (announcement: OptionsModalAnnouncement) => void
  onClearFilterAnnouncement: () => void
}) {
  const scope = useScopeModalState()
  const scopeSearchRef = useRef<HTMLInputElement | null>(null)
  const scopeListRef = useRef<HTMLDivElement | null>(null)
  const pendingSelectionRef = useRef<string | null>(null)
  const scopeBeforeSelectRef = useRef('')
  const hasQuery = Boolean(scope.query.trim())

  const clearPendingSelection = useCallback(() => {
    pendingSelectionRef.current = null
  }, [])

  const consumePendingSelection = useCallback(() => {
    const target = pendingSelectionRef.current
    pendingSelectionRef.current = null
    return target
  }, [])

  const clearQuery = () => {
    clearPendingSelection()
    scopeSearchRef.current?.focus({ preventScroll: true })
    handleOptionsModalAction({ action: 'search-change', modal: 'scope', query: '' })
  }

  return (
    <ModalBackdrop
      labelledBy="scope-modal-title"
      describedBy="scope-modal-copy"
      className={OPTIONS_MODAL_WIDE_PANEL_CLASS}
      consumePendingSelection={consumePendingSelection}
      initialFocusRef={scopeSearchRef}
      finalFocusId={scope.finalFocusId}
      modal="scope"
      onAnnounce={onAnnounce}
      onClearFilterAnnouncement={onClearFilterAnnouncement}
      onDismiss={() => {
        clearPendingSelection()
        handleOptionsModalAction({ action: 'dismiss', modal: 'scope' })
      }}
      open={scope.open}
    >
      <>
        <DialogHeader className="flex items-start justify-between gap-3">
          <h2 id="scope-modal-title" className={OPTIONS_MODAL_TITLE_CLASS}>选择筛选文件夹</h2>
          <CloseButton label={T06_PICKER_DIALOG_CLOSE_ARIA} variant="ghost" size="icon" className="shrink-0"
            onClick={() => {
              clearPendingSelection()
              handleOptionsModalAction({ action: 'cancel', modal: 'scope' })
            }} />
        </DialogHeader>
        <p id="scope-modal-copy" className={OPTIONS_MODAL_COPY_CLASS}>
          {scope.copy}
        </p>
        <label className={OPTIONS_MODAL_SEARCH_CLASS} htmlFor="scope-search-input">
          <span className={OPTIONS_MODAL_SEARCH_LABEL_CLASS}>搜索文件夹</span>
          <Icon name="Search" size={14} aria-hidden="true" />
          <Input
            unstyled
            id="scope-search-input"
            ref={scopeSearchRef}
            className={OPTIONS_MODAL_SEARCH_INPUT_CLASS}
            type="search"
            placeholder={T06_PICKER_SEARCH_ARIA}
            aria-label={T06_PICKER_SEARCH_ARIA}
            aria-controls="scope-folder-results"
            value={scope.query}
            onValueChange={(query) => {
              clearPendingSelection()
              handleOptionsModalAction({
                action: 'search-change',
                modal: 'scope',
                query
              })
            }}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
                return
              }
              event.preventDefault()
              handleFolderPickerAction({
                action: 'search-keydown',
                key: event.key,
                kind: 'scope'
              })
            }}
          />
          <Button
            unstyled
            type="button"
            aria-label={T06_PICKER_CLEAR_SEARCH_ARIA}
            tabIndex={hasQuery ? 0 : -1}
            inert={!hasQuery || undefined}
            className={cx(
              SEARCH_CLEAR_BUTTON_CLASS,
              'transition-[opacity,visibility,background-color,color] [transition-behavior:allow-discrete]',
              hasQuery ? 'opacity-100' : 'invisible opacity-0 pointer-events-none'
            )}
            onClick={clearQuery}
          >
            <Icon name="X" size={13} aria-hidden="true" />
          </Button>
        </label>
        <DialogBody
          ref={scopeListRef}
          id="scope-folder-results"
          className={OPTIONS_MODAL_RESULTS_CLASS}
          role="tree"
          aria-label={T06_PICKER_TREE_ARIA}
        >
          <FolderPickerResults
            kind="scope"
            listRef={scopeListRef}
            onAnnounce={onAnnounce}
            onBeforeSelectAttempt={() => {
              scopeBeforeSelectRef.current = readScopeFolderId(scope.finalFocusId)
            }}
            onClearFilterAnnouncement={onClearFilterAnnouncement}
            onClearPendingSelection={clearPendingSelection}
            onSelectAttempt={(folderId, target) => {
              const accepted = readScopeFolderId(scope.finalFocusId) === folderId
              if (accepted && scopeBeforeSelectRef.current !== folderId) {
                pendingSelectionRef.current = target
              }
            }}
            open={scope.open}
            onClearQuery={clearQuery}
          />
        </DialogBody>
      </>
    </ModalBackdrop>
  )
}

export function OptionsModals() {
  const [announcement, setAnnouncement] = useState<OptionsModalAnnouncement>({ kind: '', text: '' })
  const handleAnnounce = useCallback((next: OptionsModalAnnouncement) => {
    setAnnouncement((current) => {
      if (next.kind === 'focus-return' && current.kind === 'selection') {
        return current
      }
      return next
    })
  }, [])
  const clearFilterAnnouncement = useCallback(() => {
    setAnnouncement((current) => (current.kind === 'filter' ? { kind: '', text: '' } : current))
  }, [])

  return (
    <>
      <ConfirmModal onAnnounce={handleAnnounce} onClearFilterAnnouncement={clearFilterAnnouncement} />
      <MoveModal onAnnounce={handleAnnounce} onClearFilterAnnouncement={clearFilterAnnouncement} />
      <ScopeModal onAnnounce={handleAnnounce} onClearFilterAnnouncement={clearFilterAnnouncement} />
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement.text}
      </div>
    </>
  )
}
