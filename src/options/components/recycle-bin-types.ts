export interface RecycleEntryViewModel {
  bookmarkId: string
  deletedAt: number
  index: number
  parentId: string
  path: string
  recycleId: string
  source: string
  title: string
  url: string
}

export type RecycleAction =
  | 'clear-all'
  | 'clear-entry'
  | 'clear-selected'
  | 'clear-selection'
  | 'restore-entry'
  | 'restore-selected'
  | 'retry-read'
  | 'sync'
  | 'select-all'
  | 'toggle-entry'

export interface RecycleActionDetail {
  action: RecycleAction
  checked?: boolean
  recycleId?: string
}

export interface RecycleRestoreFeedback {
  id: string
  linkLabel?: string
  message: string
  targetHash?: string
  tone: 'success' | 'warning'
}

export interface RecycleBinState {
  disabled: boolean
  entries: RecycleEntryViewModel[]
  restoreFeedback?: RecycleRestoreFeedback | null
  selectedIds: Set<unknown>
  status: 'loading' | 'ready' | 'pending-sync' | 'read-error'
}
