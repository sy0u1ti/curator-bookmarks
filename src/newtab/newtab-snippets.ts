import { getLocalStorage, setLocalStorage, withLocalStorageTransaction } from '../shared/storage.js'
import {
  EDITABLE_SNIPPET_CATEGORIES,
  MAX_SNIPPETS,
  MAX_SNIPPET_CONTENT_LENGTH,
  MAX_SNIPPET_ID_LENGTH,
  MAX_SNIPPET_TITLE_LENGTH,
  NEWTAB_SNIPPETS_STORAGE_KEY,
  SNIPPET_CATEGORIES,
  SNIPPET_CATEGORY_LABELS,
  cleanSnippetContent,
  cleanSnippetId,
  cleanSnippetTitle,
  createDefaultNewtabSnippetsState,
  filterSnippets,
  isSnippetCategory,
  isSnippetCategoryFilter,
  normalizeNewtabSnippetsState,
  sortSnippets,
  type NewtabSnippetItem,
  type NewtabSnippetsState,
  type SnippetCategory,
  type SnippetCategoryFilter
} from '../shared/newtab-snippets-core.js'

export {
  EDITABLE_SNIPPET_CATEGORIES,
  MAX_SNIPPETS,
  MAX_SNIPPET_CONTENT_LENGTH,
  MAX_SNIPPET_ID_LENGTH,
  MAX_SNIPPET_TITLE_LENGTH,
  NEWTAB_SNIPPETS_STORAGE_KEY,
  SNIPPET_CATEGORIES,
  SNIPPET_CATEGORY_LABELS,
  cleanSnippetContent,
  cleanSnippetId,
  cleanSnippetTitle,
  createDefaultNewtabSnippetsState,
  filterSnippets,
  isSnippetCategory,
  isSnippetCategoryFilter,
  normalizeNewtabSnippetsState,
  sortSnippets,
  type NewtabSnippetItem,
  type NewtabSnippetsState,
  type SnippetCategory,
  type SnippetCategoryFilter
}

export interface AddNewtabSnippetInput {
  id?: string
  title: string
  content: string
  category?: SnippetCategory
  pinned?: boolean
}

export interface UpdateNewtabSnippetInput {
  title?: string
  content?: string
  category?: SnippetCategory
  pinned?: boolean
}

export type NewtabSnippetMutationResult =
  | { ok: true; state: NewtabSnippetsState; item: NewtabSnippetItem }
  | { ok: false; error: string }

export interface NewtabSnippetsMutationOutcome<TResult = NewtabSnippetsState> {
  nextState: NewtabSnippetsState
  result: TResult
  changed?: boolean
}

export interface StarterSnippetTemplate {
  id: string
  title: string
  category: SnippetCategory
  content: string
}

export const STARTER_NEWTAB_SNIPPETS: readonly StarterSnippetTemplate[] = [
  {
    id: 'starter-git-undo',
    title: 'Git 撤回提交模板',
    category: 'command',
    content: 'git reset --soft HEAD~1\ngit status -sb'
  },
  {
    id: 'starter-weekly-report',
    title: '周报结构模板',
    category: 'template',
    content: '本周完成：\n- \n\n下周计划：\n- \n\n风险与阻塞：\n- 无'
  },
  {
    id: 'starter-code-review',
    title: '代码审查提示词',
    category: 'prompt',
    content:
      '请从正确性、边界条件、性能与可维护性四个角度审查以下改动，按严重程度列出问题并给出最小修复建议：\n'
  }
]

let snippetIdSequence = 0

function nextMonotonicTimestamp(previousUpdatedAt: number, now: number): number {
  const safeNow = Number.isFinite(now) && now > 0 ? Math.floor(now) : Date.now()
  const safePrevious =
    Number.isFinite(previousUpdatedAt) && previousUpdatedAt > 0
      ? Math.floor(previousUpdatedAt)
      : 0
  return Math.max(safeNow, safePrevious + 1)
}

function generateSnippetId(existingIds: ReadonlySet<string>, timestamp: number): string {
  let candidateId = ''
  do {
    snippetIdSequence += 1
    candidateId = `snippet-${timestamp}-${snippetIdSequence}`
  } while (existingIds.has(candidateId))
  return candidateId
}

function isMutationOutcome<TResult>(
  value: NewtabSnippetsMutationOutcome<TResult> | NewtabSnippetsState
): value is NewtabSnippetsMutationOutcome<TResult> {
  return typeof value === 'object' && value !== null && 'nextState' in value && 'result' in value
}

