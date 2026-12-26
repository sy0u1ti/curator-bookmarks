import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'
import { IDBFactory } from 'fake-indexeddb'
import {
  buildBookmarkTreeUndoIndex,
  createDomainRulesInboxExecutionGuard,
  DOMAIN_RULES_SCOPE_DESC_RESERVE,
  DOMAIN_RULES_SCOPE_ITEMS,
  formatDomainRulesScopeDescriptionText,
  formatDomainRulesScopeSwitchLive,
  InboxScopeMembershipLostError,
  InboxScopeReadError,
  loadDomainRulesPreviewScope,
  loadDomainRulesScopeSnapshot,
  resolveDomainRulesScopeDescription,
  resolveInboxChangeInvalidation,
  resolveScopedActionableTagGroups,
  T12A_SCOPE_ALL_ARIA,
  T12A_SCOPE_ALL_DESC,
  T12A_SCOPE_GROUP_ARIA,
  T12A_SCOPE_INBOX_ARIA,
  T12A_SCOPE_INBOX_DESC,
  T12A_SCOPE_INBOX_EMPTY_DESC,
  T12A_SCOPE_SWITCH_LIVE
} from './components/domain-rules-scope-helpers.ts'

test('T12a copy keys and toggle items match approved verbatim copy', () => {
  assert.equal(T12A_SCOPE_GROUP_ARIA, '整理范围')
  assert.equal(T12A_SCOPE_ALL_ARIA, '整理范围：全部书签，按已启用规则扫描书签库中的全部书签')
  assert.equal(T12A_SCOPE_INBOX_ARIA, '整理范围：待整理，仅扫描待整理清单中的书签')
  assert.equal(T12A_SCOPE_ALL_DESC, '当前范围：全部书签（共 {count} 条），将先预览匹配结果再执行。')
  assert.equal(T12A_SCOPE_INBOX_DESC, '当前范围：仅待整理书签（共 {count} 条），不会改动其他文件夹中的书签。')
  assert.equal(T12A_SCOPE_INBOX_EMPTY_DESC, '当前范围：待整理（0 条），暂无可扫描的待整理书签。')
  assert.equal(T12A_SCOPE_SWITCH_LIVE, '已将整理范围切换为{scope}。')

  assert.deepEqual(DOMAIN_RULES_SCOPE_ITEMS, [
    { value: 'all', label: '全部书签', attributes: { 'aria-label': T12A_SCOPE_ALL_ARIA } },
    { value: 'inbox', label: '待整理', attributes: { 'aria-label': T12A_SCOPE_INBOX_ARIA } }
  ])
  assert.ok(DOMAIN_RULES_SCOPE_DESC_RESERVE.includes(T12A_SCOPE_INBOX_EMPTY_DESC))
})

test('resolveDomainRulesScopeDescription and live announcements format all scope states accurately', () => {
  assert.equal(resolveDomainRulesScopeDescription(false, null), null)
  assert.equal(formatDomainRulesScopeDescriptionText(false, null), '')

  assert.deepEqual(resolveDomainRulesScopeDescription(false, { all: 42, inbox: 5 }), {
    kind: 'count',
    count: 42,
    prefix: '当前范围：全部书签（共 ',
    suffix: ' 条），将先预览匹配结果再执行。'
  })
  assert.equal(
    formatDomainRulesScopeDescriptionText(false, { all: 42, inbox: 5 }),
    '当前范围：全部书签（共 42 条），将先预览匹配结果再执行。'
  )

  assert.deepEqual(resolveDomainRulesScopeDescription(true, { all: 42, inbox: 5 }), {
    kind: 'count',
    count: 5,
    prefix: '当前范围：仅待整理书签（共 ',
    suffix: ' 条），不会改动其他文件夹中的书签。'
  })
  assert.equal(
    formatDomainRulesScopeDescriptionText(true, { all: 42, inbox: 5 }),
    '当前范围：仅待整理书签（共 5 条），不会改动其他文件夹中的书签。'
  )

  assert.deepEqual(resolveDomainRulesScopeDescription(true, { all: 42, inbox: 0 }), {
    kind: 'empty',
    text: '当前范围：待整理（0 条），暂无可扫描的待整理书签。'
  })
  assert.equal(
    formatDomainRulesScopeDescriptionText(true, { all: 42, inbox: 0 }),
    '当前范围：待整理（0 条），暂无可扫描的待整理书签。'
  )

  assert.equal(resolveDomainRulesScopeDescription(false, { all: null, inbox: 5 }), null)
  assert.equal(formatDomainRulesScopeDescriptionText(false, { all: null, inbox: 5 }), '')
  assert.equal(resolveDomainRulesScopeDescription(true, { all: 42, inbox: null }), null)
  assert.equal(formatDomainRulesScopeDescriptionText(true, { all: 42, inbox: null }), '')

  assert.equal(formatDomainRulesScopeSwitchLive(false), '已将整理范围切换为全部书签。')
  assert.equal(formatDomainRulesScopeSwitchLive(true), '已将整理范围切换为待整理。')
})

