export const T19_DEFERRED_STATUS = '进入「标签管理」后将自动加载标签清单…'
export const T19_LOADING_STATUS = '正在统计书签与自动归类规则中的标签…'
export const T19_LOADING_METRIC_PLACEHOLDER = '—'
export const T19_LOADING_METRIC_ARIA = '标签数量尚未加载'
export const T19_LOADING_BADGE_PLACEHOLDER = '读取中…'
export const T19_LOADING_CARD_TITLE = '正在准备标签清单'
export const T19_LOADING_CARD_DESC = '正在读取全部书签与自动归类规则中的标签数据，请稍候片刻。'
export const T19_LOADING_SKELETON_LABEL = '正在加载标签清单…'
export const T19_EMPTY_TITLE = '暂无可管理的书签标签'
export const T19_EMPTY_DESC =
  '当前全部书签与自动归类规则中还没有任何标签。你可以在「全部书签」中手动添加标签，或使用「书签智能分析」批量生成标签后再来这里统一管理。'
export const T19_EMPTY_ACTION_BOOKMARKS = '前往全部书签'
export const T19_EMPTY_ACTION_AI = '前往书签智能分析'
export const T19_LOAD_ERROR_TITLE = '标签清单加载失败'
export const T19_LOAD_ERROR_DESC = '暂时无法读取书签或自动归类规则中的标签数据，请点击重新加载。'
export const T19_LOAD_ERROR_RETRY = '重新加载'

export const TAG_MANAGER_RESTING_STATUS =
  '标签更改前会自动创建恢复点，支持一键撤销上次操作。'

export const TAG_MANAGER_STATUS_RESERVE = [
  TAG_MANAGER_RESTING_STATUS,
  T19_DEFERRED_STATUS,
  T19_LOADING_STATUS,
  T19_LOAD_ERROR_DESC
] as const

type TagManagerLoadPhase = 'deferred' | 'loading' | 'error' | 'loaded'

export type TagManagerStatusTone = 'neutral' | 'success' | 'warning' | 'error'

export interface TagManagerLoadState {
  phase: TagManagerLoadPhase
  hasLoadedOnce: boolean
  refreshing: boolean
  activeVersion: number
}

export type TagManagerLoadAction =
  | { type: 'start'; version: number }
  | { type: 'success'; version: number }
  | { type: 'error'; version: number }

export function createInitialTagManagerLoadState(active: boolean): TagManagerLoadState {
  return {
    phase: active ? 'loading' : 'deferred',
    hasLoadedOnce: false,
    refreshing: active,
    activeVersion: 0
  }
}

export function reduceTagManagerLoadState(
  state: TagManagerLoadState,
  action: TagManagerLoadAction
): TagManagerLoadState {
  if (action.type === 'start') {
    if (action.version < state.activeVersion) return state
    return {
      phase: state.hasLoadedOnce ? 'loaded' : 'loading',
      hasLoadedOnce: state.hasLoadedOnce,
      refreshing: true,
      activeVersion: action.version
    }
  }
  if (action.version !== state.activeVersion) {
    return state
  }
  if (action.type === 'success') {
    return {
      phase: 'loaded',
      hasLoadedOnce: true,
      refreshing: false,
      activeVersion: state.activeVersion
    }
  }
  return {
    phase: state.hasLoadedOnce ? 'loaded' : 'error',
    hasLoadedOnce: state.hasLoadedOnce,
    refreshing: false,
    activeVersion: state.activeVersion
  }
}

export interface TagManagerPresentationInput {
  inventoryCount: number
  filteredCount: number
  taggedBookmarkCount: number
  manualTagTypeCount: number
  aiTagTypeCount: number
  statusMessage: string
  statusTone: TagManagerStatusTone
}

export interface TagManagerPresentation {
  metricsLoaded: boolean
  bodyMode: 'loading' | 'error' | 'empty' | 'list'
  badgeText: string
  statusText: string
  statusTone: TagManagerStatusTone
}

