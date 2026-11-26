import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  MAX_SNIPPETS,
  MAX_SNIPPET_CONTENT_LENGTH,
  MAX_SNIPPET_TITLE_LENGTH,
  NEWTAB_SNIPPETS_STORAGE_KEY,
  SNIPPET_CATEGORIES,
  SNIPPET_CATEGORY_LABELS,
  addNewtabSnippet,
  createDefaultNewtabSnippetsState,
  deleteNewtabSnippet,
  filterSnippets,
  loadNewtabSnippetsState,
  mutateNewtabSnippetsState,
  normalizeNewtabSnippetsState,
  recordSnippetCopy,
  restoreNewtabSnippet,
  saveNewtabSnippetsState,
  sortSnippets,
  togglePinNewtabSnippet,
  updateNewtabSnippet,
  type NewtabSnippetItem,
  type NewtabSnippetsState
} from './newtab-snippets.js'

function createMockChromeStorage(initial: Record<string, unknown> = {}) {
  const store: Record<string, unknown> = { ...initial }
  let getDelayMs = 0
  let setDelayMs = 0
  let setCallCount = 0

  const chromeMock = {
    runtime: {
      lastError: undefined as { message: string } | undefined
    },
    storage: {
      local: {
        get(keys: string | string[] | null, callback: (items: Record<string, unknown>) => void) {
          const deliver = () => {
            if (keys === null) {
              callback({ ...store })
              return
            }
            const keyList = Array.isArray(keys) ? keys : [keys]
            const picked: Record<string, unknown> = {}
            for (const key of keyList) {
              if (key in store) {
                picked[key] = structuredClone(store[key])
              }
            }
            callback(picked)
          }
          if (getDelayMs > 0) {
            setTimeout(deliver, getDelayMs)
          } else {
            deliver()
          }
        },
        set(payload: Record<string, unknown>, callback: () => void) {
          setCallCount += 1
          const commit = () => {
            for (const [key, value] of Object.entries(payload)) {
              store[key] = structuredClone(value)
            }
            callback()
          }
          if (setDelayMs > 0) {
            setTimeout(commit, setDelayMs)
          } else {
            commit()
          }
        }
      }
    }
  }

  return {
    store,
    chromeMock,
    getSetCallCount: () => setCallCount,
    setDelays(nextGetDelayMs: number, nextSetDelayMs: number) {
      getDelayMs = nextGetDelayMs
      setDelayMs = nextSetDelayMs
    }
  }
}

function buildSnippet(overrides: Partial<NewtabSnippetItem> = {}): NewtabSnippetItem {
  return {
    id: 'snippet-base',
    title: '默认片段',
    content: 'echo hello',
    category: 'command',
    pinned: false,
    copyCount: 0,
    createdAt: 1000,
    updatedAt: 1000,
    lastCopiedAt: null,
    ...overrides
  }
}

test('createDefaultNewtabSnippetsState returns clean default state and rejects invalid timestamps', () => {
  const fresh = createDefaultNewtabSnippetsState()
  assert.deepEqual(fresh, { version: 1, updatedAt: 0, items: [] })
  assert.equal(createDefaultNewtabSnippetsState(1234.9).updatedAt, 1234)
  assert.equal(createDefaultNewtabSnippetsState(-50).updatedAt, 0)
  assert.equal(createDefaultNewtabSnippetsState(Number.NaN).updatedAt, 0)
  assert.equal(createDefaultNewtabSnippetsState(Number.POSITIVE_INFINITY).updatedAt, 0)
  assert.deepEqual(SNIPPET_CATEGORIES, ['all', 'command', 'template', 'prompt', 'other'])
  assert.equal(SNIPPET_CATEGORY_LABELS.prompt, '提示词')
})

test('normalizeNewtabSnippetsState safely handles null, primitives, and malformed payloads', () => {
  assert.deepEqual(normalizeNewtabSnippetsState(null), createDefaultNewtabSnippetsState(0))
  assert.deepEqual(normalizeNewtabSnippetsState(undefined), createDefaultNewtabSnippetsState(0))
  assert.deepEqual(normalizeNewtabSnippetsState('invalid'), createDefaultNewtabSnippetsState(0))
  assert.deepEqual(normalizeNewtabSnippetsState([]), createDefaultNewtabSnippetsState(0))
  assert.deepEqual(
    normalizeNewtabSnippetsState({
      version: 99,
      updatedAt: -10,
      items: 'not-an-array'
    }),
    createDefaultNewtabSnippetsState(0)
  )
})