test('buildBookmarkTreeUndoIndex indexes folders and leaf bookmarks without dropping nested nodes', () => {
  const { nodeById, childCountByParentId } = buildBookmarkTreeUndoIndex([
    {
      id: '0',
      title: '',
      children: [
        {
          id: '1',
          parentId: '0',
          title: '书签栏',
          children: [
            { id: '10', parentId: '1', title: 'Example', url: 'https://example.test/' },
            { id: '11', parentId: '1', title: 'Dev', children: [] }
          ]
        }
      ]
    }
  ])

  assert.equal(nodeById.get('10')?.url, 'https://example.test/')
  assert.equal(childCountByParentId.get('0'), 1)
  assert.equal(childCountByParentId.get('1'), 2)
  assert.equal(childCountByParentId.get('11'), 0)
  assert.equal(childCountByParentId.has('10'), false)
})

test('loadDomainRulesScopeSnapshot computes all/inbox counts and logs warnings if inbox loaders fail', async () => {
  const warnings = []
  const bookmarks = [
    { id: 'b1', title: 'A', url: 'https://a.test/', path: '书签栏', parentId: '1', ancestorIds: ['1'] },
    { id: 'b2', title: 'B', url: 'https://b.test/', path: '书签栏', parentId: '1', ancestorIds: ['1'] }
  ]
  const folders = [{ id: '1', title: '书签栏', path: '书签栏', depth: 1 }]

  const okResult = await loadDomainRulesScopeSnapshot({
    loadBookmarksSnapshot: async () => ({ extracted: { bookmarks, folders } }),
    loadInboxState: async () => ({ version: 1, folderId: '', items: [] }),
    loadInboxSettings: async () => ({ version: 1 }),
    collectPendingInboxBookmarkIds: () => new Set(['b1']),
    warn: (msg, err) => warnings.push({ msg, err })
  })
  assert.deepEqual(okResult.counts, { all: 2, inbox: 1 })
  assert.equal(warnings.length, 0)

  // Single failure: loadInboxState rejects -> inbox count is unknown (null), never fake 0.
  const stateFailWarnings = []
  const stateFailResult = await loadDomainRulesScopeSnapshot({
    loadBookmarksSnapshot: async () => ({ extracted: { bookmarks, folders } }),
    loadInboxState: async () => { throw new Error('inbox-state-fail') },
    loadInboxSettings: async () => ({ version: 1 }),
    collectPendingInboxBookmarkIds: () => { throw new Error('must not compute inbox count on loader failure') },
    warn: (msg, err) => stateFailWarnings.push({ msg, err })
  })
  assert.deepEqual(stateFailResult.folders, folders)
  assert.deepEqual(stateFailResult.counts, { all: 2, inbox: null })
  assert.equal(resolveDomainRulesScopeDescription(true, stateFailResult.counts), null)
  assert.equal(stateFailWarnings.length, 1)
  assert.ok(stateFailWarnings[0].msg.includes('[Curator]'))

  // Single failure: loadInboxSettings rejects -> inbox count is unknown (null), never fake 0.
  const settingsFailWarnings = []
  const settingsFailResult = await loadDomainRulesScopeSnapshot({
    loadBookmarksSnapshot: async () => ({ extracted: { bookmarks, folders } }),
    loadInboxState: async () => ({ version: 1, folderId: '', items: [] }),
    loadInboxSettings: async () => { throw new Error('inbox-settings-fail') },
    collectPendingInboxBookmarkIds: () => { throw new Error('must not compute inbox count on loader failure') },
    warn: (msg, err) => settingsFailWarnings.push({ msg, err })
  })
  assert.deepEqual(settingsFailResult.folders, folders)
  assert.deepEqual(settingsFailResult.counts, { all: 2, inbox: null })
  assert.equal(resolveDomainRulesScopeDescription(true, settingsFailResult.counts), null)
  assert.equal(settingsFailWarnings.length, 1)
  assert.ok(settingsFailWarnings[0].msg.includes('[Curator]'))

  // Dual failure: both inbox loaders reject -> folders & all preserved, inbox unknown (null).
  const dualFailResult = await loadDomainRulesScopeSnapshot({
    loadBookmarksSnapshot: async () => ({ extracted: { bookmarks, folders } }),
    loadInboxState: async () => { throw new Error('inbox-state-fail') },
    loadInboxSettings: async () => { throw new Error('inbox-settings-fail') },
    collectPendingInboxBookmarkIds: () => { throw new Error('must not compute inbox count on loader failure') },
    warn: (msg, err) => warnings.push({ msg, err })
  })
  assert.deepEqual(dualFailResult.folders, folders)
  assert.deepEqual(dualFailResult.counts, { all: 2, inbox: null })
  assert.equal(resolveDomainRulesScopeDescription(true, dualFailResult.counts), null)
  assert.equal(warnings.length, 2)
  assert.ok(warnings[0].msg.includes('[Curator]'))
  assert.ok(warnings[1].msg.includes('[Curator]'))

  // Recovery after failure restores real inbox count and description.
  const recoveredResult = await loadDomainRulesScopeSnapshot({
    loadBookmarksSnapshot: async () => ({ extracted: { bookmarks, folders } }),
    loadInboxState: async () => ({ version: 1, folderId: '', items: [] }),
    loadInboxSettings: async () => ({ version: 1 }),
    collectPendingInboxBookmarkIds: () => new Set(['b2']),
    warn: (msg, err) => warnings.push({ msg, err })
  })
  assert.deepEqual(recoveredResult.counts, { all: 2, inbox: 1 })
  assert.equal(
    formatDomainRulesScopeDescriptionText(true, recoveredResult.counts),
    '当前范围：仅待整理书签（共 1 条），不会改动其他文件夹中的书签。'
  )
})