export interface TagSourceBreakdownInput {
  manualCount: number
  aiCount: number
  ruleCount: number
}

export function formatTagSourceBreakdown(item: TagSourceBreakdownInput): string {
  const parts: string[] = []
  if (item.manualCount > 0) parts.push(`手动 ${item.manualCount}`)
  if (item.aiCount > 0) parts.push(`AI ${item.aiCount}`)
  if (item.ruleCount > 0) parts.push(`归类规则 ${item.ruleCount}`)
  return parts.join(' · ') || 'AI 0'
}

export function formatTagManagerErrorReason(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim()
  if (typeof error === 'string' && error.trim()) return error.trim()
  const msg = error && typeof error === 'object' ? (error as { message?: unknown }).message : null
  return typeof msg === 'string' && msg.trim() ? msg.trim() : fallback
}

export function formatTagRuleSyncSummary(result: {
  updatedRuleCount: number
  removedRuleCount: number
}): string {
  if (result.updatedRuleCount > 0 && result.removedRuleCount > 0) {
    return `同步更新 ${result.updatedRuleCount} 条自动归类规则并清理 ${result.removedRuleCount} 条空动作规则`
  }
  if (result.updatedRuleCount > 0) return `同步更新 ${result.updatedRuleCount} 条自动归类规则`
  if (result.removedRuleCount > 0) return `同步清理 ${result.removedRuleCount} 条仅含该标签的空动作规则`
  return ''
}

export function deriveTagManagerPresentation(
  loadState: TagManagerLoadState,
  input: TagManagerPresentationInput
): TagManagerPresentation {
  const metricsLoaded = loadState.hasLoadedOnce

  if (!metricsLoaded) {
    if (loadState.phase === 'error') {
      return {
        metricsLoaded: false,
        bodyMode: 'error',
        badgeText: T19_LOADING_BADGE_PLACEHOLDER,
        statusText: TAG_MANAGER_RESTING_STATUS,
        statusTone: 'neutral'
      }
    }
    return {
      metricsLoaded: false,
      bodyMode: 'loading',
      badgeText: T19_LOADING_BADGE_PLACEHOLDER,
      statusText: loadState.phase === 'deferred' ? T19_DEFERRED_STATUS : T19_LOADING_STATUS,
      statusTone: 'neutral'
    }
  }

  const badgeText =
    input.filteredCount === input.inventoryCount
      ? `${input.inventoryCount} 个标签`
      : `${input.filteredCount} / ${input.inventoryCount} 个`

  return {
    metricsLoaded: true,
    bodyMode: input.inventoryCount === 0 ? 'empty' : 'list',
    badgeText,
    statusText: input.statusMessage || TAG_MANAGER_RESTING_STATUS,
    statusTone: input.statusMessage ? input.statusTone : 'neutral'
  }
}

interface TagManagerStorageChange {
  oldValue?: unknown
  newValue?: unknown
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isNoOpBookmarkTagStorageChange(change: TagManagerStorageChange | undefined): boolean {
  if (!change || !isPlainRecord(change.newValue)) return false
  const next = change.newValue
  if (next.migratedTo !== 'indexedDB') return false
  if (
    next.records !== undefined &&
    next.records !== null &&
    (!isPlainRecord(next.records) || Object.keys(next.records).length > 0)
  ) {
    return false
  }
  return Array.isArray(next.changedBookmarkIds) && next.changedBookmarkIds.length === 0
}

export function shouldReloadTagManagerForStorageChanges(
  changes: Record<string, TagManagerStorageChange | undefined>,
  areaName: string,
  bookmarkTagIndexKey: string,
  routingRulesKey: string
): boolean {
  if (areaName !== 'local') return false
  if (Object.prototype.hasOwnProperty.call(changes, routingRulesKey)) return true
  if (!Object.prototype.hasOwnProperty.call(changes, bookmarkTagIndexKey)) return false
  return !isNoOpBookmarkTagStorageChange(changes[bookmarkTagIndexKey])
}
