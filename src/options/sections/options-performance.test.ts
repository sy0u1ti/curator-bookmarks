import assert from 'node:assert/strict'
import test from 'node:test'
import { availabilityState, managerState } from '../shared-options/state.js'
import { applyDuplicateStrategy, deleteSelectedDuplicates } from './duplicates.js'
import { deleteSelectedRedirects, updateSelectedRedirects } from './redirects.js'

function duplicateFixture(groupCount: number) {
  let groupReads = 0
  let bookmarkReads = 0
  const groups = Array.from({ length: groupCount }, (_, index) => {
    const item = (offset: number) => ({
      get id() { bookmarkReads++; return `bookmark-${index * 2 + offset}` },
      url: `https://example.test/${index}`,
      displayUrl: `example.test/${index}`,
      normalizedTitle: `bookmark ${index}`,
      normalizedUrl: `https://example.test/${index}`,
      duplicateKey: `https://example.test/${index}`,
      domain: 'example.test',
      ancestorIds: [] as string[],
      parentId: '1',
      index: offset,
      dateAdded: offset,
      path: 'Bookmarks',
      title: `Bookmark ${index}`
    })
    return {
      get id() { groupReads++; return `group-${index}` },
      key: `https://example.test/${index}`,
      displayUrl: `example.test/${index}`,
      items: [item(1), item(0)],
      folders: [{ id: '1', title: 'Bookmarks', path: 'Bookmarks' }],
      isCrossFolder: false,
      hasTitleVariants: false,
      risk: 'low',
      riskWeight: 0,
      latestItemId: `bookmark-${index * 2 + 1}`,
      oldestItemId: `bookmark-${index * 2}`,
      shorterPathItemId: `bookmark-${index * 2 + 1}`,
      fullerTitleItemId: `bookmark-${index * 2 + 1}`,
      taggedItemId: '',
      newTabSourceItemId: '',
      recentItemId: '',
      recommendedKeepId: `bookmark-${index * 2 + 1}`,
      recommendation: { kind: 'latest', label: '最新', reason: '', item: null }
    }
  })
  managerState.duplicateGroups = groups
  managerState.selectedDuplicateIds = new Set()
  return {
    resetReads() { groupReads = 0; bookmarkReads = 0 },
    reads() { return { groups: groupReads, bookmarks: bookmarkReads } }
  }
}

test('applying a duplicate strategy visits the catalog linearly and keeps the selected version', () => {
  const count = 1000
  const fixture = duplicateFixture(count)
  let renders = 0
  applyDuplicateStrategy('newest', { renderAvailabilitySection() { renders++ } })
  assert.equal(renders, 1)
  assert.equal(managerState.selectedDuplicateIds.size, count)
  for (let index = 0; index < count; index++) {
    assert.ok(managerState.selectedDuplicateIds.has(`bookmark-${index * 2}`))
    assert.ok(!managerState.selectedDuplicateIds.has(`bookmark-${index * 2 + 1}`))
  }
  assert.ok(fixture.reads().groups <= count * 2, `Repeated group scans: ${JSON.stringify(fixture.reads())}`)
})

test('duplicate deletion visits each selected bookmark without rescanning every group', async () => {
  const count = 1000
  const fixture = duplicateFixture(count)
  managerState.selectedDuplicateIds = new Set(Array.from({ length: count }, (_, index) => `bookmark-${index * 2}`))
  let lockRequests = 0
  await deleteSelectedDuplicates({
    recycleCallbacks: {
      claimAvailabilityMutationLock: async () => { lockRequests++; return null },
      renderAvailabilitySection() {}
    },
    renderAvailabilitySection() {}
  })
  assert.equal(lockRequests, 1, 'A recoverable deletion starts without a confirmation step')
  assert.ok(fixture.reads().bookmarks <= count * 10, `Repeated bookmark scans: ${JSON.stringify(fixture.reads())}`)
})

test('duplicate deletion still blocks a selection that would empty a group', async () => {
  duplicateFixture(1)
  managerState.selectedDuplicateIds = new Set(['bookmark-0', 'bookmark-1'])
  let lockRequests = 0
  await deleteSelectedDuplicates({
    recycleCallbacks: {
      claimAvailabilityMutationLock: async () => { lockRequests++; return null },
      renderAvailabilitySection() {}
    },
    renderAvailabilitySection() {}
  })
  assert.equal(lockRequests, 0)
  assert.match(availabilityState.lastError, /每组至少需要保留 1 条/)
})

test('redirect previews retain selected current results and ignore stale selection ids', async () => {
  availabilityState.lastCompletedAt = 1
  availabilityState.redirectResults = Array.from({ length: 2000 }, (_, index) => ({
    id: `redirect-${index}`,
    title: `Redirect ${index}`,
    url: `https://example.test/${index}`,
    displayUrl: `example.test/${index}`,
    normalizedTitle: `redirect ${index}`,
    normalizedUrl: `https://example.test/${index}`,
    duplicateKey: `https://example.test/${index}`,
    domain: 'example.test',
    path: 'Bookmarks',
    ancestorIds: [] as string[],
    parentId: '1',
    index,
    dateAdded: 0,
    badgeText: '已跳转',
    detail: '',
    finalUrl: `https://example.test/${index}/updated`,
    status: 'redirected' as const
  }))
  managerState.selectedRedirectIds = new Set(['redirect-0', 'redirect-1999', 'stale-id'])
  const confirmations: string[] = []
  let lockRequests = 0
  const callbacks = {
    getCurrentAvailabilityScopeMeta: () => ({ key: 'all', type: 'all' as const }),
    confirm: async ({ title }: { title: string }) => { confirmations.push(title); return false },
    recycleCallbacks: {
      claimAvailabilityMutationLock: async () => { lockRequests++; return null },
      renderAvailabilitySection() {}
    },
    renderAvailabilitySection() {}
  }
  await updateSelectedRedirects(callbacks)
  assert.deepEqual(confirmations, ['更新 2 条重定向书签 URL？'])
  assert.equal(managerState.selectedRedirectIds.size, 3, 'Cancelling an update preserves the selection')
  await deleteSelectedRedirects(callbacks)
  assert.deepEqual(confirmations, ['更新 2 条重定向书签 URL？'], 'A recoverable deletion is not confirmed')
  assert.equal(lockRequests, 1)
})