export function addNewtabSnippet(
  state: NewtabSnippetsState,
  input: AddNewtabSnippetInput,
  now = Date.now()
): NewtabSnippetMutationResult {
  const title = cleanSnippetTitle(input?.title)
  if (!title) {
    return { ok: false, error: '请输入片段标题' }
  }
  const content = cleanSnippetContent(input?.content)
  if (!content) {
    return { ok: false, error: '请输入片段内容' }
  }
  if (state.items.length >= MAX_SNIPPETS) {
    return { ok: false, error: `最多保存 ${MAX_SNIPPETS} 条常用片段` }
  }

  const timestamp = nextMonotonicTimestamp(state.updatedAt, now)
  const existingIds = new Set(state.items.map((item) => item.id))
  const requestedId = cleanSnippetId(input?.id)
  const entryId =
    requestedId && !existingIds.has(requestedId)
      ? requestedId
      : generateSnippetId(existingIds, timestamp)

  const category: SnippetCategory = isSnippetCategory(input?.category) ? input.category : 'other'
  const item: NewtabSnippetItem = {
    id: entryId,
    title,
    content,
    category,
    pinned: input?.pinned === true,
    copyCount: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
    lastCopiedAt: null
  }

  return {
    ok: true,
    item,
    state: {
      version: 1,
      updatedAt: timestamp,
      items: [item, ...state.items]
    }
  }
}

export function updateNewtabSnippet(
  state: NewtabSnippetsState,
  snippetId: string,
  patch: UpdateNewtabSnippetInput,
  now = Date.now()
): NewtabSnippetMutationResult {
  const targetId = cleanSnippetId(snippetId)
  const targetIndex = state.items.findIndex((item) => item.id === targetId)
  if (targetIndex < 0) {
    return { ok: false, error: '未找到要编辑的片段' }
  }

  const existing = state.items[targetIndex]
  const nextTitle = patch.title !== undefined ? cleanSnippetTitle(patch.title) : existing.title
  if (!nextTitle) {
    return { ok: false, error: '请输入片段标题' }
  }
  const nextContent =
    patch.content !== undefined ? cleanSnippetContent(patch.content) : existing.content
  if (!nextContent) {
    return { ok: false, error: '请输入片段内容' }
  }

  const nextCategory: SnippetCategory =
    patch.category !== undefined && isSnippetCategory(patch.category)
      ? patch.category
      : existing.category
  const nextPinned = patch.pinned !== undefined ? patch.pinned === true : existing.pinned
  const timestamp = nextMonotonicTimestamp(state.updatedAt, now)

  const updatedItem: NewtabSnippetItem = {
    ...existing,
    title: nextTitle,
    content: nextContent,
    category: nextCategory,
    pinned: nextPinned,
    updatedAt: timestamp
  }
  const nextItems = state.items.map((item, itemIndex) =>
    itemIndex === targetIndex ? updatedItem : item
  )

  return {
    ok: true,
    item: updatedItem,
    state: {
      version: 1,
      updatedAt: timestamp,
      items: nextItems
    }
  }
}

export function deleteNewtabSnippet(
  state: NewtabSnippetsState,
  snippetId: string,
  now = Date.now()
): NewtabSnippetMutationResult {
  const targetId = cleanSnippetId(snippetId)
  const existing = state.items.find((item) => item.id === targetId)
  if (!existing) {
    return { ok: false, error: '未找到要删除的片段' }
  }

  const timestamp = nextMonotonicTimestamp(state.updatedAt, now)
  return {
    ok: true,
    item: existing,
    state: {
      version: 1,
      updatedAt: timestamp,
      items: state.items.filter((item) => item.id !== targetId)
    }
  }
}

export function restoreNewtabSnippet(
  state: NewtabSnippetsState,
  snapshot: NewtabSnippetItem,
  now = Date.now()
): NewtabSnippetMutationResult {
  const normalizedWrapper = normalizeNewtabSnippetsState({
    version: 1,
    updatedAt: state.updatedAt,
    items: [snapshot]
  })
  const restoredCandidate = normalizedWrapper.items[0]
  if (!restoredCandidate) {
    return { ok: false, error: '无法恢复无效片段' }
  }
  if (state.items.some((item) => item.id === restoredCandidate.id)) {
    return { ok: false, error: '该片段已存在' }
  }
  if (state.items.length >= MAX_SNIPPETS) {
    return { ok: false, error: `最多保存 ${MAX_SNIPPETS} 条常用片段` }
  }

  const timestamp = nextMonotonicTimestamp(state.updatedAt, now)
  return {
    ok: true,
    item: restoredCandidate,
    state: {
      version: 1,
      updatedAt: timestamp,
      items: [restoredCandidate, ...state.items]
    }
  }
}