test('loadDomainRulesPreviewScope aborts strictly on single/dual inbox failures and recovers cleanly', async () => {
  const bookmarks = [
    { id: 'bA', title: 'A', url: 'https://github.com/a', path: '书签栏', parentId: '1', ancestorIds: ['1'] },
    { id: 'bB', title: 'B', url: 'https://github.com/b', path: '书签栏', parentId: '1', ancestorIds: ['1'] }
  ]
  const folders = [{ id: '1', title: '书签栏', path: '书签栏', depth: 1 }]
  const collectIds = (_bms, _fs, state) => new Set((state?.items || []).map((it) => it.bookmarkId))

  await assert.rejects(
    () =>
      loadDomainRulesPreviewScope({
        onlyInbox: true,
        bookmarks,
        folders,
        loadInboxState: async () => { throw new Error('state-boom') },
        loadInboxSettings: async () => ({ version: 1 }),
        collectPendingInboxBookmarkIds: collectIds
      }),
    /state-boom/
  )

  await assert.rejects(
    () =>
      loadDomainRulesPreviewScope({
        onlyInbox: true,
        bookmarks,
        folders,
        loadInboxState: async () => ({ version: 1, folderId: '', items: [{ bookmarkId: 'bA' }] }),
        loadInboxSettings: async () => { throw new Error('settings-boom') },
        collectPendingInboxBookmarkIds: collectIds
      }),
    /settings-boom/
  )

  await assert.rejects(
    () =>
      loadDomainRulesPreviewScope({
        onlyInbox: true,
        bookmarks,
        folders,
        loadInboxState: async () => { throw new Error('state-boom-2') },
        loadInboxSettings: async () => { throw new Error('settings-boom-2') },
        collectPendingInboxBookmarkIds: collectIds
      }),
    /state-boom-2|settings-boom-2/
  )

  const recovered = await loadDomainRulesPreviewScope({
    onlyInbox: true,
    bookmarks,
    folders,
    loadInboxState: async () => ({ version: 1, folderId: '', items: [{ bookmarkId: 'bA' }] }),
    loadInboxSettings: async () => ({ version: 1 }),
    collectPendingInboxBookmarkIds: collectIds
  })
  assert.deepEqual(recovered.scopedBookmarks.map((b) => b.id), ['bA'])
  assert.equal(recovered.inboxCount, 1)

  const allScope = await loadDomainRulesPreviewScope({
    onlyInbox: false,
    bookmarks,
    folders,
    loadInboxState: async () => { throw new Error('should-not-call-for-all') },
    loadInboxSettings: async () => { throw new Error('should-not-call-for-all') },
    collectPendingInboxBookmarkIds: collectIds
  })
  assert.deepEqual(allScope.scopedBookmarks.map((b) => b.id), ['bA', 'bB'])
})