test('normalizeNewtabSnippetsState strips control chars in titles while preserving multiline content', () => {
  const normalized = normalizeNewtabSnippetsState({
    version: 1,
    updatedAt: 5000.8,
    items: [
      {
        id: ' multiline-1 \n\u0000 ',
        title: '  Git\u0000\u0007  \n\t 撤回\u200B提交  ',
        content: 'git reset --soft HEAD~1\r\n  git status\u0000 -sb\rgit log -1\u200B',
        category: 'command',
        pinned: true,
        copyCount: 3.9,
        createdAt: 2000,
        updatedAt: 3000,
        lastCopiedAt: 4000.7
      }
    ]
  })

  assert.equal(normalized.updatedAt, 5000)
  assert.equal(normalized.items.length, 1)
  const item = normalized.items[0]
  assert.equal(item.id, 'multiline-1')
  assert.equal(item.title, 'Git 撤回提交')
  assert.equal(item.content, 'git reset --soft HEAD~1\n  git status -sb\ngit log -1')
  assert.equal(item.category, 'command')
  assert.equal(item.pinned, true)
  assert.equal(item.copyCount, 3)
  assert.equal(item.lastCopiedAt, 4000)
})

test('normalizeNewtabSnippetsState defaults invalid categories, clamps lengths, and validates numeric fields', () => {
  const overlongTitle = '标'.repeat(MAX_SNIPPET_TITLE_LENGTH + 35)
  const overlongContent = 'x'.repeat(MAX_SNIPPET_CONTENT_LENGTH + 120)

  const normalized = normalizeNewtabSnippetsState({
    version: 1,
    updatedAt: Number.POSITIVE_INFINITY,
    items: [
      {
        id: 'bad-fields',
        title: overlongTitle,
        content: overlongContent,
        category: 'unknown-category',
        pinned: 'yes',
        copyCount: -8,
        createdAt: -100,
        updatedAt: Number.NaN,
        lastCopiedAt: Number.POSITIVE_INFINITY
      },
      {
        id: 'missing-content',
        title: '有标题无内容',
        content: '   \u0000\n  '
      },
      {
        id: 'non-string-title',
        title: { nested: true },
        content: '有效内容'
      },
      {
        id: 'updated-earlier-than-created',
        title: '时间戳修正',
        content: '有效正文',
        category: 'template',
        copyCount: Number.NaN,
        createdAt: 5000,
        updatedAt: 1000,
        lastCopiedAt: -5
      }
    ]
  })

  assert.equal(normalized.updatedAt, 0)
  assert.equal(normalized.items.length, 2)

  const firstItem = normalized.items[0]
  assert.equal(firstItem.title.length, MAX_SNIPPET_TITLE_LENGTH)
  assert.equal(firstItem.content.length, MAX_SNIPPET_CONTENT_LENGTH)
  assert.equal(firstItem.category, 'other')
  assert.equal(firstItem.pinned, false)
  assert.equal(firstItem.copyCount, 0)
  assert.equal(firstItem.createdAt, 0)
  assert.equal(firstItem.updatedAt, 0)
  assert.equal(firstItem.lastCopiedAt, null)

  const secondItem = normalized.items[1]
  assert.equal(secondItem.id, 'updated-earlier-than-created')
  assert.equal(secondItem.copyCount, 0)
  assert.equal(secondItem.createdAt, 5000)
  assert.equal(secondItem.updatedAt, 5000)
  assert.equal(secondItem.lastCopiedAt, null)
})

test('normalizeNewtabSnippetsState deduplicates IDs, fills blank IDs, and enforces MAX_SNIPPETS cap', () => {
  const rawItems: unknown[] = [
    { id: 'dup-id', title: '保留项', content: 'first body', category: 'prompt' },
    { id: 'dup-id', title: '重复项应被丢弃', content: 'second body', category: 'prompt' },
    { id: '   ', title: '无 ID 项', content: 'auto id body', category: 'other' }
  ]
  for (let index = 0; index < MAX_SNIPPETS + 20; index += 1) {
    rawItems.push({
      id: `bulk-${index}`,
      title: `批量片段 ${index}`,
      content: `content-${index}`,
      category: 'template'
    })
  }

  const normalized = normalizeNewtabSnippetsState({
    version: 1,
    updatedAt: 999,
    items: rawItems
  })

  assert.equal(normalized.items.length, MAX_SNIPPETS)
  assert.equal(normalized.items[0].id, 'dup-id')
  assert.equal(normalized.items[0].title, '保留项')
  assert.equal(normalized.items[1].id, 'snippet-1')
  assert.equal(normalized.items[1].title, '无 ID 项')
  const uniqueIds = new Set(normalized.items.map((item) => item.id))
  assert.equal(uniqueIds.size, MAX_SNIPPETS)
})

