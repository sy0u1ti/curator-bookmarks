export type OptionsModalKey = 'confirm' | 'move' | 'scope'

type OptionsModalAction = 'cancel' | 'confirm' | 'dismiss' | 'search-change'

export type OptionsModalActionDetail =
  | { modal: 'confirm'; action: Exclude<OptionsModalAction, 'search-change'>; requestId: number }
  | { modal: Exclude<OptionsModalKey, 'confirm'>; action: OptionsModalAction; query?: string }

interface ConfirmModalState {
  requestId: number
  holdToConfirm: boolean
  cancelLabel: string
  confirmLabel: string
  copy: string
  finalFocusId?: string
  open: boolean
  tone: 'danger' | 'warning'
  title: string
}

interface MoveModalState {
  copy: string
  finalFocusId: string
  open: boolean
  query: string
}

interface ScopeModalState {
  copy: string
  finalFocusId: string
  open: boolean
  query: string
}

export interface OptionsModalsState {
  confirm: ConfirmModalState
  move: MoveModalState
  scope: ScopeModalState
}
