import assert from 'node:assert/strict'
import { test } from 'node:test'
import { IDBFactory } from 'fake-indexeddb'
import { SUPPRESS_AUTO_BOOKMARK_MUTATIONS_MESSAGE } from './auto-mutation-suppression.js'
import {
  __resetBookmarkTagRepositoryForTest,
  loadBookmarkTagIndex,
  normalizeBookmarkTagRecord,
  saveBookmarkTagIndex
} from './bookmark-tags.js'
import {
  applyBulkUrlReplace,
  hasUnsafeNestedQuantifiers,
  isSafeHttpUrl,
  MAX_BULK_URL_REGEX_LENGTH,
  MAX_BULK_URL_REGEX_URL_LENGTH,
  scanBookmarksForBulkUrlReplace,
  undoBulkUrlReplace
} from './url-bulk-replace.js'

const SAMPLE_BOOKMARKS = [
  {
    id: 'bm-1',
    title: 'Legacy Docs',
    url: 'http://old.example.com/docs/intro?ref=old.example.com',
    folderPath: '书签栏 / 开发 / 前端'
  },
  {
    id: 'bm-2',
    title: 'Uppercase Host',
    url: 'https://OLD.EXAMPLE.COM/api/v1',
    folderPath: '书签栏 / 开发 / 后端'
  },
  {
    id: 'bm-3',
    title: 'Other Site',
    url: 'https://keep.example.org/home',
    folderPath: '书签栏 / 开发工具'
  }
]

test('scanBookmarksForBulkUrlReplace performs plain global replacement with case sensitivity and folder prefix filtering', () => {
  const insensitiveResult = scanBookmarksForBulkUrlReplace(SAMPLE_BOOKMARKS, {
    find: 'old.example.com',
    replace: 'new.example.com'
  })
  assert.equal(insensitiveResult.error, null)
  assert.equal(insensitiveResult.skippedInvalidCount, 0)
  assert.equal(insensitiveResult.matches.length, 2)
  assert.equal(
    insensitiveResult.matches[0].nextUrl,
    'http://new.example.com/docs/intro?ref=new.example.com'
  )
  assert.equal(insensitiveResult.matches[1].nextUrl, 'https://new.example.com/api/v1')

  const sensitiveResult = scanBookmarksForBulkUrlReplace(SAMPLE_BOOKMARKS, {
    find: 'old.example.com',
    replace: 'new.example.com',
    caseSensitive: true
  })
  assert.equal(sensitiveResult.matches.length, 1)
  assert.equal(sensitiveResult.matches[0].bookmarkId, 'bm-1')

  const folderFiltered = scanBookmarksForBulkUrlReplace(
    [
      ...SAMPLE_BOOKMARKS,
      {
        id: 'bm-4',
        title: 'Sibling Folder',
        url: 'https://old.example.com/tool',
        folderPath: '书签栏 / 开发工具'
      }
    ],
    {
      find: 'old.example.com',
      replace: 'new.example.com',
      folderPathPrefix: '书签栏/开发'
    }
  )
  assert.deepEqual(
    folderFiltered.matches.map((match) => match.bookmarkId),
    ['bm-1', 'bm-2']
  )
})