export function togglePinNewtabSnippet(
  state: NewtabSnippetsState,
  snippetId: string,
  now = Date.now()
): NewtabSnippetMutationResult {
  const targetId = cleanSnippetId(snippetId)
  const targetIndex = state.items.findIndex((item) => item.id === targetId)
  if (targetIndex < 0) {
    return { ok: false, error: '未找到要置顶的片段' }
  }

  const existing = state.items[targetIndex]
  const timestamp = nextMonotonicTimestamp(state.updatedAt, now)
  const updatedItem: NewtabSnippetItem = {
    ...existing,
    pinned: !existing.pinned,
    updatedAt: timestamp
  }
  const nextItems = state.items.map((item, itemIndex) =>
    itemIndex === targetIndex ? updatedItem : item
  )

  return {
    ok: true,
    item: updatedItem,
    state: {
      version: 1,
      updatedAt: timestamp,
      items: nextItems
    }
  }
}

export function recordSnippetCopy(
  state: NewtabSnippetsState,
  snippetId: string,
  now = Date.now()
): NewtabSnippetMutationResult {
  const targetId = cleanSnippetId(snippetId)
  const targetIndex = state.items.findIndex((item) => item.id === targetId)
  if (targetIndex < 0) {
    return { ok: false, error: '未找到要复制的片段' }
  }

  const existing = state.items[targetIndex]
  const timestamp = nextMonotonicTimestamp(state.updatedAt, now)
  const updatedItem: NewtabSnippetItem = {
    ...existing,
    copyCount: Math.min(Number.MAX_SAFE_INTEGER, existing.copyCount + 1),
    lastCopiedAt: timestamp
  }
  const nextItems = state.items.map((item, itemIndex) =>
    itemIndex === targetIndex ? updatedItem : item
  )

  return {
    ok: true,
    item: updatedItem,
    state: {
      version: 1,
      updatedAt: timestamp,
      items: nextItems
    }
  }
}

export async function loadNewtabSnippetsState(): Promise<NewtabSnippetsState> {
  const stored = await getLocalStorage([NEWTAB_SNIPPETS_STORAGE_KEY])
  return normalizeNewtabSnippetsState(stored[NEWTAB_SNIPPETS_STORAGE_KEY])
}

export async function saveNewtabSnippetsState(
  state: NewtabSnippetsState
): Promise<NewtabSnippetsState> {
  const normalized = normalizeNewtabSnippetsState(state)
  await setLocalStorage({ [NEWTAB_SNIPPETS_STORAGE_KEY]: normalized })
  return normalized
}

export async function mutateNewtabSnippetsState<TResult>(
  updater: (current: NewtabSnippetsState) => NewtabSnippetsMutationOutcome<TResult>
): Promise<{ state: NewtabSnippetsState; result: TResult }>
export async function mutateNewtabSnippetsState(
  updater: (current: NewtabSnippetsState) => NewtabSnippetsState
): Promise<{ state: NewtabSnippetsState; result: NewtabSnippetsState }>
export async function mutateNewtabSnippetsState<TResult = NewtabSnippetsState>(
  updater: (
    current: NewtabSnippetsState
  ) => NewtabSnippetsMutationOutcome<TResult> | NewtabSnippetsState
): Promise<{ state: NewtabSnippetsState; result: TResult }> {
  return withLocalStorageTransaction(async (transaction) => {
    const stored = await getLocalStorage([NEWTAB_SNIPPETS_STORAGE_KEY])
    const current = normalizeNewtabSnippetsState(stored[NEWTAB_SNIPPETS_STORAGE_KEY])
    const outcome = updater(current)
    if (isMutationOutcome(outcome)) {
      const normalized = normalizeNewtabSnippetsState(outcome.nextState)
      if (outcome.changed !== false) {
        await setLocalStorage({ [NEWTAB_SNIPPETS_STORAGE_KEY]: normalized }, { transaction })
      }
      return { state: normalized, result: outcome.result }
    }
    const normalized = normalizeNewtabSnippetsState(outcome)
    await setLocalStorage({ [NEWTAB_SNIPPETS_STORAGE_KEY]: normalized }, { transaction })
    return { state: normalized, result: normalized as unknown as TResult }
  })
}
