import { useRef, type ReactNode, type RefObject } from 'react'
import { Button } from '../../ui/base/Button'
import { HoldConfirmButton } from '../../ui/actions/HoldConfirmButton'
import { DialogBackdrop, DialogBody, DialogHeader, DialogOverlay, DialogPanel } from '../../ui/base/Dialog'
import { CloseButton } from '../../ui/base/CloseButton'
import { Input } from '../../ui/base/Input'
import { Icon } from '../../ui/icons/Icon'
import { cx } from '../../ui/base/utils'
import { handleFolderPickerAction, handleOptionsModalAction } from '../options-controller'
import { FolderPickerResults } from './FolderPickerResults.js'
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
  useConfirmModalState,
  useMoveModalState,
  useScopeModalState
} from './options-modals-store.js'
import type { OptionsModalKey } from './options-modals-types.js'

function ModalBackdrop({
  labelledBy,
  describedBy,
  className = OPTIONS_MODAL_PANEL_CLASS,
  finalFocusId,
  initialFocusRef,
  modal,
  open,
  onDismiss,
  onClosed,
  children
}: {
  labelledBy: string
  describedBy?: string
  className?: string
  finalFocusId?: string
  initialFocusRef?: RefObject<HTMLElement | null>
  modal: OptionsModalKey
  open: boolean
  onDismiss: () => void
  onClosed?: () => void
  children: ReactNode
}) {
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
        if (!nextOpen) onClosed?.()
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
        layout={modal === 'move' || modal === 'scope' ? 'workspace' : 'centered'}
        className={className}
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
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

function ConfirmModal() {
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

function MoveModal() {
  const move = useMoveModalState()
  const moveSearchRef = useRef<HTMLInputElement | null>(null)
  const moveListRef = useRef<HTMLDivElement | null>(null)

  return (
    <ModalBackdrop
      labelledBy="move-modal-title"
      describedBy="move-modal-copy"
      className={OPTIONS_MODAL_WIDE_PANEL_CLASS}
      initialFocusRef={moveSearchRef}
      finalFocusId={move.finalFocusId}
      modal="move"
      onDismiss={() => handleOptionsModalAction({ action: 'dismiss', modal: 'move' })}
      open={move.open}
    >
      <>
        <DialogHeader className="flex items-start justify-between gap-3">
          <h2 id="move-modal-title" className={OPTIONS_MODAL_TITLE_CLASS}>批量移动书签</h2>
          <CloseButton label="取消批量移动书签" variant="ghost" size="icon" className="shrink-0"
            onClick={() => handleOptionsModalAction({ action: 'cancel', modal: 'move' })} />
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
            placeholder="搜索文件夹名称或路径"
            aria-label="搜索移动目标文件夹"
            aria-controls="move-folder-results"
            value={move.query}
            onValueChange={(query) => handleOptionsModalAction({
              action: 'search-change',
              modal: 'move',
              query
            })}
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
        </label>
        <DialogBody
          ref={moveListRef}
          id="move-folder-results"
          className={OPTIONS_MODAL_RESULTS_CLASS}
          role="tree"
          aria-label="移动目标文件夹"
        >
          <FolderPickerResults
            kind="move"
            listRef={moveListRef}
            open={move.open}
            searchInputRef={moveSearchRef}
            onClearQuery={() => {
              handleOptionsModalAction({ action: 'search-change', modal: 'move', query: '' })
              moveSearchRef.current?.focus({ preventScroll: true })
            }}
          />
        </DialogBody>
      </>
    </ModalBackdrop>
  )
}

function ScopeModal() {
  const scope = useScopeModalState()
  const scopeSearchRef = useRef<HTMLInputElement | null>(null)
  const scopeListRef = useRef<HTMLDivElement | null>(null)

  return (
    <ModalBackdrop
      labelledBy="scope-modal-title"
      describedBy="scope-modal-copy"
      className={OPTIONS_MODAL_WIDE_PANEL_CLASS}
      initialFocusRef={scopeSearchRef}
      finalFocusId={scope.finalFocusId}
      modal="scope"
      onDismiss={() => handleOptionsModalAction({ action: 'dismiss', modal: 'scope' })}
      open={scope.open}
    >
      <>
        <DialogHeader className="flex items-start justify-between gap-3">
          <h2 id="scope-modal-title" className={OPTIONS_MODAL_TITLE_CLASS}>选择筛选文件夹</h2>
          <CloseButton label="关闭筛选文件夹弹窗" variant="ghost" size="icon" className="shrink-0"
            onClick={() => handleOptionsModalAction({ action: 'cancel', modal: 'scope' })} />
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
            placeholder="搜索文件夹名称或路径"
            aria-label="搜索筛选文件夹"
            aria-controls="scope-folder-results"
            value={scope.query}
            onValueChange={(query) => handleOptionsModalAction({
              action: 'search-change',
              modal: 'scope',
              query
            })}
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
        </label>
        <DialogBody
          ref={scopeListRef}
          id="scope-folder-results"
          className={OPTIONS_MODAL_RESULTS_CLASS}
          role="tree"
          aria-label="筛选文件夹"
        >
          <FolderPickerResults
            kind="scope"
            listRef={scopeListRef}
            open={scope.open}
            searchInputRef={scopeSearchRef}
            onClearQuery={() => {
              handleOptionsModalAction({ action: 'search-change', modal: 'scope', query: '' })
              scopeSearchRef.current?.focus({ preventScroll: true })
            }}
          />
        </DialogBody>
      </>
    </ModalBackdrop>
  )
}

export function OptionsModals() {
  return (
    <>
      <ConfirmModal />
      <MoveModal />
      <ScopeModal />
    </>
  )
}