test('createDomainRulesInboxExecutionGuard blocks mid-execution clear, A->B swap, pure-tag swap, multi-chunk drift, and loader errors', async () => {
  const bookmarks = [
    { id: 'bA', title: 'A', url: 'https://github.com/a', path: '书签栏', parentId: '1', ancestorIds: ['1'] },
    { id: 'bB', title: 'B', url: 'https://github.com/b', path: '书签栏', parentId: '1', ancestorIds: ['1'] }
  ]
  const folders = [{ id: '1', title: '书签栏', path: '书签栏', depth: 1 }]
  let liveItems = [{ bookmarkId: 'bA' }, { bookmarkId: 'bB' }]
  let failLoader = false
  let epoch = 0
  const collectIds = (_bms, _fs, state) => new Set((state?.items || []).map((it) => it.bookmarkId))

  const guard = createDomainRulesInboxExecutionGuard({
    initialBookmarks: bookmarks,
    initialFolders: folders,
    getInboxEpoch: () => epoch,
    loadInboxState: async () => {
      if (failLoader) throw new Error('live-inbox-read-failed')
      return { version: 1, folderId: '', items: [...liveItems] }
    },
    loadInboxSettings: async () => ({ version: 1 }),
    loadLiveTree: async () => ({ bookmarks, folders }),
    runExclusive: (task) => task(),
    collectPendingInboxBookmarkIds: collectIds
  })

  // Stable inbox allows folder/move/tag writes normally.
  assert.equal(await guard.isBookmarkEligible('bA'), true)
  const stableTags = await guard.filterTagTargets([{ id: 'bA' }])
  assert.deepEqual(stableTags.eligible.map((t) => t.id), ['bA'])
  assert.equal(stableTags.skippedCount, 0)

  // Mid-execution equal-count swap A->B before folder creation / move blocks A with 0 writes.
  liveItems = [{ bookmarkId: 'bB' }]
  epoch += 1
  assert.equal(await guard.isBookmarkEligible('bA'), false)
  assert.equal(await guard.isBookmarkEligible('bB'), true)

  // Pure-tag read-time swap: bB leaves inbox while tag index is read -> filterTagTargets skips bB.
  liveItems = [{ bookmarkId: 'bA' }]
  epoch += 1
  const swappedTagFilter = await guard.filterTagTargets([{ id: 'bB' }])
  assert.deepEqual(swappedTagFilter.eligible, [])
  assert.equal(swappedTagFilter.skippedCount, 1)

  // Multi-chunk clear between chunk 1 (bA eligible) and chunk 2 (cleared) skips remaining targets.
  liveItems = []
  epoch += 1
  assert.equal(await guard.isBookmarkEligible('bA'), false)
  const clearedFilter = await guard.filterTagTargets([{ id: 'bA' }, { id: 'bB' }])
  assert.deepEqual(clearedFilter.eligible, [])
  assert.equal(clearedFilter.skippedCount, 2)

  // Inbox loader failure aborts immediately via InboxScopeReadError instead of skipping or writing.
  failLoader = true
  await assert.rejects(() => guard.isBookmarkEligible('bA'), (err) => err instanceof InboxScopeReadError && /live-inbox-read-failed/.test(err.message))
  await assert.rejects(() => guard.filterTagTargets([{ id: 'bA' }]), (err) => err instanceof InboxScopeReadError && /live-inbox-read-failed/.test(err.message))

  // resolveScopedActionableTagGroups drops targets that left inbox during tag-index read.
  failLoader = false
  liveItems = [{ bookmarkId: 'bB' }]
  epoch += 1
  const scoped = await resolveScopedActionableTagGroups({
    groups: [
      {
        tags: ['开发'],
        targets: [
          { id: 'bA', url: 'https://github.com/a' },
          { id: 'bB', url: 'https://github.com/b' }
        ]
      }
    ],
    tagRecords: {},
    normalizeTags: (tags) => [...tags],
    getEffectiveTags: () => [],
    maxTags: 12,
    inboxGuard: guard
  })
  assert.equal(scoped.skippedCount, 1)
  assert.equal(scoped.scopedGroups.length, 1)
  assert.deepEqual(scoped.scopedGroups[0].targets.map((t) => t.id), ['bB'])
})