test('addNewtabSnippet validates empty inputs, preserves immutability, and enforces MAX_SNIPPETS', () => {
  const initialState = createDefaultNewtabSnippetsState(100)

  const emptyTitle = addNewtabSnippet(initialState, {
    title: '  \u0000\u200B  ',
    content: 'git status'
  })
  assert.equal(emptyTitle.ok, false)
  if (!emptyTitle.ok) {
    assert.match(emptyTitle.error, /标题/)
  }

  const emptyContent = addNewtabSnippet(initialState, {
    title: '查看状态',
    content: '   \n\t  '
  })
  assert.equal(emptyContent.ok, false)
  if (!emptyContent.ok) {
    assert.match(emptyContent.error, /内容/)
  }

  const added = addNewtabSnippet(
    initialState,
    {
      title: '查看状态',
      content: 'git status\ngit diff --stat',
      category: 'command',
      pinned: true
    },
    100
  )
  assert.equal(added.ok, true)
  if (added.ok) {
    assert.equal(initialState.items.length, 0)
    assert.equal(added.state.items.length, 1)
    assert.equal(added.state.updatedAt, 101)
    assert.equal(added.item.category, 'command')
    assert.equal(added.item.pinned, true)
    assert.equal(added.item.content, 'git status\ngit diff --stat')
  }

  let fullState = createDefaultNewtabSnippetsState(10)
  for (let index = 0; index < MAX_SNIPPETS; index += 1) {
    const stepResult = addNewtabSnippet(
      fullState,
      { title: `标题 ${index}`, content: `内容 ${index}` },
      100 + index
    )
    assert.equal(stepResult.ok, true)
    if (stepResult.ok) {
      fullState = stepResult.state
    }
  }
  assert.equal(fullState.items.length, MAX_SNIPPETS)

  const overflowResult = addNewtabSnippet(fullState, {
    title: '超限片段',
    content: '超限正文'
  })
  assert.equal(overflowResult.ok, false)
  if (!overflowResult.ok) {
    assert.match(overflowResult.error, new RegExp(String(MAX_SNIPPETS)))
  }
})

test('updateNewtabSnippet edits fields immutably and rejects unknown IDs or empty fields', () => {
  const baseItem = buildSnippet({
    id: 'edit-target',
    title: '旧标题',
    content: 'old line 1\nold line 2',
    category: 'command',
    copyCount: 7,
    createdAt: 1000,
    updatedAt: 1000,
    lastCopiedAt: 1500
  })
  const state: NewtabSnippetsState = {
    version: 1,
    updatedAt: 1500,
    items: [baseItem]
  }

  const missingResult = updateNewtabSnippet(state, 'not-found', { title: '新标题' }, 2000)
  assert.equal(missingResult.ok, false)

  const blankTitleResult = updateNewtabSnippet(state, 'edit-target', { title: '   ' }, 2000)
  assert.equal(blankTitleResult.ok, false)

  const blankContentResult = updateNewtabSnippet(state, 'edit-target', { content: '\n ' }, 2000)
  assert.equal(blankContentResult.ok, false)

  const edited = updateNewtabSnippet(
    state,
    'edit-target',
    {
      title: '新标题',
      content: 'line A\nline B',
      category: 'prompt',
      pinned: true
    },
    2500
  )
  assert.equal(edited.ok, true)
  if (edited.ok) {
    assert.equal(state.items[0].title, '旧标题')
    assert.equal(edited.item.title, '新标题')
    assert.equal(edited.item.content, 'line A\nline B')
    assert.equal(edited.item.category, 'prompt')
    assert.equal(edited.item.pinned, true)
    assert.equal(edited.item.copyCount, 7)
    assert.equal(edited.item.createdAt, 1000)
    assert.equal(edited.item.lastCopiedAt, 1500)
    assert.equal(edited.item.updatedAt, 2500)
    assert.equal(edited.state.updatedAt, 2500)
  }
})