test('scanBookmarksForBulkUrlReplace supports regex capture groups and rejects invalid or dangerous patterns', () => {
  const regexResult = scanBookmarksForBulkUrlReplace(SAMPLE_BOOKMARKS, {
    find: '^http://([^/]+)/docs/(.+)$',
    replace: 'https://$1/v2/$2',
    useRegex: true
  })
  assert.equal(regexResult.error, null)
  assert.equal(regexResult.matches.length, 1)
  assert.equal(
    regexResult.matches[0].nextUrl,
    'https://old.example.com/v2/intro?ref=old.example.com'
  )

  const emptyFindResult = scanBookmarksForBulkUrlReplace(SAMPLE_BOOKMARKS, {
    find: '   ',
    replace: 'https://new.example.com'
  })
  assert.ok(emptyFindResult.error)
  assert.equal(emptyFindResult.matches.length, 0)

  const invalidSyntaxResult = scanBookmarksForBulkUrlReplace(SAMPLE_BOOKMARKS, {
    find: '(unclosed',
    replace: 'x',
    useRegex: true
  })
  assert.ok(invalidSyntaxResult.error)

  const overlyLongResult = scanBookmarksForBulkUrlReplace(SAMPLE_BOOKMARKS, {
    find: 'a'.repeat(MAX_BULK_URL_REGEX_LENGTH + 1),
    replace: 'b',
    useRegex: true
  })
  assert.ok(overlyLongResult.error)

  assert.equal(hasUnsafeNestedQuantifiers('(a+)+'), true)
  assert.equal(hasUnsafeNestedQuantifiers('([a-z]+)*'), true)
  assert.equal(hasUnsafeNestedQuantifiers('(a|aa)+'), true)
  assert.equal(hasUnsafeNestedQuantifiers('(a|aa){2,10}'), true)
  assert.equal(hasUnsafeNestedQuantifiers('(?:[a-z0-9]+){2,}'), true)
  assert.equal(hasUnsafeNestedQuantifiers('.*.*.*.*!'), true)
  assert.equal(hasUnsafeNestedQuantifiers('\\w*\\w*\\w*!'), true)
  assert.equal(hasUnsafeNestedQuantifiers('\\S+\\S+'), true)
  assert.equal(hasUnsafeNestedQuantifiers('.+.+'), true)
  assert.equal(hasUnsafeNestedQuantifiers('(.*)(.*)'), true)
  assert.equal(hasUnsafeNestedQuantifiers('.*\\.?.*'), true)
  assert.equal(hasUnsafeNestedQuantifiers('a+x+b+'), true)
  assert.equal(hasUnsafeNestedQuantifiers('(\\w+)\\1'), true)
  assert.equal(hasUnsafeNestedQuantifiers('(a)\\1+'), true)
  assert.equal(hasUnsafeNestedQuantifiers('^https?://(old|legacy)\\.example\\.com/(.*)$'), false)
  assert.equal(hasUnsafeNestedQuantifiers('^https://(\\d{1,3}\\.){3}\\d{1,3}/'), false)

  const redosResult = scanBookmarksForBulkUrlReplace(SAMPLE_BOOKMARKS, {
    find: '(a+)+$',
    replace: 'b',
    useRegex: true
  })
  assert.ok(redosResult.error)
  assert.equal(redosResult.matches.length, 0)

  const longAdversarialUrl = `https://example.com/${'a'.repeat(2000)}`
  for (const dangerousPattern of ['.*.*.*.*!', '\\w*\\w*\\w*!']) {
    const startedAt = Date.now()
    const blockedResult = scanBookmarksForBulkUrlReplace(
      [{ id: 'bm-redos', title: 'Adversarial', url: longAdversarialUrl }],
      {
        find: dangerousPattern,
        replace: 'x',
        useRegex: true
      }
    )
    const elapsedMs = Date.now() - startedAt
    assert.ok(blockedResult.error, `Expected ReDoS rejection for ${dangerousPattern}`)
    assert.equal(blockedResult.matches.length, 0)
    assert.ok(elapsedMs < 200, `Expected immediate rejection for ${dangerousPattern}, took ${elapsedMs}ms`)
  }
})