test('resolveInboxChangeInvalidation clears first pending scan status without clobbering apply/undo', () => {
  // First in-flight inbox preview (no committed snapshot yet) clears stale scanning status.
  assert.deepEqual(
    resolveInboxChangeInvalidation({
      onlyInbox: true,
      hasCommittedSnapshot: false,
      committedSnapshotOnlyInbox: false,
      inFlightPreviewOnlyInbox: true
    }),
    { invalidatePreview: true, clearStatus: true, clearSnapshot: false }
  )

  // Committed inbox preview clears snapshot + status.
  assert.deepEqual(
    resolveInboxChangeInvalidation({
      onlyInbox: false,
      hasCommittedSnapshot: true,
      committedSnapshotOnlyInbox: true,
      inFlightPreviewOnlyInbox: false
    }),
    { invalidatePreview: true, clearStatus: true, clearSnapshot: true }
  )

  // Active apply/undo mutation (even while committed inbox snapshot exists): NEVER clobbers status or snapshot.
  assert.deepEqual(
    resolveInboxChangeInvalidation({
      onlyInbox: true,
      hasCommittedSnapshot: true,
      committedSnapshotOnlyInbox: true,
      inFlightPreviewOnlyInbox: false,
      isMutating: true
    }),
    { invalidatePreview: false, clearStatus: false, clearSnapshot: false }
  )

  // Post-apply/undo idle banner (no snapshot, no in-flight preview): bumps preview version but NEVER clobbers status.
  assert.deepEqual(
    resolveInboxChangeInvalidation({
      onlyInbox: true,
      hasCommittedSnapshot: false,
      committedSnapshotOnlyInbox: false,
      inFlightPreviewOnlyInbox: false
    }),
    { invalidatePreview: true, clearStatus: false, clearSnapshot: false }
  )

  // All-bookmarks scope with no inbox preview: untouched.
  assert.deepEqual(
    resolveInboxChangeInvalidation({
      onlyInbox: false,
      hasCommittedSnapshot: true,
      committedSnapshotOnlyInbox: false,
      inFlightPreviewOnlyInbox: false
    }),
    { invalidatePreview: false, clearStatus: false, clearSnapshot: false }
  )
})