test('deleteNewtabSnippet and restoreNewtabSnippet cleanly delete and undo with metadata intact', () => {
  const target = buildSnippet({
    id: 'removable',
    title: '周报模板',
    content: '本周完成：\n- 测试',
    category: 'template',
    pinned: true,
    copyCount: 4,
    createdAt: 1000,
    updatedAt: 1200,
    lastCopiedAt: 1800
  })
  const state: NewtabSnippetsState = {
    version: 1,
    updatedAt: 1800,
    items: [target]
  }

  const missingDelete = deleteNewtabSnippet(state, 'missing-id', 2000)
  assert.equal(missingDelete.ok, false)

  const deleted = deleteNewtabSnippet(state, 'removable', 2000)
  assert.equal(deleted.ok, true)
  if (!deleted.ok) {
    return
  }
  assert.equal(deleted.state.items.length, 0)
  assert.equal(deleted.item.id, 'removable')
  assert.equal(deleted.state.updatedAt, 2000)

  const restored = restoreNewtabSnippet(deleted.state, deleted.item, 2100)
  assert.equal(restored.ok, true)
  if (!restored.ok) {
    return
  }
  assert.equal(restored.state.items.length, 1)
  assert.equal(restored.item.copyCount, 4)
  assert.equal(restored.item.pinned, true)
  assert.equal(restored.item.lastCopiedAt, 1800)

  const duplicateRestore = restoreNewtabSnippet(restored.state, deleted.item, 2200)
  assert.equal(duplicateRestore.ok, false)
})

test('togglePinNewtabSnippet and recordSnippetCopy update flags, counts, and timestamps', () => {
  const snippet = buildSnippet({ id: 'pin-copy', pinned: false, copyCount: 1, lastCopiedAt: null })
  const initialState: NewtabSnippetsState = {
    version: 1,
    updatedAt: 1000,
    items: [snippet]
  }

  const missingPin = togglePinNewtabSnippet(initialState, 'non-existent', 1100)
  assert.equal(missingPin.ok, false)

  const pinned = togglePinNewtabSnippet(initialState, 'pin-copy', 1100)
  assert.equal(pinned.ok, true)
  if (!pinned.ok) {
    return
  }
  assert.equal(pinned.item.pinned, true)
  assert.equal(initialState.items[0].pinned, false)

  const unpinned = togglePinNewtabSnippet(pinned.state, 'pin-copy', 1100)
  assert.equal(unpinned.ok, true)
  if (!unpinned.ok) {
    return
  }
  assert.equal(unpinned.item.pinned, false)
  assert.equal(unpinned.state.updatedAt, 1101)

  const missingCopy = recordSnippetCopy(unpinned.state, 'non-existent', 1200)
  assert.equal(missingCopy.ok, false)

  const copied = recordSnippetCopy(unpinned.state, 'pin-copy', 1200)
  assert.equal(copied.ok, true)
  if (copied.ok) {
    assert.equal(copied.item.copyCount, 2)
    assert.equal(copied.item.lastCopiedAt, 1200)
    assert.equal(copied.state.updatedAt, 1200)
  }
})

test('sortSnippets orders by pinned, copyCount, lastCopiedAt, updatedAt, and deterministic ID', () => {
  const items: NewtabSnippetItem[] = [
    buildSnippet({ id: 'zeta', pinned: false, copyCount: 2, lastCopiedAt: 500, updatedAt: 900 }),
    buildSnippet({ id: 'alpha', pinned: false, copyCount: 2, lastCopiedAt: 500, updatedAt: 900 }),
    buildSnippet({ id: 'recent-copy', pinned: false, copyCount: 2, lastCopiedAt: 800, updatedAt: 400 }),
    buildSnippet({ id: 'frequent', pinned: false, copyCount: 5, lastCopiedAt: 100, updatedAt: 100 }),
    buildSnippet({ id: 'pinned-low', pinned: true, copyCount: 0, lastCopiedAt: null, updatedAt: 100 }),
    buildSnippet({ id: 'pinned-high', pinned: true, copyCount: 3, lastCopiedAt: 300, updatedAt: 200 }),
    buildSnippet({ id: 'newer-edit', pinned: false, copyCount: 2, lastCopiedAt: 500, updatedAt: 1200 })
  ]

  const originalIds = items.map((item) => item.id)
  const sorted = sortSnippets(items)

  assert.deepEqual(
    items.map((item) => item.id),
    originalIds
  )
  assert.deepEqual(
    sorted.map((item) => item.id),
    ['pinned-high', 'pinned-low', 'frequent', 'recent-copy', 'newer-edit', 'alpha', 'zeta']
  )
})