test('scanBookmarksForBulkUrlReplace strictly blocks non-http(s) protocols and malformed URLs', () => {
  assert.equal(isSafeHttpUrl('https://example.com/a?b=1#c'), true)
  assert.equal(isSafeHttpUrl('http://localhost:3000/test'), true)
  assert.equal(isSafeHttpUrl('javascript:alert(1)'), false)
  assert.equal(isSafeHttpUrl('data:text/html,<h1>x</h1>'), false)
  assert.equal(isSafeHttpUrl('chrome://settings'), false)
  assert.equal(isSafeHttpUrl('https://'), false)
  assert.equal(isSafeHttpUrl('not a url'), false)

  const dangerResult = scanBookmarksForBulkUrlReplace(
    [
      { id: 'bm-js', title: 'JS', url: 'https://example.com/page' },
      { id: 'bm-data', title: 'Data', url: 'http://example.com/doc' }
    ],
    {
      find: '^https?://example\\.com/',
      replace: 'javascript:',
      useRegex: true
    }
  )
  assert.equal(dangerResult.error, null)
  assert.equal(dangerResult.matches.length, 0)
  assert.equal(dangerResult.skippedInvalidCount, 2)

  const chromeSchemeResult = scanBookmarksForBulkUrlReplace(
    [{ id: 'bm-chrome', title: 'Chrome', url: 'https://settings.example/' }],
    {
      find: 'https://',
      replace: 'chrome://'
    }
  )
  assert.equal(chromeSchemeResult.matches.length, 0)
  assert.equal(chromeSchemeResult.skippedInvalidCount, 1)

  const nonHttpSourceResult = scanBookmarksForBulkUrlReplace(
    [
      { id: 'bm-src-js', title: 'Bookmarklet', url: 'javascript:alert("old")' },
      { id: 'bm-src-chrome', title: 'Settings', url: 'chrome://settings/old' },
      { id: 'bm-src-file', title: 'Local File', url: 'file:///tmp/old.html' },
      { id: 'bm-src-http', title: 'Valid', url: 'https://old.example.com/page' }
    ],
    {
      find: 'old',
      replace: 'new'
    }
  )
  assert.equal(nonHttpSourceResult.error, null)
  assert.equal(nonHttpSourceResult.skippedInvalidCount, 0)
  assert.deepEqual(
    nonHttpSourceResult.matches.map((match) => match.bookmarkId),
    ['bm-src-http']
  )
})

test('scanBookmarksForBulkUrlReplace caps URL length in regex mode and detects existing and batch duplicate conflicts', () => {
  const overLongUrl = `https://old.example.com/${'x'.repeat(MAX_BULK_URL_REGEX_URL_LENGTH)}`
  const lengthCapResult = scanBookmarksForBulkUrlReplace(
    [
      { id: 'bm-long', title: 'Overlong', url: overLongUrl },
      { id: 'bm-normal', title: 'Normal', url: 'https://old.example.com/short' }
    ],
    {
      find: 'old\\.example\\.com',
      replace: 'new.example.com',
      useRegex: true
    }
  )
  assert.equal(lengthCapResult.error, null)
  assert.equal(lengthCapResult.skippedTooLongCount, 1)
  assert.deepEqual(
    lengthCapResult.matches.map((match) => match.bookmarkId),
    ['bm-normal']
  )

  const duplicateScanResult = scanBookmarksForBulkUrlReplace(
    [
      {
        id: 'bm-existing-target',
        title: 'Existing New',
        url: 'https://new.example.com/docs',
        folderPath: '书签栏 / 其他'
      },
      {
        id: 'bm-hits-existing',
        title: 'Hits Existing',
        url: 'http://old.example.com/docs',
        folderPath: '书签栏 / 开发'
      },
      {
        id: 'bm-batch-first',
        title: 'Batch 1',
        url: 'http://old1.example.com/guide',
        folderPath: '书签栏 / 开发'
      },
      {
        id: 'bm-batch-second',
        title: 'Batch 2',
        url: 'http://old2.example.com/guide',
        folderPath: '书签栏 / 开发'
      }
    ],
    {
      find: '^http://old\\d?\\.example\\.com/',
      replace: 'https://new.example.com/',
      useRegex: true,
      folderPathPrefix: '书签栏 / 开发'
    }
  )

  assert.equal(duplicateScanResult.error, null)
  const byId = new Map(duplicateScanResult.matches.map((match) => [match.bookmarkId, match]))
  assert.ok(byId.get('bm-hits-existing')?.duplicateConflict)
  assert.equal(byId.get('bm-batch-first')?.duplicateConflict, undefined)
  assert.ok(byId.get('bm-batch-second')?.duplicateConflict)
})

