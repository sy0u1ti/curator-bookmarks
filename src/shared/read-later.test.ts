import assert from 'node:assert/strict'
import { afterEach, describe, test } from 'node:test'
import {
  DEFAULT_READ_LATER_STATE,
  MAX_READ_LATER_ITEMS,
  MAX_READ_LATER_TITLE_LENGTH,
  MAX_READ_LATER_URL_LENGTH,
  READ_LATER_STORAGE_KEY,
  addReadLaterItem,
  clearCompletedReadLaterItems,
  clearReadLaterItemBookmarkId,
  countReadLaterItems,
  enqueueReadLaterItem,
  loadReadLaterStateDetailed,
  markReadLaterItemDone,
  markReadLaterItemUnread,
  mutateReadLaterState,
  normalizeReadLaterState,
  normalizeReadLaterUrl,
  removeReadLaterItem,
  saveReadLaterState,
  setReadLaterItemBookmarkId,
  toggleReadLaterItemDone,
  type ReadLaterItem,
  type ReadLaterState
} from './read-later.js'

const originalChromeDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'chrome')

function restoreGlobalChrome(): void {
  if (originalChromeDescriptor) {
    Object.defineProperty(globalThis, 'chrome', originalChromeDescriptor)
  } else {
    delete (globalThis as { chrome?: unknown }).chrome
  }
}

afterEach(() => {
  restoreGlobalChrome()
})