test('filterSnippets filters by category and case-insensitive multi-token search across title, content, and label', () => {
  const items: NewtabSnippetItem[] = [
    buildSnippet({
      id: 'git-cmd',
      title: 'Git 撤回提交',
      content: 'git reset --soft HEAD~1',
      category: 'command'
    }),
    buildSnippet({
      id: 'weekly-tpl',
      title: '周报结构',
      content: '本周完成\n下周计划',
      category: 'template'
    }),
    buildSnippet({
      id: 'review-prompt',
      title: 'Code Review 助手',
      content: '请检查边界条件与性能瓶颈',
      category: 'prompt'
    })
  ]

  assert.equal(filterSnippets(items, 'all', '').length, 3)
  assert.deepEqual(
    filterSnippets(items, 'command', '').map((item) => item.id),
    ['git-cmd']
  )
  assert.deepEqual(
    filterSnippets(items, 'all', 'GIT soft').map((item) => item.id),
    ['git-cmd']
  )
  assert.deepEqual(
    filterSnippets(items, 'all', '边界 提示词').map((item) => item.id),
    ['review-prompt']
  )
  assert.deepEqual(
    filterSnippets(items, 'template', 'git').map((item) => item.id),
    []
  )
})

test('storage helpers roundtrip and serialize concurrent mutateNewtabSnippetsState calls', async () => {
  const mock = createMockChromeStorage()
  const previousChrome = (globalThis as { chrome?: unknown }).chrome
  ;(globalThis as { chrome?: unknown }).chrome = mock.chromeMock

  try {
    const initialLoaded = await loadNewtabSnippetsState()
    assert.deepEqual(initialLoaded, createDefaultNewtabSnippetsState(0))

    const seeded = addNewtabSnippet(
      initialLoaded,
      { id: 'seed-1', title: '初始命令', content: 'npm test', category: 'command' },
      3000
    )
    assert.equal(seeded.ok, true)
    if (!seeded.ok) {
      return
    }
    await saveNewtabSnippetsState(seeded.state)

    const reloaded = await loadNewtabSnippetsState()
    assert.equal(reloaded.items.length, 1)
    assert.equal(reloaded.items[0].id, 'seed-1')

    const setCallsBeforeNoop = mock.getSetCallCount()
    const noopOutcome = await mutateNewtabSnippetsState((current) => ({
      nextState: current,
      result: 'unchanged',
      changed: false
    }))
    assert.equal(noopOutcome.result, 'unchanged')
    assert.equal(mock.getSetCallCount(), setCallsBeforeNoop)

    mock.setDelays(15, 15)
    const [firstWrite, secondWrite, thirdWrite] = await Promise.all([
      mutateNewtabSnippetsState((current) => {
        const outcome = addNewtabSnippet(
          current,
          { id: 'concurrent-1', title: '并发片段一', content: 'echo 1', category: 'command' },
          4000
        )
        return {
          nextState: outcome.ok ? outcome.state : current,
          result: outcome,
          changed: outcome.ok
        }
      }),
      mutateNewtabSnippetsState((current) => {
        const outcome = addNewtabSnippet(
          current,
          { id: 'concurrent-2', title: '并发片段二', content: 'echo 2', category: 'template' },
          4001
        )
        return {
          nextState: outcome.ok ? outcome.state : current,
          result: outcome,
          changed: outcome.ok
        }
      }),
      mutateNewtabSnippetsState((current) => {
        const outcome = recordSnippetCopy(current, 'seed-1', 4002)
        return {
          nextState: outcome.ok ? outcome.state : current,
          result: outcome,
          changed: outcome.ok
        }
      })
    ])

    assert.equal(firstWrite.result.ok, true)
    assert.equal(secondWrite.result.ok, true)
    assert.equal(thirdWrite.result.ok, true)

    mock.setDelays(0, 0)
    const finalState = await loadNewtabSnippetsState()
    assert.equal(finalState.items.length, 3)
    const ids = new Set(finalState.items.map((item) => item.id))
    assert.equal(ids.has('seed-1'), true)
    assert.equal(ids.has('concurrent-1'), true)
    assert.equal(ids.has('concurrent-2'), true)
    const seedAfter = finalState.items.find((item) => item.id === 'seed-1')
    assert.equal(seedAfter?.copyCount, 1)
    assert.ok(NEWTAB_SNIPPETS_STORAGE_KEY in mock.store)
  } finally {
    if (previousChrome === undefined) {
      delete (globalThis as { chrome?: unknown }).chrome
    } else {
      ;(globalThis as { chrome?: unknown }).chrome = previousChrome
    }
  }
})