test('scanBookmarksForBulkUrlReplace allows empty replacement for path removal and treats plain $ literally', () => {
  const pathRemovalResult = scanBookmarksForBulkUrlReplace(
    [
      { id: 'bm-path', title: 'Beta Docs', url: 'https://example.com/beta/docs' },
      { id: 'bm-host', title: 'Host Strip', url: 'https://beta' }
    ],
    {
      find: '/beta',
      replace: ''
    }
  )
  assert.equal(pathRemovalResult.error, null)
  assert.equal(pathRemovalResult.matches.length, 1)
  assert.equal(pathRemovalResult.matches[0].nextUrl, 'https://example.com/docs')
  assert.equal(pathRemovalResult.skippedInvalidCount, 1)
  assert.equal(isSafeHttpUrl('https:/docs'), false)
  assert.equal(isSafeHttpUrl('https:///docs'), false)

  const literalDollarResult = scanBookmarksForBulkUrlReplace(
    [{ id: 'bm-dollar', title: 'Literal', url: 'https://example.com/old/page' }],
    {
      find: 'old',
      replace: '$1-new'
    }
  )
  assert.equal(literalDollarResult.error, null)
  assert.equal(literalDollarResult.matches.length, 1)
  assert.equal(literalDollarResult.matches[0].nextUrl, 'https://example.com/$1-new/page')
})