describe('read-later module', () => {
  test('normalizeReadLaterUrl validates http/https URLs and builds canonical dedup keys', () => {
    const normalizedHttps = normalizeReadLaterUrl(
      '  HTTPS://WWW.Example.COM/articles/deep-dive/?utm_source=hn&b=2&fbclid=xyz&a=1&gclid=999#comments  '
    )
    assert.ok(normalizedHttps)
    assert.equal(normalizedHttps.host, 'example.com')
    assert.equal(normalizedHttps.canonicalKey, 'https://example.com/articles/deep-dive?a=1&b=2')
    assert.equal(
      normalizedHttps.url,
      'https://www.example.com/articles/deep-dive/?utm_source=hn&b=2&fbclid=xyz&a=1&gclid=999#comments'
    )

    const normalizedRoot = normalizeReadLaterUrl('http://example.com/')
    assert.ok(normalizedRoot)
    assert.equal(normalizedRoot.canonicalKey, 'http://example.com/')

    const normalizedRootWithoutSlash = normalizeReadLaterUrl('http://www.example.com')
    assert.ok(normalizedRootWithoutSlash)
    assert.equal(normalizedRootWithoutSlash.canonicalKey, 'http://example.com/')

    const sameCanonical = normalizeReadLaterUrl('https://example.com/articles/deep-dive?a=1&b=2')
    assert.ok(sameCanonical)
    assert.equal(sameCanonical.canonicalKey, normalizedHttps.canonicalKey)

    const rejectedUrls: unknown[] = [
      '',
      '   ',
      null,
      undefined,
      123,
      'javascript:alert(1)',
      'JAVASCRIPT:void(0)',
      'data:text/html,<script>alert(1)</script>',
      'chrome://settings',
      'file:///C:/Windows/win.ini',
      'about:blank',
      'blob:https://example.com/1234',
      'http:example.com/no-slashes',
      'https://example.com/with space',
      'https://example.com/with\nnewline',
      'not a valid url',
      `https://example.com/${'a'.repeat(MAX_READ_LATER_URL_LENGTH)}`
    ]

    for (const candidate of rejectedUrls) {
      assert.equal(
        normalizeReadLaterUrl(candidate),
        null,
        `Expected URL to be rejected: ${String(candidate).slice(0, 60)}`
      )
    }
  })

  test('addReadLaterItem validates, prepends, deduplicates unread, and re-queues completed URLs', () => {
    const invalidResult = addReadLaterItem(
      DEFAULT_READ_LATER_STATE,
      { url: 'javascript:alert(1)', title: 'Bad' },
      1000
    )
    assert.equal(invalidResult.item, null)
    assert.equal(invalidResult.duplicate, false)
    assert.equal(invalidResult.error, '请输入有效的 http:// 或 https:// 网址')
    assert.equal(invalidResult.state.items.length, 0)

    const firstAdd = addReadLaterItem(
      DEFAULT_READ_LATER_STATE,
      { url: 'https://www.example.com/post-one/' },
      1000
    )
    assert.equal(firstAdd.duplicate, false)
    assert.ok(firstAdd.item)
    assert.match(firstAdd.item.id, /^rl-1000-/)
    assert.equal(firstAdd.item.title, 'example.com')
    assert.equal(firstAdd.item.host, 'example.com')
    assert.equal(firstAdd.item.readAt, null)

    const secondAdd = addReadLaterItem(
      firstAdd.state,
      { url: 'https://docs.example.org/guide', title: 'Engineering Guide' },
      2000
    )
    assert.equal(secondAdd.duplicate, false)
    assert.equal(secondAdd.state.items.length, 2)
    assert.equal(secondAdd.state.items[0].host, 'docs.example.org')

    const dupUnreadWithBetterTitle = addReadLaterItem(
      secondAdd.state,
      {
        url: 'https://example.com/post-one?utm_medium=social&fbclid=abc',
        title: 'Post One Detailed Title'
      },
      3000
    )
    assert.equal(dupUnreadWithBetterTitle.duplicate, true)
    assert.equal(dupUnreadWithBetterTitle.state.items.length, 2)
    assert.equal(dupUnreadWithBetterTitle.state.items[0].id, firstAdd.item.id)
    assert.equal(dupUnreadWithBetterTitle.state.items[0].title, 'Post One Detailed Title')
    assert.equal(dupUnreadWithBetterTitle.state.items[0].readAt, null)

    const dupUnreadWithoutTitle = addReadLaterItem(
      dupUnreadWithBetterTitle.state,
      { url: 'https://example.com/post-one' },
      3500
    )
    assert.equal(dupUnreadWithoutTitle.duplicate, true)
    assert.equal(dupUnreadWithoutTitle.state.items[0].title, 'Post One Detailed Title')

    const markedDoneState = markReadLaterItemDone(
      dupUnreadWithoutTitle.state,
      firstAdd.item.id,
      4000
    )
    assert.equal(markedDoneState.items[0].readAt, 4000)

    const requeued = addReadLaterItem(
      markedDoneState,
      { url: 'https://www.example.com/post-one/?gclid=123', title: 'Post One Re-read' },
      5000
    )
    assert.equal(requeued.duplicate, true)
    assert.equal(requeued.state.items.length, 2)
    assert.equal(requeued.state.items[0].id, firstAdd.item.id)
    assert.equal(requeued.state.items[0].readAt, null)
    assert.equal(requeued.state.items[0].addedAt, 5000)
    assert.equal(requeued.state.items[0].title, 'Post One Re-read')
  })

  test('enforces MAX_READ_LATER_ITEMS cap by preserving unread items over oldest completed items', () => {
    const items: ReadLaterItem[] = []
    for (let index = 0; index < MAX_READ_LATER_ITEMS; index += 1) {
      const isCompleted = index < 5
      items.push({
        id: `rl-seed-${index}`,
        url: `https://example.com/article-${index}`,
        title: `Article ${index}`,
        host: 'example.com',
        addedAt: 1000 + index,
        readAt: isCompleted ? 5000 + (4 - index) * 100 : null
      })
    }

    const seedState: ReadLaterState = {
      version: 1,
      items,
      updatedAt: 9000
    }

    const afterOverflowAdd = addReadLaterItem(
      seedState,
      { url: 'https://example.com/article-newest', title: 'Newest Article' },
      10000
    )
    assert.equal(afterOverflowAdd.state.items.length, MAX_READ_LATER_ITEMS)
    assert.equal(afterOverflowAdd.state.items[0].title, 'Newest Article')

    const survivingIds = new Set(afterOverflowAdd.state.items.map((entry) => entry.id))
    assert.equal(survivingIds.has('rl-seed-4'), false)
    assert.equal(survivingIds.has('rl-seed-0'), true)

    const counts = countReadLaterItems(afterOverflowAdd.state)
    assert.equal(counts.unreadCount, MAX_READ_LATER_ITEMS - 4)
    assert.equal(counts.completedCount, 4)
    assert.equal(counts.totalCount, MAX_READ_LATER_ITEMS)

    const allUnreadItems: ReadLaterItem[] = []
    for (let index = 0; index < MAX_READ_LATER_ITEMS; index += 1) {
      allUnreadItems.push({
        id: `rl-unread-${index}`,
        url: `https://unread.example/post-${index}`,
        title: `Unread ${index}`,
        host: 'unread.example',
        addedAt: 1000 + index,
        readAt: null
      })
    }
    const unreadOverflow = addReadLaterItem(
      { version: 1, items: allUnreadItems, updatedAt: 2000 },
      { url: 'https://unread.example/brand-new', title: 'Brand New' },
      9999
    )
    assert.equal(unreadOverflow.state.items.length, MAX_READ_LATER_ITEMS)
    assert.equal(unreadOverflow.state.items[0].title, 'Brand New')
    assert.equal(
      unreadOverflow.state.items.some((entry) => entry.id === 'rl-unread-0'),
      false
    )
  })

  test('supports toggle done, mark done, bookmarkId promotion, remove, clear completed, and counts', () => {
    const addedOne = addReadLaterItem(
      DEFAULT_READ_LATER_STATE,
      { url: 'https://example.com/one', title: 'Article One' },
      1000
    )
    const addedTwo = addReadLaterItem(
      addedOne.state,
      { url: 'https://example.com/two', title: 'Article Two' },
      2000
    )
    const firstId = addedOne.item!.id
    const secondId = addedTwo.item!.id

    const toggledDone = toggleReadLaterItemDone(addedTwo.state, firstId, 3000)
    assert.equal(toggledDone.items.find((entry) => entry.id === firstId)?.readAt, 3000)
    assert.deepEqual(countReadLaterItems(toggledDone), {
      unreadCount: 1,
      completedCount: 1,
      totalCount: 2
    })

    const toggledBackUnread = toggleReadLaterItemDone(toggledDone, firstId, 3500)
    assert.equal(toggledBackUnread.items.find((entry) => entry.id === firstId)?.readAt, null)

    const markedDone = markReadLaterItemDone(toggledBackUnread, firstId, 4000)
    assert.equal(markedDone.items.find((entry) => entry.id === firstId)?.readAt, 4000)
    assert.equal(markReadLaterItemDone(markedDone, firstId, 4500), markedDone)

    const promoted = setReadLaterItemBookmarkId(markedDone, secondId, 'bm-42', 5000)
    assert.equal(promoted.items.find((entry) => entry.id === secondId)?.bookmarkId, 'bm-42')
    assert.equal(setReadLaterItemBookmarkId(promoted, secondId, 'bm-42', 5500), promoted)
    assert.equal(setReadLaterItemBookmarkId(promoted, 'missing-id', 'bm-99', 5500), promoted)

    const cleared = clearCompletedReadLaterItems(promoted, 6000)
    assert.equal(cleared.removedCount, 1)
    assert.equal(cleared.state.items.length, 1)
    assert.equal(cleared.state.items[0].id, secondId)

    const clearedAgain = clearCompletedReadLaterItems(cleared.state, 6500)
    assert.equal(clearedAgain.removedCount, 0)
    assert.equal(clearedAgain.state, cleared.state)

    const removedUnknown = removeReadLaterItem(cleared.state, 'non-existent', 7000)
    assert.equal(removedUnknown, cleared.state)

    const removed = removeReadLaterItem(cleared.state, secondId, 7000)
    assert.equal(removed.items.length, 0)
    assert.equal(removed.updatedAt, 7000)
  })

  test('normalizeReadLaterState sanitizes corrupted payloads, strips garbage fields, and deduplicates newest', () => {
    assert.deepEqual(normalizeReadLaterState(null), DEFAULT_READ_LATER_STATE)
    assert.deepEqual(normalizeReadLaterState('broken'), DEFAULT_READ_LATER_STATE)
    assert.deepEqual(normalizeReadLaterState([]), DEFAULT_READ_LATER_STATE)

    const oversizedTitle = `  Hello\n\tWorld  ${'x'.repeat(MAX_READ_LATER_TITLE_LENGTH + 20)}`
    const normalized = normalizeReadLaterState({
      version: 99,
      updatedAt: 8888.9,
      extraRootGarbage: true,
      items: [
        null,
        'bad-entry',
        {
          id: 'bad-proto',
          url: 'javascript:alert(1)',
          title: 'XSS',
          addedAt: 100,
          readAt: null
        },
        {
          id: 'dup-older',
          url: 'https://www.example.com/post/?utm_source=feed',
          title: 'Older Title',
          addedAt: 1000,
          readAt: 1500,
          bookmarkId: 'bm-preserved',
          unexpectedProp: 'strip-me'
        },
        {
          id: 'dup-newer',
          url: 'https://example.com/post',
          title: oversizedTitle,
          addedAt: 2000,
          readAt: null,
          unexpectedProp: 'also-strip'
        },
        {
          id: 'dup-newer',
          url: 'https://second.example.com/article',
          title: '   ',
          addedAt: -50,
          readAt: 'invalid'
        }
      ]
    })

    assert.equal(normalized.version, 1)
    assert.equal(normalized.updatedAt, 8888)
    assert.equal(normalized.items.length, 2)

    const firstItem = normalized.items[0]
    assert.equal(firstItem.id, 'dup-newer')
    assert.equal(firstItem.host, 'example.com')
    assert.equal(firstItem.addedAt, 2000)
    assert.equal(firstItem.readAt, null)
    assert.equal(firstItem.bookmarkId, 'bm-preserved')
    assert.equal(firstItem.title.length, MAX_READ_LATER_TITLE_LENGTH)
    assert.ok(firstItem.title.startsWith('Hello World '))
    assert.equal('unexpectedProp' in firstItem, false)

    const secondItem = normalized.items[1]
    assert.notEqual(secondItem.id, firstItem.id)
    assert.equal(secondItem.title, 'second.example.com')
    assert.equal(secondItem.addedAt, 0)
    assert.equal(secondItem.readAt, null)
    assert.equal('bookmarkId' in secondItem, false)
  })

  test('loadReadLaterStateDetailed and saveReadLaterState round-trip and surface Chrome storage errors', async () => {
    const store: Record<string, unknown> = {}
    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      value: {
        storage: {
          local: {
            get: (keys: string[], callback: (items: Record<string, unknown>) => void) => {
              const result: Record<string, unknown> = {}
              for (const storageKey of keys) {
                result[storageKey] = store[storageKey]
              }
              callback(result)
            },
            set: (items: Record<string, unknown>, callback: () => void) => {
              Object.assign(store, items)
              callback()
            }
          }
        },
        runtime: {}
      }
    })

    const added = addReadLaterItem(
      DEFAULT_READ_LATER_STATE,
      { url: 'https://example.com/long-read', title: 'Long Read' },
      12345
    )
    const saved = await saveReadLaterState(added.state)
    assert.equal(saved.items.length, 1)
    assert.ok(store[READ_LATER_STORAGE_KEY])

    const loaded = await loadReadLaterStateDetailed()
    assert.equal(loaded.ok, true)
    assert.equal(loaded.error, '')
    assert.equal(loaded.state.items.length, 1)
    assert.equal(loaded.state.items[0].title, 'Long Read')
    assert.equal(loaded.state.items[0].url, 'https://example.com/long-read')

    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      value: {
        storage: {
          local: {
            get: (_keys: string[], callback: (items: Record<string, unknown>) => void) => {
              ;(globalThis.chrome.runtime as { lastError?: { message: string } }).lastError = {
                message: 'read-later quota read failed'
              }
              callback({})
              delete (globalThis.chrome.runtime as { lastError?: { message: string } }).lastError
            },
            set: (_items: Record<string, unknown>, callback: () => void) => {
              ;(globalThis.chrome.runtime as { lastError?: { message: string } }).lastError = {
                message: 'read-later quota write failed'
              }
              callback()
              delete (globalThis.chrome.runtime as { lastError?: { message: string } }).lastError
            }
          }
        },
        runtime: {}
      }
    })

    const failedLoad = await loadReadLaterStateDetailed()
    assert.equal(failedLoad.ok, false)
    assert.equal(failedLoad.state.items.length, 0)
    assert.match(failedLoad.error, /read-later quota read failed/)

    await assert.rejects(
      () => saveReadLaterState(added.state),
      /read-later quota write failed/
    )
  })

  test('preserves SPA hash routes in canonicalKey while still collapsing normal anchors', () => {
    const docOne = normalizeReadLaterUrl('https://site.example/#/doc/1/')
    const docTwo = normalizeReadLaterUrl('https://site.example/#/doc/2')
    const anchorOne = normalizeReadLaterUrl('https://site.example/post#intro')
    const anchorTwo = normalizeReadLaterUrl('https://site.example/post#conclusion')

    assert.ok(docOne && docTwo && anchorOne && anchorTwo)
    assert.notEqual(docOne.canonicalKey, docTwo.canonicalKey)
    assert.equal(docOne.canonicalKey, 'https://site.example/#/doc/1')
    assert.equal(anchorOne.canonicalKey, anchorTwo.canonicalKey)

    const first = addReadLaterItem(DEFAULT_READ_LATER_STATE, {
      url: 'https://site.example/#/doc/1',
      title: 'Doc 1'
    })
    const second = addReadLaterItem(first.state, {
      url: 'https://site.example/#/doc/2',
      title: 'Doc 2'
    })
    assert.equal(second.duplicate, false)
    assert.equal(second.state.items.length, 2)
  })

  test('mutateReadLaterState and enqueueReadLaterItem serialize concurrent updates without losing items', async () => {
    const backingStore: Record<string, unknown> = {}
    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      writable: true,
      value: {
        storage: {
          local: {
            get: (keys: string[], callback: (items: Record<string, unknown>) => void) => {
              setTimeout(() => {
                const response: Record<string, unknown> = {}
                for (const key of keys) {
                  response[key] = backingStore[key]
                }
                callback(response)
              }, 10)
            },
            set: (items: Record<string, unknown>, callback: () => void) => {
              setTimeout(() => {
                Object.assign(backingStore, items)
                callback()
              }, 10)
            }
          }
        },
        runtime: {}
      }
    })

    const [firstResult, secondResult] = await Promise.all([
      enqueueReadLaterItem({ url: 'https://a.example/one', title: 'One' }, 1000),
      enqueueReadLaterItem({ url: 'https://b.example/two', title: 'Two' }, 1000)
    ])
    assert.equal(firstResult.ok, true)
    assert.equal(secondResult.ok, true)

    const loaded = await loadReadLaterStateDetailed()
    assert.equal(loaded.ok, true)
    assert.equal(loaded.state.items.length, 2)

    const targetId = loaded.state.items[0].id
    const doneTx = await mutateReadLaterState((currentState) => ({
      nextState: markReadLaterItemDone(currentState, targetId, 2000)
    }))
    assert.equal(doneTx.ok, true)
    assert.ok(doneTx.state.items.find((entry) => entry.id === targetId)?.readAt !== null)

    const unreadTx = await mutateReadLaterState((currentState) => ({
      nextState: markReadLaterItemUnread(currentState, targetId, 3000)
    }))
    assert.equal(unreadTx.ok, true)
    assert.equal(unreadTx.state.items.find((entry) => entry.id === targetId)?.readAt, null)

    const clearedBookmark = clearReadLaterItemBookmarkId(
      setReadLaterItemBookmarkId(unreadTx.state, targetId, 'bm-77', 3100),
      targetId,
      3200
    )
    assert.equal(clearedBookmark.items.find((entry) => entry.id === targetId)?.bookmarkId, undefined)
  })
})

test('addReadLaterItem reuses unique explicit id and avoids colliding with existing ids', () => {
  const initial = DEFAULT_READ_LATER_STATE
  const first = addReadLaterItem(
    initial,
    { id: 'rl-fixed-1', url: 'https://example.com/a', title: 'A' },
    5000
  )
  assert.equal(first.item?.id, 'rl-fixed-1')

  const second = addReadLaterItem(
    first.state,
    { id: 'rl-fixed-1', url: 'https://example.com/b', title: 'B' },
    5001
  )
  assert.ok(second.item?.id)
  assert.notEqual(second.item?.id, 'rl-fixed-1')
})