function createRandom(seed) {
  let state = seed
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

const INBOX_FOLDER = 'inbox-folder'
const collectScopeIds = (bookmarks, _folders, state) => new Set([
  ...state.items.map((item) => item.bookmarkId),
  ...bookmarks.filter((bookmark) => bookmark.parentId === INBOX_FOLDER).map((bookmark) => bookmark.id)
])

/** A world whose list and folders may change while any read is in flight; list writers respect the lock. */
function createScopeWorld(random) {
  const ids = ['a', 'b', 'c']
  const world = { items: new Set(), parents: new Map(ids.map((id) => [id, 'bar'])), epoch: 0, locked: false }
  const change = () => {
    const id = ids[Math.floor(random() * ids.length)]
    if (random() < 0.15) {
      world.parents.delete(id)
    } else if (random() < 0.5) {
      world.parents.set(id, world.parents.get(id) === INBOX_FOLDER ? 'bar' : INBOX_FOLDER)
    } else {
      if (!world.items.delete(id)) world.items.add(id)
      world.epoch += 1
    }
  }
  const read = async (snapshot) => {
    if (random() < 0.4) change()
    await Promise.resolve()
    const value = snapshot()
    if (world.changeAfterRead && random() < 0.3 && snapshot !== readTree) change()
    await Promise.resolve()
    return value
  }
  const readTree = () => ({
    bookmarks: [...world.parents].map(([id, parentId]) => ({ id, parentId, ancestorIds: [parentId] })),
    folders: []
  })
  for (const _ of ids) change()
  world.changeAfterRead = true
  world.inScope = (id) => world.parents.has(id) && (world.items.has(id) || world.parents.get(id) === INBOX_FOLDER)
  world.guard = createDomainRulesInboxExecutionGuard({
    initialBookmarks: readTree().bookmarks,
    initialFolders: [],
    getInboxEpoch: () => world.epoch,
    loadInboxState: () => read(() => ({ items: [...world.items].map((bookmarkId) => ({ bookmarkId })) })),
    loadInboxSettings: () => read(() => ({ version: 1 })),
    loadLiveTree: () => read(readTree),
    runExclusive: async (task) => {
      assert.equal(world.locked, false, 'the lock must not be taken twice')
      world.locked = true
      try {
        return await task()
      } finally {
        world.locked = false
      }
    },
    collectPendingInboxBookmarkIds: collectScopeIds
  })
  return { ids, world }
}

test('property: whatever changes during the reads, a write only runs for a bookmark that is in scope at that moment', async () => {
  let written = 0
  let blocked = 0
  for (let seed = 1; seed <= 600; seed += 1) {
    const random = createRandom(seed)
    const { ids, world } = createScopeWorld(random)
    const id = ids[seed % ids.length]
    try {
      await world.guard.writeIfEligible(id, async () => {
        assert.equal(world.locked, true, `seed ${seed}: the write must happen while the lock is held`)
        assert.equal(world.inScope(id), true, `seed ${seed}: wrote ${id} after it left the scope`)
        written += 1
      })
    } catch (error) {
      if (!(error instanceof InboxScopeMembershipLostError)) throw error
      assert.equal(world.inScope(id), false, `seed ${seed}: blocked ${id} although it is in scope`)
      blocked += 1
    }
    const { eligible, skippedIds, skippedCount } = await world.guard.filterTagTargets(ids.map((bookmarkId) => ({ bookmarkId })))
    assert.deepEqual(eligible.map((target) => target.bookmarkId), ids.filter(world.inScope), `seed ${seed}: tag targets`)
    assert.deepEqual(skippedIds, ids.filter((bookmarkId) => !world.inScope(bookmarkId)), `seed ${seed}: skipped targets`)
    assert.equal(skippedCount, skippedIds.length)
  }
  assert.ok(written > 100 && blocked > 100, `both outcomes must be exercised: ${written} written, ${blocked} blocked`)
})

test('property: any failing ownership read aborts with InboxScopeReadError and never reaches the write', async () => {
  for (const failing of ['loadInboxState', 'loadInboxSettings', 'loadLiveTree']) {
    const deps = {
      initialBookmarks: [{ id: 'a', parentId: 'bar', ancestorIds: ['bar'] }],
      initialFolders: [],
      getInboxEpoch: () => 0,
      loadInboxState: async () => ({ items: [{ bookmarkId: 'a' }] }),
      loadInboxSettings: async () => ({ version: 1 }),
      loadLiveTree: async () => ({ bookmarks: [{ id: 'a', parentId: 'bar', ancestorIds: ['bar'] }], folders: [] }),
      runExclusive: (task) => task(),
      collectPendingInboxBookmarkIds: collectScopeIds
    }
    deps[failing] = async () => { throw new Error('READ_BOOM') }
    const guard = createDomainRulesInboxExecutionGuard(deps)
    const isReadError = (error) => error instanceof InboxScopeReadError && error.cause.message === 'READ_BOOM'
    await assert.rejects(guard.writeIfEligible('a', () => assert.fail('must not write')), isReadError, failing)
    await assert.rejects(guard.isBookmarkEligible('a'), isReadError, failing)
    await assert.rejects(guard.filterTagTargets([{ id: 'a' }]), isReadError, failing)
  }
})

test('a bookmark moved by this batch keeps its scope for tags, unless it leaves the inbox list', async () => {
  let items = []
  const guard = createDomainRulesInboxExecutionGuard({
    initialBookmarks: [{ id: 'a', parentId: INBOX_FOLDER, ancestorIds: [INBOX_FOLDER] }, { id: 'b', parentId: 'bar', ancestorIds: ['bar'] }],
    initialFolders: [],
    getInboxEpoch: () => 0,
    loadInboxState: async () => ({ items }),
    loadInboxSettings: async () => ({ version: 1 }),
    loadLiveTree: async () => ({ bookmarks: ['a', 'b'].map((id) => ({ id, parentId: 'target', ancestorIds: ['target'] })), folders: [] }),
    runExclusive: (task) => task(),
    collectPendingInboxBookmarkIds: collectScopeIds
  })
  items = [{ bookmarkId: 'b' }]
  guard.markMovedInBatch('a', 'target')
  guard.markMovedInBatch('b', 'target')
  assert.deepEqual((await guard.filterTagTargets([{ id: 'a' }, { id: 'b' }])).skippedIds, [])
  items = []
  assert.deepEqual((await guard.filterTagTargets([{ id: 'a' }, { id: 'b' }])).skippedIds, ['b'])
})

const TARGET = 'target-folder'
const OUTSIDE = 'outside-folder'
const productModules = build({
  stdin: {
    contents: `
      export * from './src/options/components/domain-rules-scope-helpers.ts'
      export { collectPendingInboxBookmarkIds } from './src/options/sections/power-toolbox.ts'
      export { loadInboxSettings, loadInboxState, settleRemovedInboxItems } from './src/shared/inbox.ts'
      export { withLocalStorageTransaction } from './src/shared/storage.ts'
      export { extractBookmarkData } from './src/shared/bookmark-tree.ts'
      export { __resetBookmarkTagRepositoryForTest, addManualTagsToBookmarksDetailed, getEffectiveBookmarkTags,
        loadBookmarkTagIndexReadOnly, normalizeBookmarkTags } from './src/shared/bookmark-tags.ts'`,
    resolveDir: process.cwd(),
    loader: 'ts'
  },
  bundle: true, write: false, format: 'esm', platform: 'browser', logLevel: 'silent'
}).then(({ outputFiles }) => import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`))

/** The shipped guard, scope rule, inbox and tag store over an in-memory browser; `ids` start in the inbox folder. */
async function createProductWorld(ids, { listed = [], folderId = INBOX_FOLDER } = {}) {
  const product = await productModules
  const url = (id) => `https://example.test/${id}`
  const parents = new Map(ids.map((id) => [id, folderId || 'bar']))
  const item = (id) => ({ bookmarkId: id, captureId: `cap-${id}`, url: url(id), title: id, status: 'needs-review', createdAt: 1, updatedAt: 1 })
  const stored = { curatorBookmarkInboxState: { folderId, items: listed.map(item) } }
  let epoch = 0
  globalThis.indexedDB = new IDBFactory()
  globalThis.chrome = {
    runtime: {},
    storage: { local: {
      get: (keys, done) => done(structuredClone(Object.fromEntries([keys].flat().filter((key) => key in stored).map((key) => [key, stored[key]])))),
      set: (payload, done) => {
        Object.assign(stored, structuredClone(payload))
        if ('curatorBookmarkInboxState' in payload) epoch += 1
        done()
      },
      remove: (keys, done) => { for (const key of [keys].flat()) delete stored[key]; done() }
    } }
  }
  product.__resetBookmarkTagRepositoryForTest()
  const folder = (id) => ({
    id,
    parentId: '1',
    title: id,
    children: [...parents].filter(([, parentId]) => parentId === id).map(([child], index) => ({ id: child, parentId: id, index, title: child, url: url(child) }))
  })
  const readTree = () => product.extractBookmarkData({
    id: '0', title: '', children: [{ id: '1', parentId: '0', title: '书签栏', children: ['bar', INBOX_FOLDER, TARGET, OUTSIDE].map(folder) }]
  })
  const initial = readTree()
  const guard = product.createDomainRulesInboxExecutionGuard({
    initialBookmarks: initial.bookmarks,
    initialFolders: initial.folders,
    getInboxEpoch: () => epoch,
    loadLiveTree: async () => readTree(),
    runExclusive: product.withLocalStorageTransaction,
    loadInboxState: product.loadInboxState,
    loadInboxSettings: product.loadInboxSettings,
    collectPendingInboxBookmarkIds: product.collectPendingInboxBookmarkIds
  })
  const targets = ids.map((id) => ({ id, title: id, url: url(id), path: '' }))
  return {
    guard,
    parents,
    product,
    targets,
    setListed: (next) => product.withLocalStorageTransaction((transaction) => {
      stored.curatorBookmarkInboxState = { folderId, items: next.map(item) }
      epoch += 1
      return Promise.resolve(transaction)
    }),
    async moveInBatch(id) {
      await guard.writeIfEligible(id, async () => { parents.set(id, TARGET) })
      guard.markMovedInBatch(id, TARGET)
    },
    async firstFilter() {
      return product.resolveScopedActionableTagGroups({
        groups: [{ tags: ['开发'], targets }],
        tagRecords: (await product.loadBookmarkTagIndexReadOnly()).records,
        normalizeTags: product.normalizeBookmarkTags,
        getEffectiveTags: product.getEffectiveBookmarkTags,
        maxTags: 12,
        inboxGuard: guard
      })
    },
    commitTags: (chunk = targets) => product.addManualTagsToBookmarksDetailed(chunk, ['开发'], 2000, async (live) => (await guard.filterTagTargets(live)).eligible),
    storedTagIds: async () => Object.keys((await product.loadBookmarkTagIndexReadOnly()).records).sort()
  }
}

/** Keeps the real storage lock until the returned release runs, so the tag commit has to queue behind it. */
async function holdStorageLock(product) {
  let release
  let settled
  await new Promise((held) => {
    settled = product.withLocalStorageTransaction(() => new Promise((resolve) => { release = resolve; held() }))
  })
  return async () => { release(); await settled }
}

const LATER_CHANGES = {
  'moved elsewhere': [(parents) => parents.set('a', OUTSIDE), false],
  deleted: [(parents) => parents.delete('a'), false],
  'moved back into the inbox': [(parents) => parents.set('a', INBOX_FOLDER), true],
  untouched: [() => {}, true]
}

for (const [change, [apply, stays]] of Object.entries(LATER_CHANGES)) {
  test(`a bookmark this batch moved, then ${change}, ${stays ? 'gets' : 'never gets'} its tags at either filter`, async () => {
    const early = await createProductWorld(['a'])
    await early.moveInBatch('a')
    apply(early.parents)
    const first = await early.firstFilter()
    assert.deepEqual(first.scopedGroups.flatMap((group) => group.targets.map((target) => target.id)), stays ? ['a'] : [])
    assert.deepEqual(first.skippedIds, stays ? [] : ['a'])

    const late = await createProductWorld(['a'])
    await late.moveInBatch('a')
    assert.equal((await late.firstFilter()).skippedCount, 0)
    const release = await holdStorageLock(late.product)
    const commit = late.commitTags()
    apply(late.parents)
    await release()
    assert.deepEqual((await commit).updatedBookmarkIds, stays ? ['a'] : [])
    assert.deepEqual(await late.storedTagIds(), stays ? ['a'] : [])
  })
}

test('a deleted bookmark still pending in the list writes nothing, although its settlement queues behind the write', async () => {
  const { guard, parents, product, ...world } = await createProductWorld(['a', 'b'], { listed: ['a', 'b'], folderId: '' })
  assert.equal((await world.firstFilter()).skippedCount, 0, 'bookmarks known only from the list are in scope')
  const release = await holdStorageLock(product)
  const written = []
  const write = (id) => guard.writeIfEligible(id, async () => { written.push(id) })
  const outcomes = Promise.allSettled([write('a'), write('b')])
  const commit = world.commitTags()
  parents.delete('a')
  const settlement = product.settleRemovedInboxItems(['a'])
  await release()
  const [deleted, existing] = await outcomes
  assert.equal(deleted.reason?.name, 'InboxScopeMembershipLostError')
  assert.equal(existing.status, 'fulfilled')
  assert.deepEqual(written, ['b'])
  assert.deepEqual((await commit).updatedBookmarkIds, ['b'])
  assert.deepEqual(await world.storedTagIds(), ['b'], 'no orphan tag record')
  await settlement
  assert.deepEqual((await world.firstFilter()).skippedIds, ['a'], 'the early filter drops it as well')
})

for (const swapped of [true, false]) {
  test(`after 50 bookmarks are moved and tagged, 51 and 52 are ${swapped ? 'blocked once they leave the list' : 'written when nothing changed'}`, async () => {
    const ids = Array.from({ length: 52 }, (_, index) => `b${String(index + 1).padStart(2, '0')}`)
    const world = await createProductWorld(ids, { listed: ids, folderId: '' })
    const [first, second] = [ids.slice(0, 50), ids.slice(50)]
    for (const id of first) await world.moveInBatch(id)
    await world.commitTags(world.targets.slice(0, 50))
    assert.deepEqual(await world.storedTagIds(), first)
    if (swapped) await world.setListed(first)
    const moves = await Promise.allSettled(second.map((id) => world.moveInBatch(id)))
    await world.commitTags(world.targets.slice(50))
    assert.deepEqual(moves.map((move) => move.reason?.name), swapped ? Array(2).fill('InboxScopeMembershipLostError') : [undefined, undefined])
    assert.deepEqual(await world.storedTagIds(), swapped ? first : ids)
    assert.deepEqual(ids.filter((id) => world.parents.get(id) === TARGET), swapped ? first : ids)
  })
}

test('property: own moves keep their scope only while the bookmark exists where this batch put it', async () => {
  const outcomes = { kept: 0, dropped: 0 }
  for (let seed = 1; seed <= 200; seed += 1) {
    const random = createRandom(seed)
    const ids = ['a', 'b', 'c', 'd']
    const world = await createProductWorld(ids, { listed: ids.filter(() => random() < 0.3) })
    const moved = ids.filter(() => random() < 0.6)
    for (const id of moved) await world.moveInBatch(id)
    const places = [INBOX_FOLDER, TARGET, OUTSIDE, null]
    for (const id of ids) {
      if (random() < 0.4) continue
      const place = places[Math.floor(random() * places.length)]
      if (place) world.parents.set(id, place)
      else world.parents.delete(id)
    }
    const listed = ids.filter(() => random() < 0.3)
    await world.setListed(listed)
    const expected = ids.filter((id) => {
      const place = world.parents.get(id)
      return Boolean(place) && (listed.includes(id) || place === INBOX_FOLDER || (place === TARGET && moved.includes(id)))
    })
    await world.commitTags()
    assert.deepEqual(await world.storedTagIds(), expected, `seed ${seed}: moved ${moved}, listed ${listed}, at ${[...world.parents]}`)
    outcomes.kept += expected.length
    outcomes.dropped += ids.length - expected.length
  }
  assert.ok(outcomes.kept > 100 && outcomes.dropped > 100, JSON.stringify(outcomes))
})