test('applyBulkUrlReplace and undoBulkUrlReplace guard stale bookmarks, live duplicates, partial failures, and sync tag record URLs', async () => {
  const sentMessages: Array<{ type?: string; action?: string; reason?: string }> = []
  const bookmarkUrls = new Map<string, string>([
    ['bm-1', 'http://old.example.com/a'],
    ['bm-2', 'http://old.example.com/b'],
    ['bm-fail', 'http://old.example.com/fail'],
    ['bm-stale', 'https://changed-externally.example.com/page'],
    ['bm-existing-dup', 'https://new.example.com/taken'],
    ['bm-dup-candidate', 'http://old.example.com/taken'],
    ['bm-undo-fail', 'http://old.example.com/undo-fail']
  ])
  const localStore: Record<string, unknown> = {}
  let failUndoForId = false
  const globalRecord = globalThis as unknown as {
    chrome?: unknown
    indexedDB?: IDBFactory
  }
  const previousChrome = globalRecord.chrome
  const previousIndexedDb = globalRecord.indexedDB

  globalRecord.indexedDB = new IDBFactory()
  globalRecord.chrome = {
    runtime: {
      lastError: undefined as { message: string } | undefined,
      sendMessage(message: { type?: string; action?: string; reason?: string }, callback?: () => void) {
        sentMessages.push(message)
        callback?.()
      }
    },
    storage: {
      local: {
        get(keys: string[] | string | null, callback: (items: Record<string, unknown>) => void) {
          if (!keys) {
            callback({ ...localStore })
            return
          }
          const keyList = Array.isArray(keys) ? keys : [keys]
          const result: Record<string, unknown> = {}
          for (const key of keyList) {
            if (key in localStore) {
              result[key] = localStore[key]
            }
          }
          callback(result)
        },
        set(items: Record<string, unknown>, callback?: () => void) {
          Object.assign(localStore, items)
          callback?.()
        },
        remove(keys: string[] | string, callback?: () => void) {
          const keyList = Array.isArray(keys) ? keys : [keys]
          for (const key of keyList) {
            delete localStore[key]
          }
          callback?.()
        }
      }
    },
    bookmarks: {
      get(bookmarkId: string, callback: (nodes?: Array<{ id: string; url?: string }>) => void) {
        const chromeRuntime = (globalRecord.chrome as { runtime: { lastError?: { message: string } } }).runtime
        if (!bookmarkUrls.has(bookmarkId)) {
          chromeRuntime.lastError = { message: "Can't find bookmark for id." }
          callback(undefined)
          chromeRuntime.lastError = undefined
          return
        }
        callback([{ id: bookmarkId, url: bookmarkUrls.get(bookmarkId) }])
      },
      getTree(callback: (tree: Array<{ id: string; children: Array<{ id: string; url?: string }> }>) => void) {
        callback([
          {
            id: '0',
            children: [...bookmarkUrls.entries()].map(([id, url]) => ({ id, url }))
          }
        ])
      },
      update(
        bookmarkId: string,
        changes: { url?: string },
        callback: (node?: { id: string; url?: string }) => void
      ) {
        const chromeRuntime = (globalRecord.chrome as { runtime: { lastError?: { message: string } } }).runtime
        if (bookmarkId === 'bm-fail' || (failUndoForId && bookmarkId === 'bm-undo-fail')) {
          chromeRuntime.lastError = { message: 'Write blocked' }
          callback(undefined)
          chromeRuntime.lastError = undefined
          return
        }
        if (changes.url) {
          bookmarkUrls.set(bookmarkId, changes.url)
        }
        callback({ id: bookmarkId, url: changes.url })
      }
    }
  }
  __resetBookmarkTagRepositoryForTest()

  try {
    const initialTagRecord = normalizeBookmarkTagRecord({
      bookmarkId: 'bm-1',
      url: 'http://old.example.com/a',
      title: 'A',
      manualTags: ['Docs'],
      generatedAt: 100,
      updatedAt: 100
    })
    assert.ok(initialTagRecord)
    await saveBookmarkTagIndex(
      { version: 1, updatedAt: 100, records: { 'bm-1': initialTagRecord } },
      { updatedAt: 100 }
    )

    const applyResult = await applyBulkUrlReplace([
      {
        bookmarkId: 'bm-1',
        title: 'A',
        folderPath: '书签栏',
        originalUrl: 'http://old.example.com/a',
        nextUrl: 'https://new.example.com/a'
      },
      {
        bookmarkId: 'bm-undo-fail',
        title: 'Undo Fail Later',
        folderPath: '书签栏',
        originalUrl: 'http://old.example.com/undo-fail',
        nextUrl: 'https://new.example.com/undo-fail'
      },
      {
        bookmarkId: 'bm-stale',
        title: 'Stale',
        folderPath: '书签栏',
        originalUrl: 'http://old.example.com/page',
        nextUrl: 'https://new.example.com/page'
      },
      {
        bookmarkId: 'bm-missing',
        title: 'Deleted',
        folderPath: '书签栏',
        originalUrl: 'http://old.example.com/deleted',
        nextUrl: 'https://new.example.com/deleted'
      },
      {
        bookmarkId: 'bm-dup-candidate',
        title: 'Live Dup',
        folderPath: '书签栏',
        originalUrl: 'http://old.example.com/taken',
        nextUrl: 'https://new.example.com/taken'
      },
      {
        bookmarkId: 'bm-fail',
        title: 'Write Fail',
        folderPath: '书签栏',
        originalUrl: 'http://old.example.com/fail',
        nextUrl: 'https://new.example.com/fail'
      },
      {
        bookmarkId: 'bm-bad',
        title: 'Unsafe',
        folderPath: '书签栏',
        originalUrl: 'http://old.example.com/bad',
        nextUrl: 'javascript:alert(1)'
      }
    ])

    assert.deepEqual(
      applyResult.updated.map((item) => item.bookmarkId),
      ['bm-1', 'bm-undo-fail']
    )
    assert.deepEqual(
      applyResult.stale.map((item) => item.bookmarkId),
      ['bm-stale', 'bm-missing']
    )
    assert.deepEqual(
      applyResult.skippedDuplicates.map((item) => item.bookmarkId),
      ['bm-dup-candidate']
    )
    assert.equal(applyResult.failed.length, 2)
    assert.equal(bookmarkUrls.get('bm-1'), 'https://new.example.com/a')
    assert.equal(bookmarkUrls.get('bm-stale'), 'https://changed-externally.example.com/page')
    assert.equal(bookmarkUrls.get('bm-dup-candidate'), 'http://old.example.com/taken')

    const tagIndexAfterApply = await loadBookmarkTagIndex()
    assert.equal(tagIndexAfterApply.records['bm-1'].url, 'https://new.example.com/a')
    assert.equal(tagIndexAfterApply.records['bm-1'].normalizedUrl, 'https://new.example.com/a')
    assert.equal(tagIndexAfterApply.records['bm-1'].duplicateKey, 'https://new.example.com/a')
    assert.ok(tagIndexAfterApply.records['bm-1'].updatedAt > 100)

    const beginMessage = sentMessages.find(
      (message) =>
        message.type === SUPPRESS_AUTO_BOOKMARK_MUTATIONS_MESSAGE && message.action === 'begin'
    )
    const endMessage = sentMessages.find(
      (message) =>
        message.type === SUPPRESS_AUTO_BOOKMARK_MUTATIONS_MESSAGE && message.action === 'end'
    )
    assert.ok(beginMessage)
    assert.ok(endMessage)

    failUndoForId = true
    const undoResult = await undoBulkUrlReplace([
      ...applyResult.updated,
      {
        bookmarkId: 'bm-2',
        title: 'Externally Changed Before Undo',
        folderPath: '书签栏',
        originalUrl: 'http://old.example.com/b',
        nextUrl: 'https://new.example.com/b'
      }
    ])
    assert.equal(undoResult.updated.length, 1)
    assert.equal(undoResult.updated[0].bookmarkId, 'bm-1')
    assert.equal(undoResult.failed.length, 1)
    assert.equal(undoResult.failed[0].bookmarkId, 'bm-undo-fail')
    assert.equal(undoResult.stale.length, 1)
    assert.equal(undoResult.stale[0].bookmarkId, 'bm-2')
    assert.equal(bookmarkUrls.get('bm-1'), 'http://old.example.com/a')
    assert.equal(bookmarkUrls.get('bm-2'), 'http://old.example.com/b')

    const tagIndexAfterUndo = await loadBookmarkTagIndex()
    assert.equal(tagIndexAfterUndo.records['bm-1'].url, 'http://old.example.com/a')
    assert.equal(tagIndexAfterUndo.records['bm-1'].normalizedUrl, 'http://old.example.com/a')
    assert.equal(tagIndexAfterUndo.records['bm-1'].duplicateKey, 'http://old.example.com/a')
    assert.ok(tagIndexAfterUndo.records['bm-1'].updatedAt > tagIndexAfterApply.records['bm-1'].updatedAt)
  } finally {
    __resetBookmarkTagRepositoryForTest()
    globalRecord.chrome = previousChrome
    globalRecord.indexedDB = previousIndexedDb
  }
})

test('rejects nested bounded quantifiers and long consecutive bounded repetition chains', () => {
  const sampleBookmarks = [
    { id: '1', title: 'Test', url: 'https://example.com/aaaaaaaaaaaaaaaaaaaaaaaa', path: '书签栏' }
  ]
  const nestedBounded = scanBookmarksForBulkUrlReplace(sampleBookmarks, {
    find: '(a{1,50}){1,50}!',
    replace: 'x',
    useRegex: true
  })
  assert.ok(nestedBounded.error, 'nested bounded quantifier must be rejected')

  const chainedBounded = scanBookmarksForBulkUrlReplace(sampleBookmarks, {
    find: 'a{1,100}a{1,100}a{1,100}!',
    replace: 'x',
    useRegex: true
  })
  assert.ok(chainedBounded.error, '3+ consecutive bounded repeating atoms must be rejected')
})

test('rejects literal-separated multi-wildcard polynomial patterns and unanchored multi-unbounded wildcards while keeping valid URL regexes', () => {
  assert.equal(hasUnsafeNestedQuantifiers('.{1,20}.{1,20}a.{1,20}.{1,20}a.{1,20}!'), true)
  assert.equal(hasUnsafeNestedQuantifiers('.{1,5}a.{1,5}a.{1,5}!'), true)
  assert.equal(hasUnsafeNestedQuantifiers('[\\s\\S]{1,20}a[\\s\\S]{1,20}!'), true)
  assert.equal(hasUnsafeNestedQuantifiers('.*a.*b'), true)
  assert.equal(hasUnsafeNestedQuantifiers('.+a.+b'), true)
  assert.equal(hasUnsafeNestedQuantifiers('[\\s\\S]*a[\\s\\S]*b'), true)
  assert.equal(hasUnsafeNestedQuantifiers('[^\\r\\n]+a[^\\r\\n]+b'), true)
  assert.equal(hasUnsafeNestedQuantifiers('(.*)a(.*)b'), true)
  assert.equal(hasUnsafeNestedQuantifiers('^ok|.*a.*b'), true)

  assert.equal(hasUnsafeNestedQuantifiers('^https://(\\d{1,3}\\.){3}\\d{1,3}/'), false)
  assert.equal(hasUnsafeNestedQuantifiers('^https://([^/]+)/docs/(\\d{1,4})/([^?]+)'), false)
  assert.equal(hasUnsafeNestedQuantifiers('docs/([^/]+)/v(\\d{1,4})'), false)

  const validUrlRegexScan = scanBookmarksForBulkUrlReplace(
    [
      {
        id: 'bm-docs',
        title: 'Docs',
        url: 'https://old.example.com/docs/2026/guide?tab=1'
      }
    ],
    {
      find: '^https://([^/]+)/docs/(\\d{1,4})/([^?]+)',
      replace: 'https://$1/v2/$2/$3',
      useRegex: true
    }
  )
  assert.equal(validUrlRegexScan.error, null)
  assert.equal(validUrlRegexScan.matches.length, 1)
  assert.equal(
    validUrlRegexScan.matches[0].nextUrl,
    'https://old.example.com/v2/2026/guide?tab=1'
  )

  const polyBlocked = scanBookmarksForBulkUrlReplace(
    [{ id: 'bm-poly', title: 'Poly', url: `https://example.com/${'a'.repeat(500)}` }],
    {
      find: '.{1,20}.{1,20}a.{1,20}.{1,20}a.{1,20}!',
      replace: 'x',
      useRegex: true
    }
  )
  assert.ok(polyBlocked.error)
  assert.equal(polyBlocked.matches.length, 0)

  const unanchoredBlocked = scanBookmarksForBulkUrlReplace(
    [{ id: 'bm-unanchored', title: 'Unanchored', url: `https://example.com/${'a'.repeat(500)}` }],
    {
      find: '.*a.*b',
      replace: 'x',
      useRegex: true
    }
  )
  assert.ok(unanchoredBlocked.error)
  assert.equal(unanchoredBlocked.matches.length, 0)
})

test('aborts regex preview cleanly when elapsed time exceeds budget', () => {
  let syntheticNow = 0
  const result = scanBookmarksForBulkUrlReplace(
    [
      { id: 'bm-1', title: 'One', url: 'https://old.example.com/one' },
      { id: 'bm-2', title: 'Two', url: 'https://old.example.com/two' }
    ],
    {
      find: '^https://old\\.example\\.com/(.*)$',
      replace: 'https://new.example.com/$1',
      useRegex: true,
      maxRegexScanMs: 120,
      now: () => {
        syntheticNow += 70
        return syntheticNow
      }
    }
  )

  assert.equal(result.matches.length, 0)
  assert.equal(result.error, '正则匹配耗时过长，已自动中止，请收紧匹配规则或添加开头锚点 ^')
})
